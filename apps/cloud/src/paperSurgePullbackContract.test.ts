import assert from "node:assert/strict";
import test from "node:test";
import { decideCio, type PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import { buildPaperExecutionIntent, paperExecutionIntentCommandId, validatePaperExecutionIntent } from "./paperExecutionIntent";
import {
  buildSurgePullbackEntryEvidence,
  bindSurgePullbackSignalEvidence,
  calculateSurgePullbackNetTwoRTarget,
  evaluatePaperSurgePullbackCandidate,
  evaluateSurgePullbackExit,
  readSurgePullbackPositionContext,
  validateCompletedPaperMinuteCloses,
  validateSurgePullbackEntryEvidence,
  type CompletedPaperMinuteClose,
  type SurgePullbackSignalEvidenceV1,
} from "./paperSurgePullbackContract";
import type { PaperAccountState, PaperFillRecord } from "./paperTradingExecutionLoop";

const H1 = "a".repeat(64);
const H2 = "b".repeat(64);
const H3 = "c".repeat(64);
const H4 = "f".repeat(64);
const candidateId = "oft-candidate-v1";
const COST_VERSION = "cost-v1";

function binding(): PaperCandidateExecutionBinding {
  const strategy = Object.freeze({
    candidateId,
    familyId: "surge-pullback-buy",
    lineageId: "oft-lineage-v1",
    specificationHash: H1,
    codeSha: "d".repeat(40),
    costModelVersion: COST_VERSION,
    parameters: Object.freeze({ surgeBars: 2, minSurgeRate: 0.1, minRetraceRate: 0.2, maxRetraceRate: 0.8, maxSpreadBps: 20, maxSlippageBps: 25 }),
  });
  return Object.freeze({
    schemaVersion: 1, status: "BOUND_UNVERIFIED", authority: "PAPER_RESEARCH_ONLY", liveAuthority: "NONE", productionMutationAllowed: false,
    candidateId, datasetId: "dataset-public", datasetContentSha256: H2, advisoryGeneratedAt: 1, periodStartAt: 60_000,
    advisoryFingerprintSha256: H3, bindingFingerprintSha256: "e".repeat(64), candidateStrategy: strategy,
  });
}

function bars(closes: readonly number[]): CompletedPaperMinuteClose[] {
  return closes.map((close, index) => Object.freeze({ minuteStartAt: index * 60_000, closeAvailableAt: (index + 1) * 60_000, close }));
}

const validBars = bars([100, 105, 120, 112, 110, 111, 112]);

function signal(): SurgePullbackSignalEvidenceV1 {
  const decision = evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 500_000, bars: validBars, positionContext: { status: "FLAT" } });
  assert.equal(decision.action, "BUY");
  assert.ok(decision.surgePullbackSignalEvidence);
  const draft = decision.surgePullbackSignalEvidence!;
  return Object.freeze({ ...draft, bindingFingerprintSha256: binding().bindingFingerprintSha256 });
}

function paperState(input: Partial<PaperAccountState> = {}): PaperAccountState {
  return {
    version: 1, initialCapital: 10_000, cash: 9_000, equity: 10_000, realizedPnL: 0, unrealizedPnL: 0,
    positions: [], orders: [], fills: [], processedIdempotencyKeys: [], updatedAt: 500_000, workingOrders: [], ...input,
  } as PaperAccountState;
}

function entryFill(evidenceHash = "valid"): { fill: PaperFillRecord; state: PaperAccountState } {
  const bound = binding();
  const signalEvidence = signal();
  const fill = {
    id: "fill-1", orderId: "order-1", market: "KRW-BTC", side: "BUY" as const, quantity: 2, price: 110, fee: 0.11, filledAt: 421_000,
    executionIntent: { candidateStrategyFamilyId: "surge-pullback-buy", candidateStrategySpecificationHash: H1, candidateCostModelVersion: COST_VERSION,
      candidateId, candidateBindingFingerprintSha256: bound.bindingFingerprintSha256, intentFingerprintSha256: H3, market: "KRW-BTC", side: "BUY", decisionDecidedAt: 420_000,
      surgePullbackSignalEvidence: signalEvidence } as PaperFillRecord["executionIntent"],
    candidateProvenance: { schemaVersion: 1 as const, source: "CIO_DECISION_BINDING" as const, decisionAt: 420_000, binding: bound,
      strategyDecision: { action: "BUY" as const, score: 1, confidence: 1, reason: "SURGE_PULLBACK_BUY", observedAt: signalEvidence.signalAt, surgePullbackSignalEvidence: signalEvidence } },
  } as PaperFillRecord;
  const state = paperState({
    positions: [{ market: "KRW-BTC", quantity: 2, averageEntryPrice: 110.055, realizedPnL: 0, unrealizedPnL: 0, markPrice: 110 }],
    orders: [{ id: "order-1", idempotencyKey: `paper-intent:${H3}`, market: "KRW-BTC", side: "BUY", quantity: 2, price: 110, fee: 0.11, status: "FILLED", createdAt: 420_000, filledAt: 421_000 }],
    fills: [fill],
  });
  void evidenceHash;
  return { fill, state };
}

