import { createHash } from "node:crypto";
import { assertPaperAccountingReconciled } from "./paperAccountingLedger";
import type { PaperAccountState, PaperFillRecord } from "./paperTradingExecutionLoop";

const SHA256 = /^[a-f0-9]{64}$/;
const safeInteger = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const finitePositive = (value: number): boolean => Number.isFinite(value) && value > 0;
const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
const round8 = (value: number): number => Number(value.toFixed(8));

export interface PaperAccountReturnSeriesContract {
  readonly schemaVersion: 1;
  readonly seriesId: string;
  /** Fixed by the existing PAPER account identity and checked again by its writer repository. */
  readonly accountId: string;
  readonly initialCapital: number;
  /** UTC grid anchor. Interval k ends at anchorAt + (k + 1) * intervalMs. */
  readonly anchorAt: number;
  readonly intervalMs: number;
  readonly maximumAvailabilityDelayMs: number;
  readonly maximumMarkAgeMs: number;
}

export interface PaperAccountReturnMarkEvidence {
  readonly market: string;
  readonly price: number;
  readonly observedAt: number;
  /** `evidenceFingerprintSha256` of the exact stored UPBIT_PUBLIC_TICKER observation. */
  readonly sourceFingerprintSha256: string;
}

export interface PaperAccountReturnObservation {
  readonly schemaVersion: 1;
  readonly seriesId: string;
  readonly seriesFingerprintSha256: string;
  /** A one-way account binding keeps the account identifier out of the persisted payload. */
  readonly accountBindingSha256: string;
  readonly intervalIndex: number;
  readonly anchorAt: number;
  readonly intervalMs: number;
  readonly maximumAvailabilityDelayMs: number;
  readonly maximumMarkAgeMs: number;
  readonly intervalStartAt: number;
  readonly intervalEndAt: number;
  readonly availableAt: number;
  readonly disposition: "TRADE" | "NO_TRADE";
  readonly initialCapital: number;
  readonly cash: number;
  readonly netEquity: number;
  readonly marks: readonly PaperAccountReturnMarkEvidence[];
  readonly valuedPositions: readonly { readonly market: string; readonly quantity: number; readonly markPrice: number; readonly observedAt: number; readonly sourceFingerprintSha256: string }[];
  readonly fillCount: number;
  readonly completeCostEvidenceSha256: string;
  readonly accountingFingerprintSha256: string;
  /** Derived from replaying only the canonical fill ledger; this code has no deposit/withdraw path. */
  readonly externalFlowEvidence: "CANONICAL_FILL_LEDGER_NO_EXTERNAL_FLOWS_V1";
  readonly checksumSha256: string;
}

export class PaperAccountReturnSeriesError extends Error {
  public constructor(readonly code: string, message: string) {
    super(message);
    this.name = "PaperAccountReturnSeriesError";
  }
}

function invalid(code: string): never { throw new PaperAccountReturnSeriesError(code, "PAPER account-return observation is insufficient"); }

export function validatePaperAccountReturnSeriesContract(contract: PaperAccountReturnSeriesContract): PaperAccountReturnSeriesContract {
  if (contract == null || contract.schemaVersion !== 1 || typeof contract.seriesId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(contract.seriesId)) invalid("INVALID_SERIES_ID");
  if (typeof contract.accountId !== "string" || !/^paper-[a-z0-9_-]{1,64}$/.test(contract.accountId)) invalid("INVALID_ACCOUNT_BINDING");
  if (!finitePositive(contract.initialCapital) || !safeInteger(contract.anchorAt)
    || !Number.isSafeInteger(contract.intervalMs) || contract.intervalMs <= 0
    || !Number.isSafeInteger(contract.maximumAvailabilityDelayMs) || contract.maximumAvailabilityDelayMs < 0
    || !Number.isSafeInteger(contract.maximumMarkAgeMs) || contract.maximumMarkAgeMs < 0) invalid("INVALID_SERIES_TIMING_CONTRACT");
  return Object.freeze({ ...contract });
}

