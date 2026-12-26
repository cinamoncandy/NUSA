import { createHash } from "node:crypto";
import type { PaperAccountState, PaperFillRecord } from "./paperTradingExecutionLoop";
import type { PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import type { PaperCandidateStrategyDecision } from "./cioDecisionEngine";
import type { PaperExecutionIntent } from "./paperExecutionIntent";
import type { PaperCandidateStrategySpec } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import { automaticPaperConfidenceAllowsAction } from "./automaticPaperExecutionPolicy";

export const SURGE_PULLBACK_FAMILY_ID = "surge-pullback-buy";
export const PAPER_MINUTE_MS = 60_000;
const SHA256 = /^[a-f0-9]{64}$/;
const EPSILON = 1e-8;

type OFTAccountFill = PaperFillRecord;

/** A close is eligible only after its exact UTC minute bucket has completed. */
export interface CompletedPaperMinuteClose {
  readonly minuteStartAt: number;
  readonly closeAvailableAt: number;
  readonly close: number;
}

export interface SurgePullbackSignalEvidenceDraftV1 {
  readonly schemaVersion: 1;
  readonly market: string;
  readonly candidateId: string;
  readonly strategySpecificationHash: string;
  readonly signalAt: number;
  readonly confirmationMinuteStartAts: readonly [number, number];
  readonly pullbackCloses: readonly Readonly<{ minuteStartAt: number; close: number }>[];
  readonly support: number;
  readonly costModelVersion: string;
}

export interface SurgePullbackSignalEvidenceV1 extends SurgePullbackSignalEvidenceDraftV1 {
  readonly bindingFingerprintSha256: string;
}

/** Immutable evidence persisted beside every partial fill for one entry intent. */
export interface SurgePullbackEntryEvidenceV1 extends SurgePullbackSignalEvidenceV1 {
  readonly executionIntentCommandId: string;
  readonly evidenceSha256: string;
}

export type SurgePullbackPositionContext =
  | Readonly<{ status: "FLAT" }>
  | Readonly<{
      status: "OPEN";
      market: string;
      candidateId: string;
      strategySpecificationHash: string;
      bindingFingerprintSha256: string;
      entryBinding: PaperCandidateExecutionBinding;
      entryEvidence: SurgePullbackEntryEvidenceV1;
      firstEntryFillAt: number;
      quantity: number;
      /** Canonical account basis; PAPER ledger average includes allocated entry fees. */
      averageEntryPrice: number;
      /** Weighted average of actual gross BUY fill prices, before entry fees. */
      grossAverageEntryPrice: number;
      entryFees: number;
      grossEntryNotional: number;
    }>
  | Readonly<{ status: "UNKNOWN"; reason: string }>;

export type SurgePullbackExitResult =
  | Readonly<{ action: "WAIT"; reason: string; observedAt: number }>
  | Readonly<{ action: "HOLD"; reason: string; observedAt: number }>
  | Readonly<{ action: "SELL"; reason: "STOP" | "NET_2R_TARGET" | "TIME_12_COMPLETED_MINUTES"; observedAt: number; triggerClose: number; targetPrice?: number }>;

export interface PaperCandidateStrategyDecisionWithSurgePullback extends PaperCandidateStrategyDecision {
  readonly surgePullbackSignalEvidence?: SurgePullbackSignalEvidenceDraftV1;
  readonly surgePullbackEntryEvidence?: SurgePullbackEntryEvidenceV1;
}

function finitePositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseSurgePullbackParameters(spec: PaperCandidateStrategySpec): Readonly<{
  surgeBars: number; minSurgeRate: number; minRetraceRate: number; maxRetraceRate: number;
}> {
  const { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate, maxSpreadBps, maxSlippageBps } = spec.parameters;
  if (!finitePositiveInteger(surgeBars) || surgeBars < 2 || surgeBars > 30 ||
      typeof minSurgeRate !== "number" || !Number.isFinite(minSurgeRate) || minSurgeRate <= 0 || minSurgeRate >= 1 ||
      typeof minRetraceRate !== "number" || !Number.isFinite(minRetraceRate) || minRetraceRate <= 0 || minRetraceRate >= 1 ||
      typeof maxRetraceRate !== "number" || !Number.isFinite(maxRetraceRate) || maxRetraceRate <= minRetraceRate || maxRetraceRate >= 1 ||
      typeof maxSpreadBps !== "number" || !Number.isFinite(maxSpreadBps) || maxSpreadBps <= 0 || maxSpreadBps > 100 ||
      typeof maxSlippageBps !== "number" || !Number.isFinite(maxSlippageBps) || maxSlippageBps <= 0 || maxSlippageBps > 100) {
    throw new Error("PAPER surge-pullback candidate parameters are invalid");
  }
  return { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate };
}

/**
 * Core OFT evaluator for FLOW to connect to the existing PAPER decision path. It is deliberately
 * separate from paperCandidateStrategy.ts because that file's legacy baseline function is pinned
 * by an owner qualification digest. No ticker tuple or tick fallback is accepted here.
 */
export function evaluatePaperSurgePullbackCandidate(input: Readonly<{
  spec: PaperCandidateStrategySpec;
  market: string;
  bars?: readonly CompletedPaperMinuteClose[];
  now: number;
  positionContext?: SurgePullbackPositionContext;
  exitCostModel?: Readonly<{ version: string; feeRate: number; spreadBps: number; slippageBps: number; evidenceSha256: string }>;
  retainedFromMinuteStartAt?: number;
}>): PaperCandidateStrategyDecisionWithSurgePullback {
  const { spec, market, bars, now, positionContext, exitCostModel, retainedFromMinuteStartAt } = input;
  const normalizedMarket = market.trim().toUpperCase();
  if (bars == null) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now, reason: "OFT_COMPLETED_MINUTE_BARS_REQUIRED" });
  if (positionContext == null || positionContext.status === "UNKNOWN") {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now,
      reason: positionContext?.status === "UNKNOWN" ? `POSITION_CONTEXT_UNVERIFIABLE:${positionContext.reason}` : "OFT_POSITION_CONTEXT_REQUIRED" });
  }
  if (!normalizedMarket || !Number.isSafeInteger(now) || now < 0) {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now, reason: "OFT_MARKET_OR_TIME_INVALID" });
  }
  if (positionContext.status === "OPEN") {
    const entrySpec = positionContext.entryBinding.candidateStrategy;
    if (entrySpec?.familyId !== SURGE_PULLBACK_FAMILY_ID ||
        positionContext.market !== normalizedMarket || positionContext.candidateId !== entrySpec.candidateId ||
        positionContext.strategySpecificationHash !== entrySpec.specificationHash ||
        positionContext.bindingFingerprintSha256 !== positionContext.entryBinding.bindingFingerprintSha256 ||
        positionContext.entryEvidence.bindingFingerprintSha256 !== positionContext.entryBinding.bindingFingerprintSha256) {
      return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now, reason: "POSITION_CONTEXT_UNVERIFIABLE:CANDIDATE_CONTEXT_MISMATCH" });
    }
    if (retainedFromMinuteStartAt == null) {
      return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now, reason: "OFT_EXIT_HISTORY_RETENTION_UNKNOWN" });
    }
    parseSurgePullbackParameters(entrySpec);
    const result = evaluateSurgePullbackExit({
      position: positionContext,
      bars,
      now,
      retainedFromMinuteStartAt,
      costModel: exitCostModel?.version === positionContext.entryEvidence.costModelVersion ? exitCostModel : undefined,
    });
    return Object.freeze({
      action: result.action,
      score: result.action === "SELL" ? 1 : 0,
      confidence: result.action === "SELL" ? 1 : 0,
      observedAt: result.observedAt,
      reason: result.action === "SELL" ? `SURGE_PULLBACK_EXIT:${result.reason}` : result.reason,
      surgePullbackEntryEvidence: positionContext.entryEvidence,
    });
  }

  if (spec.familyId !== SURGE_PULLBACK_FAMILY_ID) throw new Error("PAPER surge-pullback evaluator requires its canonical family");
  const checkedSpec = parseSurgePullbackParameters(spec);
  const checked = validateCompletedPaperMinuteCloses(bars, now);
  const observedAt = checked.valid ? checked.bars.at(-1)?.closeAvailableAt ?? now : now;
  if (!checked.valid) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason: checked.reason });
  const { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate } = checkedSpec;
  if (checked.bars.length < surgeBars + 5) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason: "OFT_COMPLETED_MINUTE_HISTORY_INSUFFICIENT" });
  const closes = checked.bars.map((bar) => bar.close);
  for (let pullbackBars = 2; pullbackBars <= 5; pullbackBars += 1) {
    const peakIndex = closes.length - pullbackBars - 3;
    if (peakIndex < surgeBars) continue;
    const startIndex = peakIndex - surgeBars;
    const relevant = checked.bars.slice(startIndex);
    if (relevant.length !== surgeBars + 1 + pullbackBars + 2 ||
        relevant.some((bar, index) => index > 0 && bar.minuteStartAt !== relevant[index - 1]!.minuteStartAt + PAPER_MINUTE_MS)) continue;
    const base = Math.min(...closes.slice(startIndex, peakIndex));
    const peak = closes[peakIndex]!;
    const pullback = closes.slice(peakIndex + 1, peakIndex + 1 + pullbackBars);
    const [firstConfirmation, secondConfirmation] = closes.slice(-2);
    if (base <= 0 || peak <= base || firstConfirmation == null || secondConfirmation == null) continue;
    const surgeRate = peak / base - 1;
    if (surgeRate < minSurgeRate) continue;
    const support = Math.min(...pullback);
    const retraceRate = (peak - support) / (peak - base);
    if (retraceRate < minRetraceRate || retraceRate > maxRetraceRate || firstConfirmation <= pullback.at(-1)! || secondConfirmation <= firstConfirmation) continue;
    // This is a deterministic entry-strength scale derived only from the immutable
    // candidate's minSurgeRate. It is not a probability estimate; pullback depth is
    // already constrained above and must not add an unregistered confidence bonus.
    const confidence = Math.round(Math.min(1, Math.max(0, (surgeRate - minSurgeRate) / minSurgeRate)) * 10_000) / 10_000;
    const signalAt = checked.bars.at(-1)!.closeAvailableAt;
    const signalEvidence: SurgePullbackSignalEvidenceDraftV1 = Object.freeze({
      schemaVersion: 1,
      market: normalizedMarket,
      candidateId: spec.candidateId,
      strategySpecificationHash: spec.specificationHash,
      signalAt,
      confirmationMinuteStartAts: Object.freeze([checked.bars.at(-2)!.minuteStartAt, checked.bars.at(-1)!.minuteStartAt]) as unknown as readonly [number, number],
      pullbackCloses: Object.freeze(checked.bars.slice(peakIndex + 1, peakIndex + 1 + pullbackBars)
        .map((bar) => Object.freeze({ minuteStartAt: bar.minuteStartAt, close: bar.close }))),
      support,
      costModelVersion: spec.costModelVersion,
    });
    const action = automaticPaperConfidenceAllowsAction(confidence) ? "BUY" : "WAIT";
    return Object.freeze({ action, score: confidence, confidence, observedAt: signalAt,
      reason: `SURGE_PULLBACK_BUY:${surgeBars}:${surgeRate.toFixed(4)}:${retraceRate.toFixed(4)}:confirmed=2`,
      ...(action === "BUY" ? { surgePullbackSignalEvidence: signalEvidence } : {}) });
  }
  return Object.freeze({ action: "HOLD", score: 0, confidence: 0, observedAt, reason: "SURGE_PULLBACK_NOT_CONFIRMED" });
}

