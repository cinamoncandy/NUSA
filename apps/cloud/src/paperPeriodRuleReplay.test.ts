import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PaperCandidateStrategySpec } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import { normalizePaperCandidateStrategy, paperCandidateExecutionBindingFingerprint } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import type { PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import { replayPaperPeriodRule } from "./paperPeriodRuleReplay";
import { ownerBaselineStrategySpec } from "./ownerBaselinePaperStrategy";
import { evaluatePaperCandidateStrategy } from "./paperCandidateStrategy";
import { ClosedLearningLoopStatusTracker } from "./closedLearningLoopStatus";

const SPEC = ownerBaselineStrategySpec("a".repeat(40));
const VCB_SPEC: PaperCandidateStrategySpec = Object.freeze({
  candidateId: "vcb-10-0.70", familyId: "volatility-compression-breakout", lineageId: "volatility-compression-breakout-v1",
  specificationHash: "c".repeat(64), codeSha: "d".repeat(40), costModelVersion: "cost-v1",
  parameters: Object.freeze({ breakoutLookback: 10, compressionRatio: 0.7 }),
});
const VCB_BINDING: PaperCandidateExecutionBinding = (() => {
  const payload = Object.freeze({
    schemaVersion: 1 as const, status: "BOUND_UNVERIFIED" as const, authority: "PAPER_RESEARCH_ONLY" as const,
    liveAuthority: "NONE" as const, productionMutationAllowed: false as const, candidateId: VCB_SPEC.candidateId,
    datasetId: "synthetic-dataset", datasetContentSha256: "a".repeat(64), advisoryGeneratedAt: 1, periodStartAt: 2,
    advisoryFingerprintSha256: "b".repeat(64), candidateStrategy: normalizePaperCandidateStrategy(VCB_SPEC, VCB_SPEC.candidateId),
  });
  return Object.freeze({ ...payload, bindingFingerprintSha256: paperCandidateExecutionBindingFingerprint(payload) });
})();
const M = 60_000;
const T0 = Date.parse("2026-10-13T00:00:00.000Z");

/** One observation per minute at second 30, price from the function. */
function observations(prices: (minute: number) => number, fromMinute: number, toMinute: number) {
  const out: { observedAt: number; price: number }[] = [];
  for (let m = fromMinute; m < toMinute; m += 1) out.push({ observedAt: T0 + m * M + 30_000, price: prices(m) });
  return out;
}

// Flat, a rise (golden cross -> BUY), then a fall (dead cross -> SELL), repeated.
const wave = (m: number) => 100 + 10 * Math.sin((2 * Math.PI * m) / 120);

describe("PAPER period rule replay", () => {
  it("requires an immutable binding for VCB replay instead of recording a false no-trade result", () => {
    assert.throws(() => replayPaperPeriodRule({
      spec: VCB_SPEC, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0 + M,
      feeRate: 0.0005, readWindow: () => [],
    }), /PAPER_RULE_REPLAY_BINDING_REQUIRED/);
  });

  it("reproduces the live decision function bar by bar and counts round trips with fees", () => {
    const obs = observations(wave, -70, 300);
    const replay = replayPaperPeriodRule({ spec: SPEC, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0 + 240 * M, feeRate: 0.0005, readWindow: () => obs });
    assert.equal(replay.bars, 240);
    assert.ok(replay.trades >= 1, "a full sine cycle crosses down after crossing up");
    // Independent recount with the same decision function and the same 60-bar lookback.
    const closes = obs.filter((o) => o.observedAt < T0 + 240 * M).map((o) => [o.observedAt, o.price] as const);
    let entry: number | undefined; let trades = 0; let pending: "BUY" | "SELL" | undefined;
    closes.forEach(([at, price], i) => {
      if (at < T0) return;
      if (pending === "BUY" && entry === undefined) entry = price;
      else if (pending === "SELL" && entry !== undefined) { trades += 1; entry = undefined; }
      pending = undefined;
    const d = evaluatePaperCandidateStrategy(SPEC, [], at, "KRW-XRP", closes.slice(Math.max(0, i + 1 - 60), i + 1));
      if (entry === undefined && d.action === "BUY") pending = "BUY";
      else if (entry !== undefined && d.action === "SELL") pending = "SELL";
    });
    assert.equal(replay.trades, trades);
    assert.equal(replay.openAtEnd, entry !== undefined);
  });

  it("does not fill a completed-bar breakout at its signal close", () => {
    const volatile = Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110);
    const compressed = Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1);
    const prefix = [...volatile, ...compressed, 100];
    const finalSignalOnly = observations((minute) => [...prefix, 105][minute] ?? 105, 0, prefix.length + 1);
    const withoutNext = replayPaperPeriodRule({
      spec: VCB_SPEC, binding: VCB_BINDING, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0 + (prefix.length + 1) * M,
      feeRate: 0.0005, readWindow: () => finalSignalOnly,
    });
    assert.equal(withoutNext.openAtEnd, false, "the last completed-bar signal has no following executable observation");
    assert.equal(withoutNext.trades, 0);

    const withNext = observations((minute) => [...prefix, 105, 106][minute] ?? 106, 0, prefix.length + 2);
    const afterNext = replayPaperPeriodRule({
      spec: VCB_SPEC, binding: VCB_BINDING, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0 + (prefix.length + 2) * M,
      feeRate: 0.0005, readWindow: () => withNext,
    });
    assert.equal(afterNext.openAtEnd, true, "the candidate can enter only after the next observation close exists");
    assert.ok(afterNext.openMarkReturn > -0.01);
  });

  it("never reads a bar at or after the period end (no look-ahead)", () => {
    const early = observations(wave, -70, 200);
    const withFuture = [...early, ...observations(() => 1, 200, 400)];
    const a = replayPaperPeriodRule({ spec: SPEC, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0 + 200 * M, feeRate: 0.0005, readWindow: () => early });
    const b = replayPaperPeriodRule({ spec: SPEC, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0 + 200 * M, feeRate: 0.0005, readWindow: () => withFuture });
    assert.deepEqual(b, a);
  });

  it("a flat market makes no trade and a zero return", () => {
    const replay = replayPaperPeriodRule({ spec: SPEC, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0 + 60 * M, feeRate: 0.0005, readWindow: () => observations(() => 100, -70, 60) });
    assert.deepEqual(replay, { bars: 60, trades: 0, closedNetReturn: 0, openMarkReturn: 0, openAtEnd: false });
  });

  it("rejects an invalid window or fee instead of guessing", () => {
    assert.throws(() => replayPaperPeriodRule({ spec: SPEC, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0, feeRate: 0.0005, readWindow: () => [] }), /WINDOW_INVALID/);
    assert.throws(() => replayPaperPeriodRule({ spec: SPEC, market: "KRW-XRP", periodStartAt: T0, periodEndAt: T0 + M, feeRate: -1, readWindow: () => [] }), /FEE_INVALID/);
  });

  it("the loop status publishes the parity in signed basis points and withdraws a malformed one", () => {
    const tracker = new ClosedLearningLoopStatusTracker(3_600_000);
    tracker.observeRollover({ status: "WAITING_FOR_EVALUATION_WINDOW" }, T0);
    tracker.observeRuleReplay({ periodId: "closed-learning-rollover:9:1", bars: 60, trades: 3, closedNetReturn: -0.0123, openMarkReturn: 0, paperNetReturn: -0.0004 });
    const evidence = tracker.snapshot()!.evidence!;
    assert.equal(evidence.replayTrades, 3);
    assert.equal(evidence.replayClosedNetBp, -123);
    assert.equal(evidence.replayPaperNetBp, -4);
    tracker.observeRuleReplay({ periodId: "x", bars: 1, trades: 0, closedNetReturn: Number.NaN, openMarkReturn: 0, paperNetReturn: 0 });
    assert.equal(tracker.snapshot()!.evidence?.replayPeriodId, undefined);
  });
});
