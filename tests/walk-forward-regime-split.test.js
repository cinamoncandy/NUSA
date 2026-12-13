const test = require("node:test");
const assert = require("node:assert/strict");
const { runWalkForwardRequest } = require("../scripts/lib/walk-forward-runner.js");
const { verifyWalkForwardResult } = require("../scripts/lib/walk-forward-verifier.js");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");

function candles(count = 420) {
  return Array.from({ length: count }, (_, index) => {
    const close = 100_000 + index * 12 + Math.sin(index / 5) * 450;
    const openTime = index * 60_000;
    return {
      market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000,
      open: close, high: close + 25, low: close - 25, close, volume: 1_000 + (index % 11) * 25
    };
  });
}

function request() {
  return {
    schemaVersion: 1,
    id: "WF-REGIME-SPLIT-TEST",
    market: "KRW-BTC",
    candles: candles(),
    windows: { trainingCandles: 100, validationCandles: 20, testCandles: 40, stepCandles: 40, untouchedOosTailCandles: 10 },
    parameterGrid: [
      { shortWindow: 2, longWindow: 8 }, { shortWindow: 3, longWindow: 12 },
      { shortWindow: 4, longWindow: 16 }, { shortWindow: 5, longWindow: 20 }
    ],
    selectionMetric: "RETURN_OVER_DRAWDOWN",
    minimumTrades: 1,
    execution: { initialCash: 10_000_000, feeRate: 0.0005, executionCosts: { spreadBps: 0, slippageBps: 10 }, latencyCandles: 0, riskPolicy: {} },
    regimeSplit: {
      required: true,
      classifierConfig: {
        trendLookback: 10,
        volatilityLookback: 10,
        liquidityLookback: 10,
        trendThreshold: 0.001,
        lowVolatilityThreshold: 0.0001,
        highVolatilityThreshold: 0.02,
        lowLiquidityThreshold: 0.5,
        highLiquidityThreshold: 2,
        minimumSamples: 10,
        classifierVersion: "walk-forward-regime-test-v1"
      }
    }
  };
}

test("regime context uses only candles available before its test window", () => {
  const input = request();
  const baseline = runWalkForwardRequest(input);
  assert.equal(baseline.status, "PASS", JSON.stringify(baseline.failures));
  assert.equal(verifyWalkForwardResult(input, baseline).status, "PASS");

  const firstTestStart = baseline.windows[0].boundaries.testStartIndex;
  const changed = structuredClone(input);
  for (let index = firstTestStart; index < changed.candles.length; index += 1) {
    const candle = changed.candles[index];
    const close = candle.close * 1.4;
    candle.open = close;
    candle.high = close + 25;
    candle.low = close - 25;
    candle.close = close;
    candle.volume *= 7;
  }
  const changedResult = runWalkForwardRequest(changed);
  assert.equal(changedResult.status, "PASS", JSON.stringify(changedResult.failures));
  assert.deepEqual(changedResult.windows[0].regimeContext, baseline.windows[0].regimeContext);
  assert.equal(verifyWalkForwardResult(changed, changedResult).status, "PASS");
});

test("required regime split fails closed without a classifier configuration", () => {
  const input = request();
  delete input.regimeSplit.classifierConfig;
  const result = runWalkForwardRequest(input);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((message) => message.includes("classifierConfig is required")));
  const verification = verifyWalkForwardResult(input, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("classifierConfig is required")));
});

test("independent verifier rejects altered regime context and regrouped aggregate", () => {
  const input = request();
  const original = runWalkForwardRequest(input);
  const alteredContext = structuredClone(original);
  alteredContext.windows[0].regimeContext.sourceEndIndex += 1;
  const contextCheck = verifyWalkForwardResult(input, alteredContext);
  assert.equal(contextCheck.status, "FAIL");
  assert.ok(contextCheck.errors.some((message) => message.includes("regimeContext")));

  const alteredAggregate = structuredClone(original);
  alteredAggregate.aggregate.regimeSplit.byRegime = {};
  alteredAggregate.hashes.aggregateResultSha256 = canonicalHash(alteredAggregate.aggregate);
  const aggregateCheck = verifyWalkForwardResult(input, alteredAggregate);
  assert.equal(aggregateCheck.status, "FAIL");
  assert.ok(aggregateCheck.errors.some((message) => message.includes("independently recomputed pre-test groups")));
});

test("unknown regimes remain visible and are not silently removed", () => {
  const input = request();
  input.regimeSplit.classifierConfig.minimumSamples = 10_000;
  const result = runWalkForwardRequest(input);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  const summary = result.aggregate.regimeSplit;
  assert.equal(summary.status, "PARTIAL_UNKNOWN");
  assert.equal(summary.unknownWindowCount, result.windows.length);
  assert.equal(summary.byRegime["UNKNOWN|UNKNOWN|UNKNOWN"].windowCount, result.windows.filter((window) => window.status === "PASS").length);
  assert.equal(verifyWalkForwardResult(input, result).status, "PASS");
});