function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("OFT evidence contains a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  throw new Error("OFT evidence contains an unsupported value");
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

export function validateCompletedPaperMinuteCloses(
  input: readonly CompletedPaperMinuteClose[],
  now: number,
): Readonly<{ valid: true; bars: readonly CompletedPaperMinuteClose[] }> | Readonly<{ valid: false; reason: string }> {
  if (!Number.isSafeInteger(now) || now < 0 || !Array.isArray(input)) return Object.freeze({ valid: false, reason: "OFT_MINUTE_INPUT_INVALID" });
  const bars: CompletedPaperMinuteClose[] = [];
  let previous = -1;
  let previousAvailableAt = -1;
  for (const bar of input) {
    if (bar == null || !Number.isSafeInteger(bar.minuteStartAt) || bar.minuteStartAt < 0 || bar.minuteStartAt % PAPER_MINUTE_MS !== 0 ||
        !Number.isSafeInteger(bar.closeAvailableAt) || bar.closeAvailableAt < bar.minuteStartAt + PAPER_MINUTE_MS ||
        bar.closeAvailableAt > now || bar.closeAvailableAt < previousAvailableAt || !Number.isFinite(bar.close) || bar.close <= 0) {
      return Object.freeze({ valid: false, reason: "OFT_MINUTE_INPUT_INVALID" });
    }
    if (bar.minuteStartAt <= previous) return Object.freeze({ valid: false, reason: "OFT_MINUTE_ORDER_OR_DUPLICATE" });
    previous = bar.minuteStartAt;
    previousAvailableAt = bar.closeAvailableAt;
    bars.push(Object.freeze({ minuteStartAt: bar.minuteStartAt, closeAvailableAt: bar.closeAvailableAt, close: bar.close }));
  }
  return Object.freeze({ valid: true, bars: Object.freeze(bars) });
}

function signalWithoutBinding(value: SurgePullbackSignalEvidenceDraftV1): SurgePullbackSignalEvidenceDraftV1 {
  return Object.freeze({
    schemaVersion: 1,
    market: value.market.trim().toUpperCase(),
    candidateId: value.candidateId.trim(),
    strategySpecificationHash: value.strategySpecificationHash.toLowerCase(),
    signalAt: value.signalAt,
    confirmationMinuteStartAts: Object.freeze([...value.confirmationMinuteStartAts]) as unknown as readonly [number, number],
    pullbackCloses: Object.freeze(value.pullbackCloses.map((item) => Object.freeze({ minuteStartAt: item.minuteStartAt, close: item.close }))),
    support: value.support,
    costModelVersion: value.costModelVersion.trim(),
  });
}

export function bindSurgePullbackSignalEvidence(
  draft: SurgePullbackSignalEvidenceDraftV1,
  binding: PaperCandidateExecutionBinding,
  decisionAt: number,
): SurgePullbackSignalEvidenceV1 {
  const strategy = binding.candidateStrategy;
  if (draft == null || draft.schemaVersion !== 1 || strategy == null || strategy.familyId !== SURGE_PULLBACK_FAMILY_ID ||
      draft.candidateId !== binding.candidateId || draft.candidateId !== strategy.candidateId ||
      draft.strategySpecificationHash !== strategy.specificationHash || draft.costModelVersion !== strategy.costModelVersion ||
      !SHA256.test(draft.strategySpecificationHash) || !SHA256.test(binding.bindingFingerprintSha256) ||
      !Number.isSafeInteger(draft.signalAt) || draft.signalAt < binding.periodStartAt || draft.signalAt > decisionAt ||
      !Number.isSafeInteger(decisionAt) || !draft.market.trim() || !draft.costModelVersion.trim() ||
      draft.pullbackCloses.length < 2 || draft.pullbackCloses.length > 5 || !Number.isFinite(draft.support) || draft.support <= 0) {
    throw new Error("OFT signal evidence does not match its candidate binding");
  }
  let previous = -1;
  const closes = draft.pullbackCloses;
  for (const item of closes) {
    if (!Number.isSafeInteger(item.minuteStartAt) || item.minuteStartAt < 0 || item.minuteStartAt % PAPER_MINUTE_MS !== 0 ||
        item.minuteStartAt <= previous || !Number.isFinite(item.close) || item.close <= 0 || item.minuteStartAt + PAPER_MINUTE_MS > draft.signalAt) {
      throw new Error("OFT pullback close evidence is invalid");
    }
    previous = item.minuteStartAt;
  }
  if (Math.min(...closes.map((item) => item.close)) !== draft.support) throw new Error("OFT support does not match the stored pullback closes");
  const [firstConfirmation, secondConfirmation] = draft.confirmationMinuteStartAts;
  if (!Number.isSafeInteger(firstConfirmation) || !Number.isSafeInteger(secondConfirmation) || secondConfirmation !== firstConfirmation + PAPER_MINUTE_MS ||
      secondConfirmation + PAPER_MINUTE_MS > draft.signalAt || closes.at(-1)!.minuteStartAt + PAPER_MINUTE_MS !== firstConfirmation) {
    throw new Error("OFT confirmation minute identity is invalid");
  }
  return Object.freeze({ ...signalWithoutBinding(draft), bindingFingerprintSha256: binding.bindingFingerprintSha256 });
}

export function validateBoundSurgePullbackSignalEvidence(
  value: SurgePullbackSignalEvidenceV1,
  candidateId: string,
  bindingFingerprintSha256: string,
  decisionAt: number,
): SurgePullbackSignalEvidenceV1 {
  const binding = {
    candidateId,
    bindingFingerprintSha256,
    periodStartAt: 0,
    candidateStrategy: {
      candidateId,
      familyId: SURGE_PULLBACK_FAMILY_ID,
      specificationHash: value.strategySpecificationHash,
      costModelVersion: value.costModelVersion,
    },
  } as PaperCandidateExecutionBinding;
  return bindSurgePullbackSignalEvidence(value, binding, decisionAt);
}

export function buildSurgePullbackEntryEvidence(
  signal: SurgePullbackSignalEvidenceV1,
  binding: PaperCandidateExecutionBinding,
  decisionAt: number,
  executionIntentCommandId: string,
): SurgePullbackEntryEvidenceV1 {
  if (typeof executionIntentCommandId !== "string" || !executionIntentCommandId.trim() || !Number.isSafeInteger(decisionAt) ||
      signal.candidateId !== binding.candidateId || signal.bindingFingerprintSha256 !== binding.bindingFingerprintSha256 || signal.signalAt > decisionAt ||
      signal.strategySpecificationHash !== binding.candidateStrategy?.specificationHash || signal.costModelVersion !== binding.candidateStrategy?.costModelVersion) {
    throw new Error("OFT entry evidence does not match its execution binding");
  }
  const body = Object.freeze({ ...signal, executionIntentCommandId: executionIntentCommandId.trim() });
  return Object.freeze({ ...body, evidenceSha256: sha256(body) });
}

export function validateSurgePullbackEntryEvidence(value: SurgePullbackEntryEvidenceV1): SurgePullbackEntryEvidenceV1 {
  if (value == null || value.schemaVersion !== 1 || !SHA256.test(value.evidenceSha256) || !SHA256.test(value.bindingFingerprintSha256) ||
      !value.executionIntentCommandId.trim()) throw new Error("OFT entry evidence identity is invalid");
  const { evidenceSha256, ...body } = value;
  if (sha256(body) !== evidenceSha256) throw new Error("OFT entry evidence hash mismatch");
  const draft: SurgePullbackSignalEvidenceDraftV1 = {
    schemaVersion: value.schemaVersion, market: value.market, candidateId: value.candidateId,
    strategySpecificationHash: value.strategySpecificationHash, signalAt: value.signalAt,
    confirmationMinuteStartAts: value.confirmationMinuteStartAts, pullbackCloses: value.pullbackCloses,
    support: value.support, costModelVersion: value.costModelVersion,
  };
  // Re-check structural constraints without accepting a different binding identity.
  if (!value.market.trim() || !value.candidateId.trim() || !SHA256.test(value.strategySpecificationHash) || !value.costModelVersion.trim() ||
      !Number.isSafeInteger(value.signalAt) || value.signalAt < 0 || value.pullbackCloses.length < 2 || value.pullbackCloses.length > 5 ||
      !Number.isFinite(value.support) || value.support <= 0 || value.pullbackCloses.some((item) => !Number.isFinite(item.close) || item.close <= 0) ||
      Math.min(...value.pullbackCloses.map((item) => item.close)) !== value.support) throw new Error("OFT entry evidence fields are invalid");
  let previous = -1;
  for (const item of draft.pullbackCloses) {
    if (!Number.isSafeInteger(item.minuteStartAt) || item.minuteStartAt <= previous || item.minuteStartAt % PAPER_MINUTE_MS !== 0 ||
        item.minuteStartAt + PAPER_MINUTE_MS > value.signalAt || !Number.isFinite(item.close) || item.close <= 0) throw new Error("OFT entry evidence pullback series is invalid");
    previous = item.minuteStartAt;
  }
  const [firstConfirmation, secondConfirmation] = value.confirmationMinuteStartAts;
  if (!Number.isSafeInteger(firstConfirmation) || !Number.isSafeInteger(secondConfirmation) || secondConfirmation !== firstConfirmation + PAPER_MINUTE_MS ||
      secondConfirmation + PAPER_MINUTE_MS > value.signalAt || value.pullbackCloses.at(-1)!.minuteStartAt + PAPER_MINUTE_MS !== firstConfirmation) {
    throw new Error("OFT entry confirmation minute identity is invalid");
  }
  return Object.freeze(value);
}

export function calculateSurgePullbackNetTwoRTarget(input: Readonly<{
  quantity: number;
  grossAverageEntryPrice: number;
  entryFees: number;
  support: number;
  costModel?: Readonly<{ version: string; feeRate: number; spreadBps: number; slippageBps: number; evidenceSha256: string }>;
}>): Readonly<{ status: "READY"; targetPrice: number; riskCash: number }> | Readonly<{ status: "INSUFFICIENT"; reason: "OFT_EXIT_COST_EVIDENCE_INCOMPLETE" | "OFT_EXIT_R_NON_POSITIVE" }> {
  const { quantity, grossAverageEntryPrice, entryFees, support, costModel } = input;
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(grossAverageEntryPrice) || grossAverageEntryPrice <= 0 ||
      !Number.isFinite(entryFees) || entryFees < 0 || !Number.isFinite(support) || support <= 0) return Object.freeze({ status: "INSUFFICIENT", reason: "OFT_EXIT_R_NON_POSITIVE" });
  if (costModel == null || !costModel.version.trim() || !SHA256.test(costModel.evidenceSha256) ||
      ![costModel.feeRate, costModel.spreadBps, costModel.slippageBps].every(Number.isFinite) ||
      costModel.feeRate < 0 || costModel.feeRate >= 1 || costModel.spreadBps < 0 || costModel.slippageBps < 0) {
    return Object.freeze({ status: "INSUFFICIENT", reason: "OFT_EXIT_COST_EVIDENCE_INCOMPLETE" });
  }
  const entryCost = quantity * grossAverageEntryPrice + entryFees;
  const exitCostRate = costModel.feeRate + (costModel.spreadBps + costModel.slippageBps) / 10_000;
  if (!Number.isFinite(exitCostRate) || exitCostRate < 0 || exitCostRate >= 1) return Object.freeze({ status: "INSUFFICIENT", reason: "OFT_EXIT_COST_EVIDENCE_INCOMPLETE" });
  const netAtSupport = quantity * support * (1 - exitCostRate);
  const riskCash = entryCost - netAtSupport;
  if (!Number.isFinite(riskCash) || riskCash <= 0) return Object.freeze({ status: "INSUFFICIENT", reason: "OFT_EXIT_R_NON_POSITIVE" });
  return Object.freeze({ status: "READY", targetPrice: (entryCost + 2 * riskCash) / (quantity * (1 - exitCostRate)), riskCash });
}

