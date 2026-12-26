import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PaperCandidateExecutionBinding, PaperCandidateStrategyDecision } from "./cioDecisionEngine";
import type { PaperAccountState, PaperFillCandidateProvenance, PaperFillRecord } from "./paperTradingExecutionLoop";
import { readSurgePullbackPositionContext } from "./paperSurgePullbackPositionContext";

const candidateId = "oft-candidate-v1";
const binding = Object.freeze({
  candidateId,
  candidateStrategy: Object.freeze({ familyId: "surge-pullback-buy" }),
}) as unknown as PaperCandidateExecutionBinding;
const entryDecision: PaperCandidateStrategyDecision = Object.freeze({
  action: "BUY",
  score: 0.8,
  confidence: 0.8,
  reason: "SURGE_PULLBACK_BUY",
  observedAt: 900,
  surgePullbackEntryEvidence: Object.freeze({
    pullbackCloses: Object.freeze([[700, 101], [800, 102]] as const),
  }),
});
const exitDecision: PaperCandidateStrategyDecision = Object.freeze({
  action: "SELL",
  score: 1,
  confidence: 1,
  reason: "SURGE_PULLBACK_EXIT:STOP",
  observedAt: 2_000,
});

function provenance(strategyDecision: PaperCandidateStrategyDecision): PaperFillCandidateProvenance {
  return Object.freeze({ schemaVersion: 1, source: "CIO_DECISION_BINDING", decisionAt: strategyDecision.observedAt, binding, strategyDecision });
}

function fill(id: string, side: "BUY" | "SELL", quantity: number, price: number, filledAt: number, decision: PaperCandidateStrategyDecision, fee = 0): PaperFillRecord {
  return {
    id, orderId: `order-${id}`, market: "KRW-BTC", side, quantity, price, fee, filledAt,
    candidateProvenance: provenance(decision),
  } as PaperFillRecord;
}

function state(input: Partial<PaperAccountState> = {}): PaperAccountState {
  return {
    version: 1, initialCapital: 10_000, cash: 9_000, equity: 10_000, realizedPnL: 0, unrealizedPnL: 0,
    positions: [], orders: [], fills: [], processedIdempotencyKeys: [], updatedAt: 3_000,
    ...input,
  } as PaperAccountState;
}

describe("canonical OFT position context", () => {
  it("returns FLAT only when the canonical account has no position or working order", () => {
    assert.deepEqual(readSurgePullbackPositionContext(state(), "KRW-BTC", candidateId, 3_000), { status: "FLAT" });
    const pending = state({ workingOrders: [{ market: "KRW-BTC" } as never] });
    assert.equal(readSurgePullbackPositionContext(pending, "KRW-BTC", candidateId, 3_000), undefined);
  });

  it("does not restore FLAT when the canonical fill ledger has an unmatched entry", () => {
    const unmatchedBuy = fill("buy-unmatched", "BUY", 1, 103, 1_000, entryDecision);
    assert.equal(readSurgePullbackPositionContext(state({ fills: [unmatchedBuy] }), "KRW-BTC", candidateId, 3_000), undefined);
  });

  it("rebuilds OPEN context from matching entry fills and their persisted pullback closes", () => {
    const buy = fill("buy-1", "BUY", 1, 103, 1_000, entryDecision);
    const sell = fill("sell-1", "SELL", 0.25, 104, 2_000, exitDecision);
    const account = state({
      positions: [{ market: "KRW-BTC", quantity: 0.75, averageEntryPrice: 103 } as never],
      fills: [sell, buy],
    });
    assert.deepEqual(readSurgePullbackPositionContext(account, "KRW-BTC", candidateId, 3_000), {
      status: "OPEN",
      fillPrice: 103,
      fillAt: 1_000,
      pullbackCloses: [[700, 101], [800, 102]],
    });
  });

  it("rebuilds a partially filled entry after restart only when each fill carries the same signal evidence", () => {
    const first = fill("buy-partial-1", "BUY", 0.4, 100, 1_000, entryDecision);
    const second = fill("buy-partial-2", "BUY", 0.6, 105, 1_100, entryDecision);
    const account = state({
      positions: [{ market: "KRW-BTC", quantity: 1, averageEntryPrice: 103 } as never],
      fills: [second, first],
    });
    assert.deepEqual(readSurgePullbackPositionContext(account, "KRW-BTC", candidateId, 3_000), {
      status: "OPEN",
      fillPrice: 103,
      fillAt: 1_000,
      pullbackCloses: [[700, 101], [800, 102]],
    });

    const conflictingSecond = fill("buy-partial-2-conflict", "BUY", 0.6, 105, 1_100, Object.freeze({
      ...entryDecision,
      surgePullbackEntryEvidence: Object.freeze({ pullbackCloses: Object.freeze([[700, 101], [800, 103]] as const) }),
    }));
    assert.equal(readSurgePullbackPositionContext(state({ positions: account.positions, fills: [first, conflictingSecond] }), "KRW-BTC", candidateId, 3_000), undefined);
  });

  it("fails closed on a residual position too small to reconcile", () => {
    const account = state({
      positions: [{ market: "KRW-BTC", quantity: 1e-9, averageEntryPrice: 103 } as never],
      fills: [],
    });
    assert.equal(readSurgePullbackPositionContext(account, "KRW-BTC", candidateId, 3_000), undefined);
  });

  it("reconciles fee-inclusive average entry and rejects a mismatched account average", () => {
    const buy = fill("buy-average-mismatch", "BUY", 1, 103, 1_000, entryDecision, 1);
    const account = state({
      positions: [{ market: "KRW-BTC", quantity: 1, averageEntryPrice: 104 } as never],
      fills: [buy],
    });
    assert.equal(readSurgePullbackPositionContext(account, "KRW-BTC", candidateId, 3_000)?.status, "OPEN");
    const mismatched = state({
      positions: [{ market: "KRW-BTC", quantity: 1, averageEntryPrice: 104.01 } as never],
      fills: [buy],
    });
    assert.equal(readSurgePullbackPositionContext(mismatched, "KRW-BTC", candidateId, 3_000), undefined);
  });

  it("fails closed when the open position lacks matching OFT fill evidence", () => {
    const ordinaryBuy = fill("buy-ordinary", "BUY", 1, 103, 1_000, Object.freeze({ ...entryDecision, surgePullbackEntryEvidence: undefined }));
    const account = state({
      positions: [{ market: "KRW-BTC", quantity: 1, averageEntryPrice: 103 } as never],
      fills: [ordinaryBuy],
    });
    assert.equal(readSurgePullbackPositionContext(account, "KRW-BTC", candidateId, 3_000), undefined);
  });
});