test("OFT waits without explicitly bucketed completed minute closes; it never falls back to ticker tuples", () => {
  const decision = evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 500_000, positionContext: { status: "FLAT" } });
  assert.equal(decision.action, "WAIT");
  assert.equal(decision.reason, "OFT_COMPLETED_MINUTE_BARS_REQUIRED");
});

test("OFT accepts only ordered, non-duplicate, completed minute buckets and signals after two rising closes", () => {
  const decision = evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 500_000, bars: validBars, positionContext: { status: "FLAT" } });
  assert.equal(decision.action, "BUY");
  assert.equal(decision.observedAt, 420_000);
  assert.equal(decision.surgePullbackSignalEvidence?.pullbackCloses.length, 2);
  assert.equal(decision.surgePullbackSignalEvidence?.support, 110);

  const duplicate = [...validBars.slice(0, 3), validBars[2]!, ...validBars.slice(3)];
  assert.equal(validateCompletedPaperMinuteCloses(duplicate, 500_000).valid, false);
  assert.equal(evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 500_000, bars: [...validBars].reverse(), positionContext: { status: "FLAT" } }).action, "WAIT");
  assert.equal(evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 300_000, bars: validBars, positionContext: { status: "FLAT" } }).action, "WAIT");
});

test("OFT requires a contiguous impulse, pullback, and two confirmation minutes", () => {
  const missingMinute = validBars.map((bar, index) => index >= 4 ? { ...bar, minuteStartAt: bar.minuteStartAt + 60_000, closeAvailableAt: bar.closeAvailableAt + 60_000 } : bar);
  const result = evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 600_000, bars: missingMinute, positionContext: { status: "FLAT" } });
  assert.notEqual(result.action, "BUY");
});

test("OFT entry strength is deterministic from the immutable surge threshold, not retrace depth", () => {
  const shallowPullback = bars([100, 105, 112, 110, 108, 109, 110]);
  const deeperPullback = bars([100, 105, 112, 106, 105, 106, 107]);
  const shallow = evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 500_000, bars: shallowPullback, positionContext: { status: "FLAT" } });
  const deeper = evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 500_000, bars: deeperPullback, positionContext: { status: "FLAT" } });
  assert.equal(shallow.action, "BUY", "spec-bound setup rules determine eligibility, not the generic 0.55 confidence gate");
  assert.equal(deeper.action, "BUY", "spec-bound setup rules determine eligibility, not the generic 0.55 confidence gate");
  assert.equal(shallow.confidence, 0.2);
  assert.equal(deeper.confidence, 0.2);
  assert.equal(shallow.score, 0.2);
  assert.equal(deeper.score, 0.2);
  assert.ok(shallow.surgePullbackSignalEvidence);
  assert.ok(deeper.surgePullbackSignalEvidence);
});

test("canonical entry evidence binds candidate/spec/binding/intent and rejects mutation", () => {
  const evidence = buildSurgePullbackEntryEvidence(signal(), binding(), 420_000, "paper-intent:entry-command");
  assert.match(evidence.evidenceSha256, /^[a-f0-9]{64}$/);
  assert.equal(validateSurgePullbackEntryEvidence(evidence).evidenceSha256, evidence.evidenceSha256);
  assert.throws(() => validateSurgePullbackEntryEvidence({ ...evidence, support: evidence.support + 1 }), /hash mismatch/);
});