export function readSurgePullbackPositionContext(
  state: PaperAccountState,
  marketInput: string,
  now: number,
): SurgePullbackPositionContext {
  const market = marketInput.trim().toUpperCase();
  const unknown = (reason: string): SurgePullbackPositionContext => Object.freeze({ status: "UNKNOWN", reason });
  if (!market || !Number.isSafeInteger(now) || now < 0) return unknown("INVALID_ACCOUNT_OR_TIME");
  if ((state.workingOrders ?? []).some((order) => order.market === market)) return unknown("WORKING_ORDER_PRESENT");
  const positions = state.positions.filter((item) => item.market === market);
  if (positions.length > 1) return unknown("DUPLICATE_ACCOUNT_POSITION");
  const position = positions[0];
  if (position != null && (!Number.isFinite(position.quantity) || position.quantity <= 0 || !Number.isFinite(position.averageEntryPrice) || position.averageEntryPrice <= 0)) return unknown("INVALID_ACCOUNT_POSITION");

  const fills = (state.fills as readonly OFTAccountFill[]).filter((fill) => fill.market === market).slice().sort((a, b) => a.filledAt - b.filledAt || a.id.localeCompare(b.id));
  // Canonical fill timestamps do not include an exchange sequence. Do not invent an ordering for
  // opposite-side fills sharing a timestamp, even when the account projection happens to match.
  for (let index = 1; index < fills.length; index += 1) {
    const previous = fills[index - 1]!;
    const current = fills[index]!;
    if (previous.filledAt === current.filledAt && previous.side !== current.side) return unknown("FILL_ORDER_AMBIGUOUS");
  }
  // Find the currently open inventory segment before requiring OFT provenance. Closed historical
  // fills from other candidates cannot own today's position, but a missing or inconsistent
  // account/ledger quantity must still fail closed.
  let ledgerQuantity = 0;
  let activeFillStart = 0;
  for (let index = 0; index < fills.length;) {
    const groupStart = index;
    const first = fills[index]!;
    if (!Number.isFinite(first.quantity) || first.quantity <= 0 || !Number.isFinite(first.price) || first.price <= 0 ||
        !Number.isFinite(first.fee) || first.fee < 0 || !Number.isSafeInteger(first.filledAt) || first.filledAt < 0 || first.filledAt > now ||
        (first.side !== "BUY" && first.side !== "SELL")) return unknown("FILL_LEDGER_INVALID");
    const timestamp = fills[index]!.filledAt;
    let groupDelta = 0;
    while (index < fills.length && fills[index]!.filledAt === timestamp) {
      const fill = fills[index]!;
      if (!Number.isFinite(fill.quantity) || fill.quantity <= 0 || !Number.isFinite(fill.price) || fill.price <= 0 ||
          !Number.isFinite(fill.fee) || fill.fee < 0 || !Number.isSafeInteger(fill.filledAt) || fill.filledAt < 0 || fill.filledAt > now ||
          (fill.side !== "BUY" && fill.side !== "SELL")) return unknown("FILL_LEDGER_INVALID");
      groupDelta += fill.side === "BUY" ? fill.quantity : -fill.quantity;
      index += 1;
    }
    const nextQuantity = ledgerQuantity + groupDelta;
    if (!Number.isFinite(nextQuantity) || nextQuantity < -EPSILON) return unknown("SELL_EXCEEDS_LEDGER_POSITION");
    if (ledgerQuantity <= EPSILON && nextQuantity > EPSILON) activeFillStart = groupStart;
    ledgerQuantity = nextQuantity <= EPSILON ? 0 : nextQuantity;
    if (ledgerQuantity === 0) activeFillStart = index;
  }
  if (position == null) return ledgerQuantity === 0 ? Object.freeze({ status: "FLAT" }) : unknown("LEDGER_POSITION_MISSING");
  const activeFills = fills.slice(activeFillStart);
  if (Math.abs(ledgerQuantity - position.quantity) > EPSILON) return unknown("ACCOUNT_LEDGER_QUANTITY_MISMATCH");
  let openQuantity = 0;
  let buyQuantity = 0;
  let grossEntryNotional = 0;
  let entryFees = 0;
  let firstEntryFillAt: number | undefined;
  let entryEvidence: SurgePullbackEntryEvidenceV1 | undefined;
  let pinnedBinding: PaperCandidateExecutionBinding | undefined;
  for (const fill of activeFills) {
    if (!Number.isFinite(fill.quantity) || fill.quantity <= 0 || !Number.isFinite(fill.price) || fill.price <= 0 ||
        !Number.isFinite(fill.fee) || fill.fee < 0 || !Number.isSafeInteger(fill.filledAt) || fill.filledAt < 0 || fill.filledAt > now) return unknown("FILL_LEDGER_INVALID");
    const provenance = fill.candidateProvenance;
    const intent = fill.executionIntent as PaperExecutionIntent | undefined;
    if (provenance?.binding.candidateStrategy?.familyId !== SURGE_PULLBACK_FAMILY_ID || intent?.candidateStrategyFamilyId !== SURGE_PULLBACK_FAMILY_ID) return unknown("ENTRY_EVIDENCE_MISSING_OR_NON_OFT");
    const commandId = `paper-intent:${intent.intentFingerprintSha256}`;
    const parentOrder = state.orders.find((order) => order.id === fill.orderId) ?? (state.workingOrders ?? []).find((order) => order.id === fill.orderId);
    if (intent.candidateId !== provenance.binding.candidateId || intent.candidateBindingFingerprintSha256 !== provenance.binding.bindingFingerprintSha256 ||
        intent.candidateStrategySpecificationHash !== provenance.binding.candidateStrategy.specificationHash || intent.candidateCostModelVersion !== provenance.binding.candidateStrategy.costModelVersion ||
        parentOrder?.idempotencyKey !== commandId || intent.market !== market || intent.side !== fill.side) return unknown("ENTRY_EVIDENCE_BINDING_MISMATCH");
    let fillEvidence: SurgePullbackEntryEvidenceV1;
    try {
      if (fill.side === "BUY") {
        if (intent.surgePullbackSignalEvidence == null || intent.surgePullbackEntryEvidence != null) return unknown("ENTRY_EVIDENCE_MISSING_OR_NON_OFT");
        const signal = validateBoundSurgePullbackSignalEvidence(intent.surgePullbackSignalEvidence, provenance.binding.candidateId, provenance.binding.bindingFingerprintSha256, intent.decisionDecidedAt);
        fillEvidence = buildSurgePullbackEntryEvidence(signal, provenance.binding, intent.decisionDecidedAt, commandId);
      } else {
        if (intent.surgePullbackEntryEvidence == null || intent.surgePullbackSignalEvidence != null) return unknown("EXIT_EVIDENCE_MISSING");
        fillEvidence = validateSurgePullbackEntryEvidence(intent.surgePullbackEntryEvidence);
      }
    } catch { return unknown("ENTRY_EVIDENCE_INVALID"); }
    if (fillEvidence.market !== market || fillEvidence.candidateId !== provenance.binding.candidateId || fillEvidence.bindingFingerprintSha256 !== provenance.binding.bindingFingerprintSha256) return unknown("ENTRY_EVIDENCE_BINDING_MISMATCH");
    if (fill.side === "BUY") {
      if (entryEvidence != null && fillEvidence.evidenceSha256 !== entryEvidence.evidenceSha256) return unknown("MIXED_ENTRY_EVIDENCE");
      if (entryEvidence == null) {
        entryEvidence = fillEvidence;
        pinnedBinding = provenance.binding;
        firstEntryFillAt = fill.filledAt;
      } else if (provenance.binding.bindingFingerprintSha256 !== pinnedBinding?.bindingFingerprintSha256) return unknown("MIXED_ENTRY_BINDING");
      openQuantity += fill.quantity;
      buyQuantity += fill.quantity;
      grossEntryNotional += fill.quantity * fill.price;
      entryFees += fill.fee;
    } else {
      if (entryEvidence == null || fillEvidence.evidenceSha256 !== entryEvidence.evidenceSha256 || provenance.binding.bindingFingerprintSha256 !== pinnedBinding?.bindingFingerprintSha256) return unknown("EXIT_EVIDENCE_MISMATCH");
      if (openQuantity + EPSILON < fill.quantity) return unknown("SELL_EXCEEDS_LEDGER_POSITION");
      openQuantity = Math.max(0, openQuantity - fill.quantity);
      if (openQuantity <= EPSILON) {
        openQuantity = 0; buyQuantity = 0; grossEntryNotional = 0; entryFees = 0;
        firstEntryFillAt = undefined; entryEvidence = undefined; pinnedBinding = undefined;
      }
    }
  }
  if (position == null) return openQuantity <= EPSILON ? Object.freeze({ status: "FLAT" }) : unknown("LEDGER_POSITION_MISSING");
  if (entryEvidence == null || pinnedBinding == null || firstEntryFillAt == null) return unknown("POSITION_CONTEXT_UNVERIFIABLE");
  if (Math.abs(openQuantity - position.quantity) > EPSILON) return unknown("ACCOUNT_LEDGER_QUANTITY_MISMATCH");
  const reconstructedAverage = (grossEntryNotional + entryFees) / buyQuantity;
  if (!Number.isFinite(reconstructedAverage) || Math.abs(reconstructedAverage - position.averageEntryPrice) > 1e-7) return unknown("ACCOUNT_LEDGER_AVERAGE_ENTRY_MISMATCH");
  return Object.freeze({ status: "OPEN", market, candidateId: pinnedBinding.candidateId,
    strategySpecificationHash: pinnedBinding.candidateStrategy!.specificationHash,
    bindingFingerprintSha256: pinnedBinding.bindingFingerprintSha256, entryBinding: pinnedBinding, entryEvidence,
    firstEntryFillAt, quantity: position.quantity, averageEntryPrice: position.averageEntryPrice,
    grossAverageEntryPrice: grossEntryNotional / buyQuantity,
    entryFees: entryFees * (position.quantity / buyQuantity), grossEntryNotional });
}

