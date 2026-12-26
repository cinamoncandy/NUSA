import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PaperCandidateStrategySpec } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import { normalizePaperCandidateStrategy, paperCandidateExecutionBindingFingerprint } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import { VolatilityCompressionBreakoutStrategy } from "../../../packages/core/src/volatilityCompressionBreakoutStrategy";
import type { PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import { evaluatePaperCandidateStrategyWithV1 } from "./paperVolatilityCompressionCandidate";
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

function vcbBinding(spec: PaperCandidateStrategySpec): PaperCandidateExecutionBinding {
  const payload = Object.freeze({
    schemaVersion: 1 as const, status: "BOUND_UNVERIFIED" as const, authority: "PAPER_RESEARCH_ONLY" as const,
    liveAuthority: "NONE" as const, productionMutationAllowed: false as const, candidateId: spec.candidateId,
    datasetId: "synthetic-dataset", datasetContentSha256: "a".repeat(64), advisoryGeneratedAt: 1, periodStartAt: 2,
    advisoryFingerprintSha256: "b".repeat(64), candidateStrategy: normalizePaperCandidateStrategy(spec, spec.candidateId),
  });
  return Object.freeze({ ...payload, bindingFingerprintSha256: paperCandidateExecutionBindingFingerprint(payload) });
}

function evaluatePaperCandidateStrategy(spec: PaperCandidateStrategySpec, rows: readonly IntelligenceObservation[], now: number, market?: string, bars?: readonly (readonly [number, number])[]) {
  const chartRows = rows.filter((item) => item.source === "CHART");
  const mixedChartMarkets = market !== undefined && chartRows.some((item) => item.market?.trim().toUpperCase() !== market.trim().toUpperCase());
  const completedBars = bars ?? (spec.familyId === "volatility-compression-breakout"
    ? chartRows.map((item) => [item.observedAt, item.price!] as const)
    : undefined);
  return evaluatePaperCandidateStrategyWithV1(spec, rows, now, market, completedBars, spec.familyId === "volatility-compression-breakout" ? vcbBinding(spec) : undefined, mixedChartMarkets ? "MIXED" : market);
}

describe("PAPER candidate strategy semantics", () => {
  it("rejects extra strategy semantics instead of silently executing a different candidate", () => {
    for (const [familyId, parameters] of [
      ["sma-crossover", { shortPeriod: 2, longPeriod: 3 }],
      ["rsi-mean-reversion", { period: 2, oversold: 20, overbought: 80 }],
      ["donchian-breakout", { channelPeriod: 2 }],
      ["volatility-compression-breakout", { breakoutLookback: 10, compressionRatio: 0.7 }],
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

  it("replays only a frozen V1 compression breakout from completed closes", () => {
    const vcbSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec,
      candidateId: "vcb-10-0.70",
      familyId: "volatility-compression-breakout",
      lineageId: "volatility-compression-breakout-v1",
      parameters: Object.freeze({ breakoutLookback: 10, compressionRatio: 0.7 }),
    });
    const volatile = Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110);
    const compressed = Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1);
    const prefix = [...volatile, ...compressed, 100];
    const baseline = evaluatePaperCandidateStrategy(vcbSpec, observations(prefix), 100, "KRW-BTC");
    const breakout = evaluatePaperCandidateStrategy(vcbSpec, observations([...prefix, 105]), 100, "KRW-BTC");
    const firstEligibleBreakout = evaluatePaperCandidateStrategy(vcbSpec, observations([...prefix.slice(0, -1), 105]), 100, "KRW-BTC");
    assert.equal(baseline.action, "HOLD");
    assert.equal(firstEligibleBreakout.action, "BUY", "the first completed close with enough prior bars can establish the initial breakout transition");
    assert.equal(breakout.action, "BUY");
    assert.match(breakout.reason, /^VOLATILITY_COMPRESSION_BREAKOUT:10\/0\.70:prior=0:current=1:/);
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, observations([...prefix, 105, 106]), 100, "KRW-BTC").action, "HOLD", "extension must not duplicate a same-direction signal");
  });

  it("keeps the first eligible completed-close decision aligned across all nine frozen V1 candidates", () => {
    const prior = [
      ...Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110),
      ...Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1),
    ];
    for (const breakoutLookback of [10, 20, 30]) for (const compressionRatio of [0.5, 0.7, 0.9]) {
      const candidateSpec: PaperCandidateStrategySpec = Object.freeze({
        ...spec,
        candidateId: `vcb-${breakoutLookback}-${compressionRatio.toFixed(2)}`,
        familyId: "volatility-compression-breakout",
        lineageId: "volatility-compression-breakout-v1",
        parameters: Object.freeze({ breakoutLookback, compressionRatio }),
      });
      const prices = [...prior, 130];
      const paper = evaluatePaperCandidateStrategyWithV1(candidateSpec, observations(prices), 100, "KRW-BTC", undefined, vcbBinding(candidateSpec));
      const core = new VolatilityCompressionBreakoutStrategy(breakoutLookback, compressionRatio);
      let coreAction = "HOLD";
      prices.forEach((price, index) => {
        coreAction = core.onTick(
          { market: "KRW-BTC", price, timestamp: index + 1 },
          { market: "KRW-BTC", prices: prices.slice(0, index), positionQuantity: 0 },
        ).type;
      });
      assert.equal(paper.action, "BUY", `candidate ${candidateSpec.candidateId} should signal the first eligible breakout`);
      assert.equal(coreAction, paper.action, `candidate ${candidateSpec.candidateId} must match the core transition`);
    }
  });

  it("fails closed when finite chart prices overflow derived VCB return or variance calculations", () => {
    const vcbSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec, candidateId: "vcb-10-0.70", familyId: "volatility-compression-breakout",
      lineageId: "volatility-compression-breakout-v1", parameters: Object.freeze({ breakoutLookback: 10, compressionRatio: 0.7 }),
    });
    const overflow = observations([...Array(29).fill(100), 1e-308, 1e308, 100, 105]);
    const result = evaluatePaperCandidateStrategyWithV1(vcbSpec, overflow, 100, "KRW-BTC", undefined, vcbBinding(vcbSpec));
    assert.equal(result.action, "WAIT");
    assert.equal(result.reason, "INVALID_DERIVED_VCB_HISTORY");
    const invalidPriorPosition = observations([1e-308, 1e308, ...Array(30).fill(100), 90]);
    const priorResult = evaluatePaperCandidateStrategyWithV1(vcbSpec, invalidPriorPosition, 100, "KRW-BTC", undefined, vcbBinding(vcbSpec));
    assert.equal(priorResult.action, "WAIT", "invalid prior state must not be treated as flat before an apparent downside transition");
    assert.equal(priorResult.reason, "INVALID_DERIVED_VCB_HISTORY");
  });

  it("requires the exact PAPER candidate binding fingerprint for V1 decisions", () => {
    const vcbSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec, candidateId: "vcb-10-0.70", familyId: "volatility-compression-breakout",
      lineageId: "volatility-compression-breakout-v1", parameters: Object.freeze({ breakoutLookback: 10, compressionRatio: 0.7 }),
    });
    const rows = observations(Array.from({ length: 33 }, (_, index) => index < 21 ? (index % 2 === 0 ? 90 : 110) : index < 31 ? (index % 2 === 0 ? 100 : 100.1) : index === 31 ? 100 : 105));
    assert.equal(evaluatePaperCandidateStrategyWithV1(vcbSpec, rows, 100, "KRW-BTC").action, "WAIT");
    const stale = { ...vcbBinding(vcbSpec), candidateStrategy: { ...vcbSpec, codeSha: "e".repeat(40) } } as PaperCandidateExecutionBinding;
    assert.equal(evaluatePaperCandidateStrategyWithV1(vcbSpec, rows, 100, "KRW-BTC", undefined, stale).action, "WAIT");
    assert.equal(evaluatePaperCandidateStrategyWithV1(vcbSpec, rows, 100, "KRW-BTC", undefined, vcbBinding(vcbSpec)).action, "BUY");
    const binding = vcbBinding(vcbSpec);
    for (const changed of [
      { ...vcbSpec, specificationHash: "f".repeat(64) },
      { ...vcbSpec, codeSha: "e".repeat(40) },
      { ...vcbSpec, costModelVersion: "cost-v2" },
    ]) {
      assert.equal(evaluatePaperCandidateStrategyWithV1(changed, rows, 100, "KRW-BTC", undefined, binding).reason, "VCB_IMMUTABLE_BINDING_MISMATCH");
    }
    const mismatchedBars = rows.map((item) => [item.observedAt, item.price!] as const);
    assert.equal(evaluatePaperCandidateStrategyWithV1(vcbSpec, rows, 100, "KRW-BTC", [...mismatchedBars.slice(0, -1), [100, 104] as const], vcbBinding(vcbSpec), "KRW-BTC").reason, "VCB_COMPLETED_BARS_DO_NOT_MATCH_CHART_OBSERVATIONS");
    assert.equal(evaluatePaperCandidateStrategyWithV1(vcbSpec, rows, 100, "KRW-BTC", mismatchedBars.slice(1), vcbBinding(vcbSpec), "KRW-BTC").reason, "VCB_COMPLETED_BARS_DO_NOT_MATCH_CHART_OBSERVATIONS");
    assert.equal(evaluatePaperCandidateStrategyWithV1(vcbSpec, rows, 100, "KRW-BTC", [], vcbBinding(vcbSpec), "KRW-BTC").reason, "VCB_COMPLETED_BARS_DO_NOT_MATCH_CHART_OBSERVATIONS");
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, rows, 100, "KRW-BTC").action, "BUY");
    assert.equal(evaluatePaperCandidateStrategyWithV1(vcbSpec, [], 100, "KRW-BTC", [[99, 100], [100, 105]], vcbBinding(vcbSpec)).reason, "VCB_COMPLETED_BAR_MARKET_MISMATCH");
    assert.equal(evaluatePaperCandidateStrategyWithV1({ ...spec, candidateId: "vcb-10-0.70" }, rows, 100, "KRW-BTC").reason, "VCB_CANDIDATE_FAMILY_MISMATCH");
  });

  it("keeps compression warm-up prior-only and refuses stale breakout quotes", () => {
    const vcbSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec, candidateId: "vcb-10-0.70", familyId: "volatility-compression-breakout",
      lineageId: "volatility-compression-breakout-v1", parameters: Object.freeze({ breakoutLookback: 10, compressionRatio: 0.7 }),
    });
    const volatile = Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110);
    const compressed = Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1);
    const prefix = [...volatile, ...compressed, 100];
    const short = evaluatePaperCandidateStrategy(vcbSpec, observations(prefix.slice(1)), 100, "KRW-BTC");
    assert.notEqual(short.action, "BUY", "missing one required prior close cannot produce an actionable breakout");
    const stale = observations([...prefix, 105]).map((item, index, values) => index === values.length - 1 ? Object.freeze({ ...item, expiresAt: 9 }) : item);
    assert.notEqual(evaluatePaperCandidateStrategy(vcbSpec, stale, 10, "KRW-BTC").action, "BUY");
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, stale, Number.NaN, "KRW-BTC").action, "WAIT");
  });

  it("rejects malformed and non-frozen V1 candidate identities", () => {
    const base = { ...spec, familyId: "volatility-compression-breakout", lineageId: "volatility-compression-breakout-v1" };
    for (const candidate of [
      { ...base, candidateId: "vcb-10-0.70", parameters: { breakoutLookback: 15, compressionRatio: 0.7 } },
      { ...base, candidateId: "vcb-10-0.80", parameters: { breakoutLookback: 10, compressionRatio: 0.8 } },
      { ...base, candidateId: "wrong-id", parameters: { breakoutLookback: 10, compressionRatio: 0.7 } },
    ]) {
      assert.throws(() => evaluatePaperCandidateStrategy(candidate as PaperCandidateStrategySpec, observations([100]), 10, "KRW-BTC"), /frozen V1 identity/);
    }
    for (const candidate of [
      { ...base, candidateId: "vcb-10-0.70", parameters: { breakoutLookback: 10, compressionRatio: 0.7 }, specificationHash: "stale" },
      { ...base, candidateId: "vcb-10-0.70", parameters: { breakoutLookback: 10, compressionRatio: 0.7 }, codeSha: "stale" },
      { ...base, candidateId: "vcb-10-0.70", parameters: { breakoutLookback: 10, compressionRatio: 0.7 }, costModelVersion: " " },
    ]) {
      assert.throws(() => evaluatePaperCandidateStrategy(candidate as PaperCandidateStrategySpec, observations([100]), 10, "KRW-BTC"), /invalid|binding/);
    }
  });

  it("fails closed on malformed or non-monotonic completed bars", () => {
    const vcbSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec, candidateId: "vcb-10-0.70", familyId: "volatility-compression-breakout",
      lineageId: "volatility-compression-breakout-v1", parameters: Object.freeze({ breakoutLookback: 10, compressionRatio: 0.7 }),
    });
    for (const bars of [
      [[1, 100], [1, 101]] as const,
      [[1, 100], [2, Number.NaN]] as const,
      [[1, 100], [11, 101]] as const,
    ]) {
      const result = evaluatePaperCandidateStrategy(vcbSpec, [], 10, "KRW-BTC", bars);
      assert.equal(result.action, "WAIT");
      assert.equal(result.reason, "INVALID_COMPLETED_PAPER_BARS");
    }
  });

  it("fails closed on duplicate or out-of-order chart observations instead of choosing a price", () => {
    const vcbSpec: PaperCandidateStrategySpec = Object.freeze({
      ...spec, candidateId: "vcb-10-0.70", familyId: "volatility-compression-breakout",
      lineageId: "volatility-compression-breakout-v1", parameters: Object.freeze({ breakoutLookback: 10, compressionRatio: 0.7 }),
    });
    const prefix = [
      ...Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110),
      ...Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1),
      100,
      105,
    ];
    const source = observations(prefix);
    const duplicate = [...source.slice(0, -1), { ...source.at(-2)!, price: 104 }, source.at(-1)!];
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, duplicate, 100, "KRW-BTC").action, "WAIT");
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, [...source].reverse(), 100, "KRW-BTC").action, "WAIT");
    const malformedOtherMarket = [...source.slice(0, 1), { ...source[0]!, id: "bad-other-market", market: "KRW-ETH", price: Number.NaN }, ...source.slice(1)];
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, malformedOtherMarket, 100, "KRW-BTC").action, "WAIT");
    const outOfOrderOtherMarket = [...source.slice(0, 1), { ...source[0]!, id: "other-market-newer", market: "KRW-ETH", observedAt: 2 }, { ...source[0]!, id: "other-market-older", market: "KRW-ETH", observedAt: 1 }, ...source.slice(1)];
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, outOfOrderOtherMarket, 100, "KRW-BTC").action, "WAIT", "mixed-market chart input is ambiguous even when the requested market is complete");
    const foreignChart = [...source, { ...source[0]!, id: "foreign-market-chart", market: "KRW-ETH", observedAt: 99, expiresAt: 101 }];
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, foreignChart, 100, "KRW-BTC").action, "WAIT", "foreign chart rows cannot be silently filtered for an explicit market");
    const staleOutOfOrder = [...source.slice(0, 2), { ...source[0]!, id: "stale-out-of-order", observedAt: 1, expiresAt: 1 }, ...source.slice(2)];
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, staleOutOfOrder, 100, "KRW-BTC").action, "WAIT", "stale chart rows still participate in ordering validation");
    const malformedNonPriceSource = [...source.slice(0, 1), { ...source[0]!, id: "bad-news", source: "NEWS" as const, confidence: Number.NaN }, ...source.slice(1)];
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, malformedNonPriceSource, 100, "KRW-BTC").action, "BUY", "non-chart evidence cannot contaminate the explicitly supplied completed-bar series");
    assert.equal(evaluatePaperCandidateStrategy(vcbSpec, [...source.slice(0, 1), { ...source[1]!, market: "KRW-ETH" }, ...source.slice(2)], 100).action, "WAIT", "mixed markets without an explicit selection are ambiguous");
  });

  it("fails closed for an unsupported candidate family", () => {
    assert.throws(() => evaluatePaperCandidateStrategy({ ...spec, familyId: "unknown-family" }, observations([100, 101, 103]), 10, "KRW-BTC"), /unsupported PAPER candidate strategy family/);
  });
});
