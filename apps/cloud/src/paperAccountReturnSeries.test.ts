import test from "node:test";
import assert from "node:assert/strict";
import { assessPaperAccountReturnObservationSeries, buildPaperAccountReturnObservation, PaperAccountReturnSeriesError, verifyPaperAccountReturnObservation, type PaperAccountReturnSeriesContract } from "./paperAccountReturnSeries";
import type { PaperAccountState, PaperFillRecord } from "./paperTradingExecutionLoop";

const sha = "a".repeat(64);
const contract: PaperAccountReturnSeriesContract = Object.freeze({ schemaVersion: 1, seriesId: "x3b-account-v1", accountId: "paper-default", initialCapital: 1_000, anchorAt: 0, intervalMs: 1_000, maximumAvailabilityDelayMs: 200, maximumMarkAgeMs: 300 });
const cashAccount = (overrides: Partial<PaperAccountState> = {}): PaperAccountState => Object.freeze({ version: 1, initialCapital: 1_000, cash: 1_000, equity: 1_000, realizedPnL: 0, unrealizedPnL: 0, positions: Object.freeze([]), orders: Object.freeze([]), fills: Object.freeze([]), processedIdempotencyKeys: Object.freeze([]), updatedAt: 0, ...overrides });

const buyFill = (withCost = true): PaperFillRecord => Object.freeze({
  id: "fill-1", orderId: "order-1", market: "KRW-BTC", side: "BUY", quantity: 1, price: 100, fee: 0.05, filledAt: 500,
  ...(withCost ? { executionCostAttribution: Object.freeze({
    schemaVersion: 1, source: "PAPER_EXECUTION_BOUNDARY", evidenceKind: "OBSERVED", evidenceId: "cost-1", evidenceFingerprintSha256: sha,
    candidateId: "candidate-1", quotePrice: 100, fillPrice: 100, feeAmount: 0.05, spreadAmount: 0, slippageAmount: 0,
  }) } : {}),
});
const investedAccount = (fill: PaperFillRecord): PaperAccountState => cashAccount({
  cash: 899.95,
  equity: 999.95,
  unrealizedPnL: -0.05,
  positions: Object.freeze([Object.freeze({ market: "KRW-BTC", quantity: 1, averageEntryPrice: 100.05, realizedPnL: 0, unrealizedPnL: -0.05, markPrice: 100 })]),
  fills: Object.freeze([fill]),
  updatedAt: 900,
});

test("cash-only boundary is a valid no-trade NAV observation, not a return metric", () => {
  const observation = buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account: cashAccount(), fills: [], marks: [] });
  assert.equal(observation.disposition, "NO_TRADE");
  assert.equal(observation.netEquity, 1_000);
  assert.equal(observation.externalFlowEvidence, "CANONICAL_FILL_LEDGER_NO_EXTERNAL_FLOWS_V1");
  assert.equal(verifyPaperAccountReturnObservation(observation), true);
  assert.equal("return" in observation, false);
});

test("a canonical fill is recorded only with complete costs and matching timestamped position marks", () => {
  const fill = buyFill();
  const observation = buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account: investedAccount(fill), fills: [fill], marks: [{ market: "KRW-BTC", price: 100, observedAt: 900, sourceFingerprintSha256: sha }] });
  assert.equal(observation.disposition, "TRADE");
  assert.equal(observation.fillCount, 1);
  assert.equal(observation.netEquity, 999.95);
  assert.equal(verifyPaperAccountReturnObservation(observation), true);
});

test("missing, early, late, future, or stale evidence fails closed", () => {
  const fill = buyFill();
  const account = investedAccount(fill);
  const build = (changes: Partial<Parameters<typeof buildPaperAccountReturnObservation>[0]>) => buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account, fills: [fill], marks: [{ market: "KRW-BTC", price: 100, observedAt: 900, sourceFingerprintSha256: sha }], ...changes });
  assert.throws(() => build({ marks: [] }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "POSITION_MARK_SET_INCOMPLETE");
  assert.throws(() => build({ availableAt: 999 }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "INTERVAL_AVAILABILITY_OUT_OF_BOUNDS");
  assert.throws(() => build({ availableAt: 1_201 }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "INTERVAL_AVAILABILITY_OUT_OF_BOUNDS");
  assert.throws(() => build({ marks: [{ market: "KRW-BTC", price: 100, observedAt: 1_001, sourceFingerprintSha256: sha }] }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "POSITION_MARK_STALE_OR_INVALID");
  assert.throws(() => build({ marks: [{ market: "KRW-BTC", price: 100, observedAt: 500, sourceFingerprintSha256: sha }] }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "POSITION_MARK_STALE_OR_INVALID");
});

test("a missing interval fill-cost attribution and account/fill replay mismatch are insufficient", () => {
  const incompleteFill = buyFill(false);
  assert.throws(() => buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account: investedAccount(incompleteFill), fills: [incompleteFill], marks: [{ market: "KRW-BTC", price: 100, observedAt: 900, sourceFingerprintSha256: sha }] }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "INCOMPLETE_EXECUTION_COST_EVIDENCE");
  assert.throws(() => buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account: cashAccount({ cash: 999 }), fills: [], marks: [] }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "CANONICAL_ACCOUNT_REPLAY_MISMATCH");
});

test("series timing is explicit and the observation digest detects tampering", () => {
  assert.throws(() => buildPaperAccountReturnObservation({ contract: { ...contract, intervalMs: 0 }, intervalIndex: 0, availableAt: 1_100, account: cashAccount(), fills: [], marks: [] }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "INVALID_SERIES_TIMING_CONTRACT");
  const observation = buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account: cashAccount(), fills: [], marks: [] });
  assert.equal(verifyPaperAccountReturnObservation({ ...observation, netEquity: observation.netEquity + 1 }), false);
});

test("a valid prefix remains insufficient until the preregistered interval count is complete", () => {
  const first = buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account: cashAccount(), fills: [], marks: [] });
  const second = buildPaperAccountReturnObservation({ contract, intervalIndex: 1, availableAt: 2_100, account: cashAccount(), fills: [], marks: [] });
  assert.equal(assessPaperAccountReturnObservationSeries([first], 2), "INSUFFICIENT");
  assert.equal(assessPaperAccountReturnObservationSeries([first, second], 2), "COMPLETE");
  assert.equal(assessPaperAccountReturnObservationSeries([second, first], 2), "INSUFFICIENT");
});