test("OFT signal binding rejects candidate/spec disagreement without changing the pinned CIO gate", () => {
  const candidateStrategyDecision = evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 500_000, bars: validBars, positionContext: { status: "FLAT" } });
  assert.ok(candidateStrategyDecision.surgePullbackSignalEvidence != null);
  const accepted = bindSurgePullbackSignalEvidence(candidateStrategyDecision.surgePullbackSignalEvidence!, binding(), 500_000);
  assert.equal(accepted.bindingFingerprintSha256, binding().bindingFingerprintSha256);
  assert.throws(() => bindSurgePullbackSignalEvidence({ ...candidateStrategyDecision.surgePullbackSignalEvidence!, candidateId: "other" }, binding(), 500_000), /does not match its candidate binding/);
});

test("canonical PAPER intent preserves signal evidence and deterministically binds it to the fill command id", () => {
  const loopState = paperState({ initialCapital: 1_000_000, cash: 1_000_000, equity: 1_000_000 });
  const candidateStrategyDecision = evaluatePaperSurgePullbackCandidate({ spec: binding().candidateStrategy!, market: "KRW-BTC", now: 500_000, bars: validBars, positionContext: { status: "FLAT" } });
  const decision = decideCio({
    symbol: "KRW-BTC", now: 500_000, signals: [{ source: "CHART", score: 0, confidence: 0.5, observedAt: 500_000, reason: "candidate evidence only" }],
    currentAllocation: 0, maxAllocation: 1, maxLeverage: 1, risk: "LOW", tradingEnabled: true,
    paperCandidateBinding: binding(), paperCandidateStrategyDecision: candidateStrategyDecision,
  });
  const portfolio = Object.freeze({ allocations: Object.freeze([Object.freeze({ symbol: "KRW-BTC", instrument: "SPOT" as const, action: "BUY" as const,
    capital: 100_000, share: 0.1, leverage: 1, confidence: decision.confidence, risk: decision.risk })]),
    deployedCapital: 100_000, cashCapital: 900_000, reservedCapital: 0, grossShare: 0.1, futuresShare: 0, decidedAt: decision.decidedAt });
  assert.throws(() => buildPaperExecutionIntent({ now: 500_000, market: "KRW-BTC", referencePrice: 110, portfolio, decision, state: loopState, investmentPercent: 100 }), /PAPER_EXECUTION_INTENT_OFT_ENTRY_EVIDENCE_REQUIRED/);
  const intent = buildPaperExecutionIntent({ now: 500_000, market: "KRW-BTC", referencePrice: 110, portfolio, decision, state: loopState, investmentPercent: 100,
    surgePullbackSignalEvidence: candidateStrategyDecision.surgePullbackSignalEvidence });
  const restored = validatePaperExecutionIntent(intent);
  assert.equal(restored.candidateStrategyFamilyId, "surge-pullback-buy");
  assert.equal(restored.surgePullbackSignalEvidence?.candidateId, candidateId);
  const commandId = paperExecutionIntentCommandId(restored);
  const proof = buildSurgePullbackEntryEvidence(restored.surgePullbackSignalEvidence!, binding(), restored.decisionDecidedAt, commandId);
  assert.equal(proof.executionIntentCommandId, commandId);
  assert.throws(() => validatePaperExecutionIntent({ ...restored, surgePullbackSignalEvidence: { ...restored.surgePullbackSignalEvidence!, support: 111 } }), /OFT_ENTRY_EVIDENCE_INVALID|FINGERPRINT_MISMATCH/);
});