export function evaluateSurgePullbackExit(input: Readonly<{
  position: Extract<SurgePullbackPositionContext, { status: "OPEN" }>;
  bars: readonly CompletedPaperMinuteClose[];
  now: number;
  retainedFromMinuteStartAt: number;
  costModel?: Readonly<{ version: string; feeRate: number; spreadBps: number; slippageBps: number; evidenceSha256: string }>;
}>): SurgePullbackExitResult {
  const { position, bars, now, retainedFromMinuteStartAt, costModel } = input;
  const checked = validateCompletedPaperMinuteCloses(bars, now);
  const observedAt = checked.valid ? checked.bars.at(-1)?.closeAvailableAt ?? now : now;
  if (!checked.valid) return Object.freeze({ action: "WAIT", reason: checked.reason, observedAt });
  const firstEligibleMinuteStartAt = (Math.floor(position.firstEntryFillAt / PAPER_MINUTE_MS) + 1) * PAPER_MINUTE_MS;
  if (!Number.isSafeInteger(retainedFromMinuteStartAt) || retainedFromMinuteStartAt < 0 || retainedFromMinuteStartAt > firstEligibleMinuteStartAt) {
    return Object.freeze({ action: "WAIT", reason: "OFT_EXIT_HISTORY_GAP", observedAt });
  }
  const support = position.entryEvidence.support;
  const applicableCostModel = costModel?.version === position.entryEvidence.costModelVersion ? costModel : undefined;
  const target = calculateSurgePullbackNetTwoRTarget({ quantity: position.quantity, grossAverageEntryPrice: position.grossAverageEntryPrice, entryFees: position.entryFees, support, costModel: applicableCostModel });
  // Do not count or evaluate the bucket in which the fill happened. A close from
  // that bucket may arrive after the fill, but it does not represent a full minute
  // elapsed after entry. The next bucket is eligible even for an exact-boundary fill.
  const postFill = checked.bars.filter((bar) => bar.minuteStartAt >= firstEligibleMinuteStartAt);
  if (postFill.length === 0) return Object.freeze({ action: "HOLD", reason: "OFT_EXIT_NO_POST_FILL_COMPLETED_MINUTE", observedAt });
  let distinctCompletedMinutes = 0;
  let priorMinuteStartAt = -1;
  for (const bar of postFill) {
    if (bar.minuteStartAt === priorMinuteStartAt) continue;
    priorMinuteStartAt = bar.minuteStartAt;
    distinctCompletedMinutes += 1;
    if (bar.close <= support) return Object.freeze({ action: "SELL", reason: "STOP", observedAt: bar.closeAvailableAt, triggerClose: bar.close });
    if (target.status === "READY" && bar.close >= target.targetPrice) return Object.freeze({ action: "SELL", reason: "NET_2R_TARGET", observedAt: bar.closeAvailableAt, triggerClose: bar.close, targetPrice: target.targetPrice });
    if (distinctCompletedMinutes >= 12) return Object.freeze({ action: "SELL", reason: "TIME_12_COMPLETED_MINUTES", observedAt: bar.closeAvailableAt, triggerClose: bar.close, ...(target.status === "READY" ? { targetPrice: target.targetPrice } : {}) });
  }
  if (target.status === "INSUFFICIENT") return Object.freeze({ action: "WAIT", reason: target.reason, observedAt });
  return Object.freeze({ action: "HOLD", reason: "OFT_EXIT_NOT_TRIGGERED", observedAt });
}