function costEvidence(fills: readonly PaperFillRecord[], intervalStartAt: number, intervalEndAt: number): { fillCount: number; checksum: string } {
  const intervalFills = fills.filter((fill) => fill.filledAt > intervalStartAt && fill.filledAt <= intervalEndAt);
  const costs = intervalFills.map((fill) => {
    const item = fill.executionCostAttribution;
    if (item == null || item.source !== "PAPER_EXECUTION_BOUNDARY"
      || !["OBSERVED", "CONSERVATIVE_MODEL"].includes(item.evidenceKind)
      || typeof item.evidenceId !== "string" || item.evidenceId.length === 0
      || ![item.feeAmount, item.spreadAmount, item.slippageAmount].every(Number.isFinite)
      || item.feeAmount < 0 || item.spreadAmount < 0 || item.slippageAmount < 0
      || round8(item.feeAmount) !== round8(fill.fee)
      || !SHA256.test(item.evidenceFingerprintSha256)) invalid("INCOMPLETE_EXECUTION_COST_EVIDENCE");
    return { filledAt: fill.filledAt, feeAmount: item.feeAmount, spreadAmount: item.spreadAmount, slippageAmount: item.slippageAmount, evidenceFingerprintSha256: item.evidenceFingerprintSha256 };
  });
  return { fillCount: intervalFills.length, checksum: digest(costs) };
}

/**
 * Builds one immutable NAV observation from the existing canonical account state and fill ledger.
 * It does not compute a return or expose performance. The consumer must verify a complete, contiguous
 * series before deriving any metric. Every timing bound is supplied by the frozen series contract.
 */