test("position restore pins original candidate and proves partial-fill average and account quantity", () => {
  const { state } = entryFill();
  const context = readSurgePullbackPositionContext(state, "KRW-BTC", 500_000);
  assert.equal(context.status, "OPEN");
  if (context.status === "OPEN") {
    assert.equal(context.candidateId, candidateId);
    assert.equal(context.averageEntryPrice, 110.055);
    assert.equal(context.grossAverageEntryPrice, 110);
    assert.equal(context.entryFees, 0.11);
    assert.equal(context.firstEntryFillAt, 421_000);
    const replacementSpec = { ...binding().candidateStrategy!, candidateId: "replacement-candidate", familyId: "sma-crossover", parameters: { shortPeriod: 2, longPeriod: 3 } };
    const pinnedExit = evaluatePaperSurgePullbackCandidate({ spec: replacementSpec, market: "KRW-BTC", now: 550_000,
      bars: [{ minuteStartAt: 480_000, closeAvailableAt: 540_000, close: 110 }], positionContext: context,
      exitCostModel: { version: COST_VERSION, feeRate: 0.0005, spreadBps: 4, slippageBps: 5, evidenceSha256: H2 }, retainedFromMinuteStartAt: 0 });
    assert.equal(pinnedExit.action, "SELL", "candidate replacement cannot replace the entry-time OFT exit contract");
    assert.equal(pinnedExit.surgePullbackEntryEvidence?.evidenceSha256, context.entryEvidence.evidenceSha256);
    const unknownRetention = evaluatePaperSurgePullbackCandidate({ spec: replacementSpec, market: "KRW-BTC", now: 550_000,
      bars: [{ minuteStartAt: 480_000, closeAvailableAt: 540_000, close: 110 }], positionContext: context,
      exitCostModel: { version: COST_VERSION, feeRate: 0.0005, spreadBps: 4, slippageBps: 5, evidenceSha256: H2 } });
    assert.equal(unknownRetention.action, "WAIT");
    assert.equal(unknownRetention.reason, "OFT_EXIT_HISTORY_RETENTION_UNKNOWN");
  }
  const mismatch = readSurgePullbackPositionContext({ ...state, positions: [{ ...state.positions[0]!, quantity: 3 }] }, "KRW-BTC", 500_000);
  assert.equal(mismatch.status, "UNKNOWN");
  if (mismatch.status === "UNKNOWN") assert.equal(mismatch.reason, "ACCOUNT_LEDGER_QUANTITY_MISMATCH");
  const working = readSurgePullbackPositionContext({ ...state, workingOrders: [{ id: "open", market: "KRW-BTC" }] as never }, "KRW-BTC", 500_000);
  assert.equal(working.status, "UNKNOWN");
});

test("position restore accepts partial fills only when every fill shares the immutable evidence", () => {
  const { state, fill } = entryFill();
  const first = { ...fill, id: "fill-part-1", quantity: 1, fee: 0.055 } as PaperFillRecord;
  const second = { ...fill, id: "fill-part-2", quantity: 1, fee: 0.055 } as PaperFillRecord;
  const split = { ...state, fills: [first, second] } as PaperAccountState;
  assert.equal(readSurgePullbackPositionContext(split, "KRW-BTC", 500_000).status, "OPEN");
  const alteredSignal = { ...signal(), support: 109 };
  const mixed = { ...second, executionIntent: { ...second.executionIntent!, intentFingerprintSha256: H2, surgePullbackSignalEvidence: alteredSignal } } as PaperFillRecord;
  assert.equal(readSurgePullbackPositionContext({ ...split, fills: [first, mixed] } as PaperAccountState, "KRW-BTC", 500_000).status, "UNKNOWN");
  const tiedOppositeSide = { ...second, id: "fill-sell-tied", side: "SELL" as const } as PaperFillRecord;
  const ambiguous = readSurgePullbackPositionContext({ ...split, fills: [first, tiedOppositeSide] } as PaperAccountState, "KRW-BTC", 500_000);
  assert.equal(ambiguous.status, "UNKNOWN");
  if (ambiguous.status === "UNKNOWN") assert.equal(ambiguous.reason, "FILL_ORDER_AMBIGUOUS");
});

test("partial exit intent reuses the entry-time evidence and proportionally allocates entry fees to remaining inventory", () => {
  const { state, fill } = entryFill();
  const open = readSurgePullbackPositionContext(state, "KRW-BTC", 500_000);
  assert.equal(open.status, "OPEN");
  if (open.status !== "OPEN") return;
  const bound = binding();
  const exitIntent = { candidateStrategyFamilyId: "surge-pullback-buy", candidateStrategySpecificationHash: H1, candidateCostModelVersion: COST_VERSION,
    candidateId, candidateBindingFingerprintSha256: bound.bindingFingerprintSha256, intentFingerprintSha256: H4, market: "KRW-BTC", side: "SELL", decisionDecidedAt: 500_000,
    surgePullbackEntryEvidence: open.entryEvidence } as PaperFillRecord["executionIntent"];
  const sellFill = { id: "fill-exit-part", orderId: "order-exit", market: "KRW-BTC", side: "SELL" as const, quantity: 0.5, price: 112, fee: 0.028, filledAt: 510_000,
    executionIntent: exitIntent, candidateProvenance: { schemaVersion: 1 as const, source: "CIO_DECISION_BINDING" as const, decisionAt: 500_000, binding: bound } } as PaperFillRecord;
  const partiallyClosed = { ...state,
    positions: [{ ...state.positions[0]!, quantity: 1.5 }],
    orders: [...state.orders, { id: "order-exit", idempotencyKey: `paper-intent:${H4}`, market: "KRW-BTC", side: "SELL", quantity: 0.5, price: 112, fee: 0.028, status: "FILLED", createdAt: 500_000, filledAt: 510_000 }],
    fills: [sellFill, fill],
  } as PaperAccountState;
  const restored = readSurgePullbackPositionContext(partiallyClosed, "KRW-BTC", 520_000);
  assert.equal(restored.status, "OPEN");
  if (restored.status === "OPEN") {
    assert.equal(restored.quantity, 1.5);
    assert.equal(restored.entryEvidence.evidenceSha256, open.entryEvidence.evidenceSha256);
    assert.equal(restored.entryFees, 0.0825);
  }
});

