import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PaperCandidateStrategySpec } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import { normalizePaperCandidateStrategy } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import { evaluatePaperCandidateStrategy } from "./paperCandidateStrategy";
import type { IntelligenceObservation } from "./marketIntelligenceFusion";

const spec: PaperCandidateStrategySpec = Object.freeze({
  candidateId: "candidate-a",
  familyId: "sma-crossover",
  lineageId: "sma-v1",
  specificationHash: "a".repeat(64),
  codeSha: "b".repeat(40),
  costModelVersion: "cost-v1",
  parameters: Object.freeze({ shortPeriod: 2, longPeriod: 3 }),
});

function observations(prices: readonly number[]): readonly IntelligenceObservation[] {
  return Object.freeze(prices.map((price, index) => Object.freeze({
    id: `tick-${index}`,
    source: "CHART" as const,
    market: "KRW-BTC",
    price,
    sentiment: 0,
    confidence: 1,
    observedAt: index + 1,
    expiresAt: 100,
    summary: `price=${price}`,
  })));
}

describe("PAPER candidate strategy semantics", () => {
  it("rejects extra strategy semantics instead of silently executing a different candidate", () => {
    for (const [familyId, parameters] of [
      ["sma-crossover", { shortPeriod: 2, longPeriod: 3 }],
      ["rsi-mean-reversion", { period: 2, oversold: 20, overbought: 80 }],
      ["donchian-breakout", { channelPeriod: 2 }],
    ] as const) {
      assert.throws(() => evaluatePaperCandidateStrategy(normalizePaperCandidateStrategy({ ...spec, familyId, parameters: { ...parameters, regimeFilter: "UP_ONLY" } }, spec.candidateId), observations([100, 101, 103, 105]), 10, "KRW-BTC"), /parameter names are invalid/);
    }
  });
  it("uses the bound SMA parameters to produce a deterministic direction", () => {
    const rising = evaluatePaperCandidateStrategy(spec, observations([99, 100, 101, 103]), 10, "KRW-BTC");
    const falling = evaluatePaperCandidateStrategy(spec, observations([104, 103, 101, 100]), 10, "KRW-BTC");
    assert.equal(rising.action, "BUY");
    assert.equal(falling.action, "SELL");
    assert.equal(rising.reason, "SMA_CROSSOVER:2/3:short=102:long=101.3333");
    assert.deepEqual(rising, evaluatePaperCandidateStrategy(spec, [...observations([99, 100, 101, 103])].reverse().reverse(), 10, "KRW-BTC"));
  });

  it("does not emit an actionable signal below the canonical execution confidence", () => {
    const result = evaluatePaperCandidateStrategy(spec, observations([100, 101, 103]), 10, "KRW-BTC");
    assert.equal(result.confidence, 0.5);
    assert.equal(result.action, "WAIT");
  });

  it("waits without fabricating a signal until the exact lookback is available", () => {
    const result = evaluatePaperCandidateStrategy(spec, observations([100, 101]), 10, "KRW-BTC");
    assert.equal(result.action, "WAIT");
    assert.equal(result.score, 0);
    assert.match(result.reason, /^INSUFFICIENT_SMA_OBSERVATIONS:/);
  });

  it("replays exact RSI mean-reversion crossing semantics from the immutable binding", () => {
    const rsiSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec,
      candidateId: "rsi-2-40-60",
      familyId: "rsi-mean-reversion",
      lineageId: "rsi-v1",
      parameters: Object.freeze({ period: 2, oversold: 20, overbought: 80 }),
    });
    const recovered = evaluatePaperCandidateStrategy(rsiSpec, observations([40, 20, 20, 60]), 10, "KRW-BTC");
    const rejected = evaluatePaperCandidateStrategy(rsiSpec, observations([60, 80, 80, 40]), 10, "KRW-BTC");
    assert.equal(recovered.action, "BUY");
    assert.equal(rejected.action, "SELL");
    assert.match(recovered.reason, /^RSI_MEAN_REVERSION:2:20\/80:/);
  });

  it("RSI waits until enough point-in-time observations exist", () => {
    const rsiSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec, familyId: "rsi-mean-reversion", parameters: Object.freeze({ period: 14, oversold: 30, overbought: 70 }),
    });
    const result = evaluatePaperCandidateStrategy(rsiSpec, observations([100, 99, 98]), 10, "KRW-BTC");
    assert.equal(result.action, "WAIT");
    assert.match(result.reason, /^INSUFFICIENT_RSI_OBSERVATIONS:/);
  });

  it("replays exact Donchian breakout transition semantics from the immutable binding", () => {
    const donchianSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec,
      candidateId: "donchian-2",
      familyId: "donchian-breakout",
      lineageId: "donchian-breakout-v1",
      parameters: Object.freeze({ channelPeriod: 2 }),
    });
    const baseline = evaluatePaperCandidateStrategy(donchianSpec, observations([100, 101, 102]), 10, "KRW-BTC");
    const breakout = evaluatePaperCandidateStrategy(donchianSpec, observations([100, 110, 105, 130]), 10, "KRW-BTC");
    const breakdown = evaluatePaperCandidateStrategy(donchianSpec, observations([130, 120, 125, 100]), 10, "KRW-BTC");
    assert.equal(baseline.action, "HOLD", "first eligible observation establishes the same stateful baseline as the core strategy");
    assert.equal(breakout.action, "BUY");
    assert.equal(breakdown.action, "SELL");
    assert.match(breakout.reason, /^DONCHIAN_BREAKOUT:2:prior=0:current=1:/);
  });

  it("buys only after a surge, bounded supported pullback, and two rising closes", () => {
    const surgePullbackSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec,
      candidateId: "surge-pullback-v1",
      familyId: "surge-pullback-buy",
      lineageId: "surge-pullback-buy-v1",
      parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
    });
    const confirmed = evaluatePaperCandidateStrategy(surgePullbackSpec, [], 600_000, "KRW-BTC", [
      [60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100], [300_000, 104.5], [360_000, 103], [420_000, 102], [480_000, 102.5], [540_000, 103],
    ], Object.freeze({ status: "FLAT" }));
    assert.equal(confirmed.action, "BUY");
    assert.match(confirmed.reason, /^SURGE_PULLBACK_BUY:4:/);
    assert.deepEqual(confirmed.surgePullbackEntryEvidence?.pullbackCloses, [[360_000, 103], [420_000, 102]]);
    const chaseOnly = evaluatePaperCandidateStrategy(surgePullbackSpec, [], 480_000, "KRW-BTC", [
      [60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100], [300_000, 104.5], [360_000, 104.8], [420_000, 105],
    ], Object.freeze({ status: "FLAT" }));
    assert.equal(chaseOnly.action, "HOLD", "a surge without a supported pullback and rebound is not a buy");
    const brokenSupport = evaluatePaperCandidateStrategy(surgePullbackSpec, [], 600_000, "KRW-BTC", [
      [60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100], [300_000, 104.5], [360_000, 102], [420_000, 101], [480_000, 101.5], [540_000, 102],
    ], Object.freeze({ status: "FLAT" }));
    assert.equal(brokenSupport.action, "HOLD", "a pullback beyond the fixed retracement bound is not supported");
  });

  it("fails closed when completed minute closes contain a gap inside the signal window", () => {
    const s = { ...spec, familyId: "surge-pullback-buy", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 } } as PaperCandidateStrategySpec;
    const closes: readonly (readonly [number, number])[] = [
      [60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100],
      [300_000, 104.5], [420_000, 103], [480_000, 102], [540_000, 102.5], [600_000, 103],
    ];
    const result = evaluatePaperCandidateStrategy(s, [], 620_000, "KRW-BTC", closes, Object.freeze({ status: "FLAT" }));
    assert.equal(result.action, "WAIT");
    assert.equal(result.reason, "SURGE_PULLBACK_MINUTE_CLOSES_GAPPED");
  });


  it("fails closed when the OFT position context is missing", () => {
    const s = { ...spec, familyId: "surge-pullback-buy", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 } } as PaperCandidateStrategySpec;
    const result = evaluatePaperCandidateStrategy(s, [], 600_000, "KRW-BTC", [[60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100], [300_000, 104.5], [360_000, 103], [420_000, 102], [480_000, 102.5], [540_000, 103]]);
    assert.equal(result.action, "WAIT");
    assert.equal(result.reason, "SURGE_PULLBACK_POSITION_CONTEXT_REQUIRED");
  });

  it("requires completed minute closes for a flat OFT entry evaluation", () => {
    const s = { ...spec, familyId: "surge-pullback-buy", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 } } as PaperCandidateStrategySpec;
    const result = evaluatePaperCandidateStrategy(s, observations([100, 100, 100, 100, 104.5, 103, 102, 102.5, 103]), 20, "KRW-BTC", undefined, Object.freeze({ status: "FLAT" }));
    assert.equal(result.action, "WAIT");
    assert.equal(result.reason, "SURGE_PULLBACK_MINUTE_CLOSES_REQUIRED");
  });

  it("emits stop, 2R target, or 12 completed-minute time exit from actual position context", () => {
    const s = { ...spec, familyId: "surge-pullback-buy", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 } } as PaperCandidateStrategySpec;
    const fillAt = 1_000_000;
    const position = Object.freeze({ status: "OPEN" as const, fillPrice: 103, fillAt, pullbackCloses: Object.freeze([[760_000, 103], [820_000, 102], [880_000, 102.5]] as const) });
    const stop = evaluatePaperCandidateStrategy(s, [], fillAt + 60_000, "KRW-BTC", [[fillAt + 60_000, 102]], position);
    const target = evaluatePaperCandidateStrategy(s, [], fillAt + 60_000, "KRW-BTC", [[fillAt + 60_000, 105]], position);
    const bars = Array.from({ length: 12 }, (_, i) => [fillAt + (i + 1) * 60_000, 103] as const);
    const time = evaluatePaperCandidateStrategy(s, [], fillAt + 12 * 60_000, "KRW-BTC", bars, position);
    assert.match(stop.reason, /^SURGE_PULLBACK_EXIT:STOP:/);
    assert.match(target.reason, /^SURGE_PULLBACK_EXIT:TARGET:/);
    assert.match(time.reason, /^SURGE_PULLBACK_EXIT:TIME:/);
  });

  it("does not derive a stop, target, or time exit across missing post-fill minute closes", () => {
    const s = { ...spec, familyId: "surge-pullback-buy", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 } } as PaperCandidateStrategySpec;
    const fillAt = 1_000_000;
    const position = Object.freeze({ status: "OPEN" as const, fillPrice: 103, fillAt, pullbackCloses: Object.freeze([[760_000, 103], [820_000, 102]] as const) });
    const result = evaluatePaperCandidateStrategy(s, [], fillAt + 3 * 60_000, "KRW-BTC", [
      [fillAt + 60_000, 103], [fillAt + 180_000, 102],
    ], position);
    assert.equal(result.action, "WAIT");
    assert.equal(result.reason, "SURGE_PULLBACK_MINUTE_CLOSES_GAPPED");
  });

  it("fails closed when the first completed close after the fill is missing", () => {
    const s = { ...spec, familyId: "surge-pullback-buy", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 } } as PaperCandidateStrategySpec;
    const fillAt = 1_000_000;
    const position = Object.freeze({ status: "OPEN" as const, fillPrice: 103, fillAt, pullbackCloses: Object.freeze([[760_000, 103], [820_000, 102]] as const) });
    const result = evaluatePaperCandidateStrategy(s, [], fillAt + 2 * 60_000, "KRW-BTC", [
      [fillAt + 2 * 60_000, 101],
    ], position);
    assert.equal(result.action, "WAIT");
    assert.equal(result.reason, "SURGE_PULLBACK_MINUTE_CLOSES_GAPPED");
  });

  it("fails closed for future fill or minute-close evidence", () => {
    const s = { ...spec, familyId: "surge-pullback-buy", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 } } as PaperCandidateStrategySpec;
    const fillAt = 1_000_000;
    const position = Object.freeze({ status: "OPEN" as const, fillPrice: 103, fillAt, pullbackCloses: Object.freeze([[760_000, 103], [820_000, 102], [880_000, 102.5]] as const) });
    const futureFill = evaluatePaperCandidateStrategy(s, [], fillAt - 1, "KRW-BTC", [], position);
    const futureClose = evaluatePaperCandidateStrategy(s, [], fillAt + 30_000, "KRW-BTC", [[fillAt + 60_000, 102]], position);
    assert.equal(futureFill.reason, "SURGE_PULLBACK_POSITION_CONTEXT_INVALID");
    assert.equal(futureClose.reason, "SURGE_PULLBACK_MINUTE_CLOSES_INVALID");
    assert.equal(futureFill.action, "WAIT");
    assert.equal(futureClose.action, "WAIT");
  });

  it("returns the earliest exit and gives stop priority over simultaneous time exit", () => {
    const s = { ...spec, familyId: "surge-pullback-buy", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 } } as PaperCandidateStrategySpec;
    const fillAt = 1_000_000;
    const position = Object.freeze({ status: "OPEN" as const, fillPrice: 103, fillAt, pullbackCloses: Object.freeze([[760_000, 103], [820_000, 102], [880_000, 102.5]] as const) });
    const bars = Array.from({ length: 12 }, (_, i) => [fillAt + (i + 1) * 60_000, i === 11 ? 102 : 103] as const);
    const result = evaluatePaperCandidateStrategy(s, [], fillAt + 12 * 60_000, "KRW-BTC", bars, position);
    assert.match(result.reason, /^SURGE_PULLBACK_EXIT:STOP:/);
    assert.equal(result.observedAt, fillAt + 12 * 60_000);
  });

  it("Donchian excludes the current observation from its channel and waits before a baseline exists", () => {
    const donchianSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec, familyId: "donchian-breakout", parameters: Object.freeze({ channelPeriod: 3 }),
    });
    const short = evaluatePaperCandidateStrategy(donchianSpec, observations([100, 101, 102]), 10, "KRW-BTC");
    const selfExtension = evaluatePaperCandidateStrategy(donchianSpec, observations([100, 101, 102, 103]), 10, "KRW-BTC");
    assert.equal(short.action, "WAIT");
    assert.match(short.reason, /^INSUFFICIENT_DONCHIAN_OBSERVATIONS:/);
    assert.equal(selfExtension.action, "HOLD", "the first breakout-shaped close establishes baseline instead of self-confirming a trade");
  });

  it("fails closed for invalid Donchian parameters", () => {
    for (const channelPeriod of [1, 501, 2.5, Number.NaN]) {
      assert.throws(
        () => evaluatePaperCandidateStrategy({ ...spec, familyId: "donchian-breakout", parameters: { channelPeriod } }, observations([100, 101, 102, 103]), 10, "KRW-BTC"),
        /PAPER Donchian candidate parameters are invalid/,
      );
    }
  });

  it("fails closed for an unsupported candidate family", () => {
    assert.throws(() => evaluatePaperCandidateStrategy({ ...spec, familyId: "unknown-family" }, observations([100, 101, 103]), 10, "KRW-BTC"), /unsupported PAPER candidate strategy family/);
  });
});