export function buildPaperAccountReturnObservation(input: {
  readonly contract: PaperAccountReturnSeriesContract;
  readonly intervalIndex: number;
  readonly availableAt: number;
  readonly account: PaperAccountState;
  readonly fills: readonly PaperFillRecord[];
  readonly marks: readonly PaperAccountReturnMarkEvidence[];
}): PaperAccountReturnObservation {
  const contract = validatePaperAccountReturnSeriesContract(input.contract);
  if (!Number.isSafeInteger(input.intervalIndex) || input.intervalIndex < 0 || !safeInteger(input.availableAt)) invalid("INVALID_INTERVAL_INDEX");
  const intervalStartAt = contract.anchorAt + input.intervalIndex * contract.intervalMs;
  const intervalEndAt = intervalStartAt + contract.intervalMs;
  if (!safeInteger(intervalStartAt) || !safeInteger(intervalEndAt) || input.availableAt < intervalEndAt
    || input.availableAt - intervalEndAt > contract.maximumAvailabilityDelayMs) invalid("INTERVAL_AVAILABILITY_OUT_OF_BOUNDS");
  if (input.account.initialCapital !== contract.initialCapital || input.account.updatedAt > intervalEndAt) invalid("ACCOUNT_BOUNDARY_NOT_AT_INTERVAL");

  const expectedMarkets = [...input.account.positions].map((position) => position.market).sort();
  const marks = [...input.marks].sort((left, right) => left.market.localeCompare(right.market));
  if (marks.length !== expectedMarkets.length || marks.some((mark, index) => mark.market !== expectedMarkets[index])) invalid("POSITION_MARK_SET_INCOMPLETE");
  for (const [index, mark] of marks.entries()) {
    const position = input.account.positions.find((item) => item.market === mark.market)!;
    if (!finitePositive(mark.price) || mark.price !== position.markPrice || !safeInteger(mark.observedAt)
      || mark.observedAt > intervalEndAt || intervalEndAt - mark.observedAt > contract.maximumMarkAgeMs
      || !SHA256.test(mark.sourceFingerprintSha256) || (index > 0 && marks[index - 1]!.market === mark.market)) invalid("POSITION_MARK_STALE_OR_INVALID");
  }

  if (input.fills.some((fill) => fill.filledAt > intervalEndAt)) invalid("FILL_AFTER_INTERVAL_END");
  let projection;
  try {
    projection = assertPaperAccountingReconciled({
      initialCapital: contract.initialCapital,
      fills: input.fills,
      cash: input.account.cash,
      realizedPnL: input.account.realizedPnL,
      positions: input.account.positions,
    });
  } catch { invalid("CANONICAL_ACCOUNT_REPLAY_MISMATCH"); }
  const netEquity = round8(projection.cash + projection.positions.reduce((sum, position) => sum + position.quantity * position.markPrice, 0));
  if (!Number.isFinite(netEquity) || Math.abs(round8(netEquity) - round8(input.account.equity)) > 1e-7) invalid("NAV_RECONCILIATION_MISMATCH");
  const costs = costEvidence(input.fills, intervalStartAt, intervalEndAt);
  const contractShape = { schemaVersion: 1, seriesId: contract.seriesId, initialCapital: contract.initialCapital, anchorAt: contract.anchorAt, intervalMs: contract.intervalMs, maximumAvailabilityDelayMs: contract.maximumAvailabilityDelayMs, maximumMarkAgeMs: contract.maximumMarkAgeMs };
  const withoutChecksum = {
    schemaVersion: 1 as const,
    seriesId: contract.seriesId,
    seriesFingerprintSha256: digest(contractShape),
    accountBindingSha256: digest({ accountId: contract.accountId, seriesId: contract.seriesId }),
    intervalIndex: input.intervalIndex,
    anchorAt: contract.anchorAt,
    intervalMs: contract.intervalMs,
    maximumAvailabilityDelayMs: contract.maximumAvailabilityDelayMs,
    maximumMarkAgeMs: contract.maximumMarkAgeMs,
    intervalStartAt,
    intervalEndAt,
    availableAt: input.availableAt,
    disposition: costs.fillCount === 0 ? "NO_TRADE" as const : "TRADE" as const,
    initialCapital: contract.initialCapital,
    cash: projection.cash,
    netEquity,
    marks,
    valuedPositions: Object.freeze(marks.map((mark) => {
      const position = input.account.positions.find((item) => item.market === mark.market)!;
      return Object.freeze({ market: mark.market, quantity: position.quantity, markPrice: mark.price, observedAt: mark.observedAt, sourceFingerprintSha256: mark.sourceFingerprintSha256 });
    })),
    fillCount: costs.fillCount,
    completeCostEvidenceSha256: costs.checksum,
    accountingFingerprintSha256: projection.fingerprintSha256,
    externalFlowEvidence: "CANONICAL_FILL_LEDGER_NO_EXTERNAL_FLOWS_V1" as const,
  };
  return Object.freeze({ ...withoutChecksum, marks: Object.freeze(marks.map((mark) => Object.freeze({ ...mark }))), checksumSha256: digest(withoutChecksum) });
}