test("missing and incompatible entry provenance fail closed as UNKNOWN rather than FLAT", () => {
  const { state } = entryFill();
  const fill = state.fills[0]!;
  const missing = { ...state, fills: [{ ...fill, candidateProvenance: undefined }] } as PaperAccountState;
  const context = readSurgePullbackPositionContext(missing, "KRW-BTC", 500_000);
  assert.equal(context.status, "UNKNOWN");
});

test("closed historical non-OFT fills do not taint a flat account or a later OFT-owned open position", () => {
  const { state } = entryFill();
  const legacyBuy = { id: "legacy-buy", orderId: "legacy-order-buy", market: "KRW-BTC", side: "BUY" as const,
    quantity: 1, price: 100, fee: 0, filledAt: 100_000 } as PaperFillRecord;
  const legacySell = { id: "legacy-sell", orderId: "legacy-order-sell", market: "KRW-BTC", side: "SELL" as const,
    quantity: 1, price: 101, fee: 0, filledAt: 200_000 } as PaperFillRecord;
  const withClosedHistory = { ...state, fills: [legacyBuy, legacySell, ...state.fills] } as PaperAccountState;
  const open = readSurgePullbackPositionContext(withClosedHistory, "KRW-BTC", 500_000);
  assert.equal(open.status, "OPEN");
  const flat = readSurgePullbackPositionContext({ ...state, positions: [], fills: [legacyBuy, legacySell] }, "KRW-BTC", 500_000);
  assert.deepEqual(flat, { status: "FLAT" });
  const orphan = readSurgePullbackPositionContext({ ...state, positions: [], fills: [legacyBuy] }, "KRW-BTC", 500_000);
  assert.equal(orphan.status, "UNKNOWN");
  if (orphan.status === "UNKNOWN") assert.equal(orphan.reason, "LEDGER_POSITION_MISSING");
});

test("invalid fill time and side are rejected before ledger replay", () => {
  const { state } = entryFill();
  const badTime = { ...state, fills: [{ ...state.fills[0]!, filledAt: Number.NaN }] } as PaperAccountState;
  const badSide = { ...state, fills: [{ ...state.fills[0]!, side: "HOLD" }] } as unknown as PaperAccountState;
  for (const invalid of [badTime, badSide]) {
    const result = readSurgePullbackPositionContext(invalid, "KRW-BTC", 500_000);
    assert.equal(result.status, "UNKNOWN");
    if (result.status === "UNKNOWN") assert.equal(result.reason, "FILL_LEDGER_INVALID");
  }
});

test("cost-aware net 2R target uses actual entry fees and refuses missing cost evidence", () => {
  const incomplete = calculateSurgePullbackNetTwoRTarget({ quantity: 2, grossAverageEntryPrice: 110, entryFees: 0.11, support: 110 });
  assert.deepEqual(incomplete, { status: "INSUFFICIENT", reason: "OFT_EXIT_COST_EVIDENCE_INCOMPLETE" });
  const costModel = { version: COST_VERSION, feeRate: 0.0005, spreadBps: 4, slippageBps: 5, evidenceSha256: H2 };
  const result = calculateSurgePullbackNetTwoRTarget({ quantity: 2, grossAverageEntryPrice: 110, entryFees: 0.11, support: 110, costModel });
  assert.equal(result.status, "READY");
  if (result.status === "READY") {
    const entryNetCost = 2 * 110 + 0.11;
    const exitRate = 0.0005 + (4 + 5) / 10_000;
    const expectedTarget = (entryNetCost + 2 * (entryNetCost - 2 * 110 * (1 - exitRate))) / (2 * (1 - exitRate));
    assert.ok(Math.abs(result.targetPrice - expectedTarget) < 1e-10);
  }
});