export function verifyPaperAccountReturnObservation(observation: PaperAccountReturnObservation): boolean {
  try {
    if (observation == null || observation.schemaVersion !== 1 || typeof observation.seriesId !== "string"
      || !SHA256.test(observation.seriesFingerprintSha256) || !SHA256.test(observation.accountBindingSha256)
      || !SHA256.test(observation.completeCostEvidenceSha256) || !SHA256.test(observation.accountingFingerprintSha256)
      || !SHA256.test(observation.checksumSha256) || observation.externalFlowEvidence !== "CANONICAL_FILL_LEDGER_NO_EXTERNAL_FLOWS_V1"
      || !["TRADE", "NO_TRADE"].includes(observation.disposition) || !safeInteger(observation.intervalIndex)
      || !safeInteger(observation.anchorAt) || !Number.isSafeInteger(observation.intervalMs) || observation.intervalMs <= 0
      || !Number.isSafeInteger(observation.maximumAvailabilityDelayMs) || observation.maximumAvailabilityDelayMs < 0
      || !Number.isSafeInteger(observation.maximumMarkAgeMs) || observation.maximumMarkAgeMs < 0
      || !safeInteger(observation.intervalStartAt) || !safeInteger(observation.intervalEndAt) || !safeInteger(observation.availableAt)
      || !finitePositive(observation.initialCapital) || !Number.isFinite(observation.cash) || !Number.isFinite(observation.netEquity)
      || !safeInteger(observation.fillCount) || observation.disposition !== (observation.fillCount === 0 ? "NO_TRADE" : "TRADE")
      || !Array.isArray(observation.marks) || !Array.isArray(observation.valuedPositions)) return false;
    const expectedStart = observation.anchorAt + observation.intervalIndex * observation.intervalMs;
    if (!safeInteger(expectedStart) || observation.intervalStartAt !== expectedStart
      || observation.intervalEndAt !== expectedStart + observation.intervalMs || observation.availableAt < observation.intervalEndAt
      || observation.availableAt - observation.intervalEndAt > observation.maximumAvailabilityDelayMs) return false;
    if (observation.marks.length !== observation.valuedPositions.length) return false;
    let markedEquity = observation.cash;
    for (let index = 0; index < observation.valuedPositions.length; index += 1) {
      const mark = observation.marks[index]!;
      const position = observation.valuedPositions[index]!;
      if (mark.market !== position.market || mark.price !== position.markPrice || mark.observedAt !== position.observedAt
        || mark.sourceFingerprintSha256 !== position.sourceFingerprintSha256 || !finitePositive(position.quantity)
        || !finitePositive(mark.price) || !safeInteger(mark.observedAt) || !SHA256.test(mark.sourceFingerprintSha256)
        || (index > 0 && observation.valuedPositions[index - 1]!.market.localeCompare(position.market) >= 0)
        || !safeInteger(position.observedAt)
        || position.observedAt > observation.intervalEndAt || observation.intervalEndAt - position.observedAt > observation.maximumMarkAgeMs
        || !SHA256.test(position.sourceFingerprintSha256)) return false;
      markedEquity += position.quantity * position.markPrice;
    }
    if (round8(markedEquity) !== round8(observation.netEquity)) return false;
    const seriesShape = { schemaVersion: 1, seriesId: observation.seriesId, initialCapital: observation.initialCapital, anchorAt: observation.anchorAt, intervalMs: observation.intervalMs, maximumAvailabilityDelayMs: observation.maximumAvailabilityDelayMs, maximumMarkAgeMs: observation.maximumMarkAgeMs };
    if (digest(seriesShape) !== observation.seriesFingerprintSha256) return false;
    const { checksumSha256, ...payload } = observation;
    return digest(payload) === checksumSha256;
  } catch { return false; }
}

/** A valid prefix is not complete evidence: consumers must supply the preregistered interval count. */
export function assessPaperAccountReturnObservationSeries(
  observations: readonly PaperAccountReturnObservation[],
  expectedIntervalCount: number,
): "COMPLETE" | "INSUFFICIENT" {
  if (!Number.isSafeInteger(expectedIntervalCount) || expectedIntervalCount <= 0 || observations.length !== expectedIntervalCount) return "INSUFFICIENT";
  const first = observations[0];
  if (first == null || !verifyPaperAccountReturnObservation(first)) return "INSUFFICIENT";
  return observations.every((item, index) => verifyPaperAccountReturnObservation(item)
    && item.seriesId === first.seriesId
    && item.seriesFingerprintSha256 === first.seriesFingerprintSha256
    && item.accountBindingSha256 === first.accountBindingSha256
    && item.intervalIndex === index
    && item.intervalStartAt === first.anchorAt + index * first.intervalMs) ? "COMPLETE" : "INSUFFICIENT";
}