test("exit stop precedes same-close target; time exit counts twelve full buckets after the fill bucket", () => {
  const { state } = entryFill();
  const restored = readSurgePullbackPositionContext(state, "KRW-BTC", 500_000);
  assert.equal(restored.status, "OPEN");
  if (restored.status !== "OPEN") return;
  const costModel = { version: COST_VERSION, feeRate: 0.0005, spreadBps: 4, slippageBps: 5, evidenceSha256: H2 };
  const stop = evaluateSurgePullbackExit({ position: restored, bars: [{ minuteStartAt: 480_000, closeAvailableAt: 540_000, close: 110 }], now: 550_000, retainedFromMinuteStartAt: 480_000, costModel });
  assert.equal(stop.action, "SELL");
  if (stop.action === "SELL") assert.equal(stop.reason, "STOP");
  const retentionGap = evaluateSurgePullbackExit({ position: restored, bars: [{ minuteStartAt: 540_000, closeAvailableAt: 600_000, close: 110.1 }], now: 610_000, retainedFromMinuteStartAt: 540_000, costModel });
  assert.equal(retentionGap.action, "WAIT");
  if (retentionGap.action === "WAIT") assert.equal(retentionGap.reason, "OFT_EXIT_HISTORY_GAP");
  const fillMinuteStartAt = Date.parse("2027-01-01T10:00:00.000Z");
  const firstFillAt = fillMinuteStartAt + 59_000;
  const position = { ...restored, firstEntryFillAt: firstFillAt };
  const fillMinute = { minuteStartAt: fillMinuteStartAt, closeAvailableAt: fillMinuteStartAt + 60_000, close: 110.1 };
  const twelve = bars(Array.from({ length: 12 }, () => 110.1)).map((bar) => ({ ...bar,
    minuteStartAt: fillMinuteStartAt + 60_000 + bar.minuteStartAt,
    closeAvailableAt: fillMinuteStartAt + 120_000 + bar.minuteStartAt }));
  const twelfthFullMinuteClose = fillMinuteStartAt + 13 * 60_000;
  const timeExit = evaluateSurgePullbackExit({ position, bars: [fillMinute, ...twelve], now: twelfthFullMinuteClose, retainedFromMinuteStartAt: fillMinuteStartAt + 60_000, costModel });
  assert.equal(timeExit.action, "SELL");
  if (timeExit.action === "SELL") {
    assert.equal(timeExit.reason, "TIME_12_COMPLETED_MINUTES");
    assert.equal(timeExit.observedAt, twelfthFullMinuteClose, "10:00:59Z fill exits at 10:13Z after twelve fully post-fill minute buckets");
  }
  const eleven = evaluateSurgePullbackExit({ position, bars: [fillMinute, ...twelve.slice(0, 11)], now: fillMinuteStartAt + 12 * 60_000, retainedFromMinuteStartAt: fillMinuteStartAt + 60_000, costModel });
  assert.notEqual(eleven.action === "SELL" && eleven.reason === "TIME_12_COMPLETED_MINUTES", true);
  const gapBars = twelve.filter((_, index) => index !== 5);
  const gap = evaluateSurgePullbackExit({ position, bars: [fillMinute, ...gapBars], now: twelfthFullMinuteClose, retainedFromMinuteStartAt: fillMinuteStartAt + 60_000, costModel });
  assert.notEqual(gap.action === "SELL" && gap.reason === "TIME_12_COMPLETED_MINUTES", true);
  const truncated = evaluateSurgePullbackExit({ position, bars: twelve, now: twelfthFullMinuteClose, retainedFromMinuteStartAt: fillMinuteStartAt + 120_000, costModel });
  assert.equal(truncated.action, "WAIT");
  if (truncated.action === "WAIT") assert.equal(truncated.reason, "OFT_EXIT_HISTORY_GAP");

  const exactBoundaryPosition = { ...restored, firstEntryFillAt: fillMinuteStartAt };
  const exactBoundaryExit = evaluateSurgePullbackExit({ position: exactBoundaryPosition, bars: [fillMinute, ...twelve], now: twelfthFullMinuteClose, retainedFromMinuteStartAt: fillMinuteStartAt + 60_000, costModel });
  assert.equal(exactBoundaryExit.action, "SELL");
  if (exactBoundaryExit.action === "SELL") {
    assert.equal(exactBoundaryExit.reason, "TIME_12_COMPLETED_MINUTES");
    assert.equal(exactBoundaryExit.observedAt, twelfthFullMinuteClose, "an exact-boundary fill also excludes its containing bucket and exits at 10:13Z");
  }
});
