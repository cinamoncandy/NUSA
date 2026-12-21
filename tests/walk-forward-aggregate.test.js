const test = require("node:test");
const assert = require("node:assert/strict");
const { runWalkForwardRequest, compoundedSequence } = require("../scripts/lib/walk-forward-runner.js");

function candle(openTime, close) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: close, high: close + 5, low: close - 5, close, volume: 1 };
}

function trendingCandles(count) {
  return Array.from({ length: count }, (_, i) => candle(i * 60_000, Math.round(100_000 + Math.sin(i / 6) * 800 + Math.sin(i / 40) * 4000)));
}

function baseRequest(candles) {
  return {
    schemaVersion: 1,
    id: "WF-AGGREGATE-001",
    market: "KRW-BTC",
    candles,
    windows: { trainingCandles: 150, validationCandles: 30, testCandles: 60, stepCandles: 60 },
    parameterGrid: [
      { shortWindow: 2, longWindow: 8 }, { shortWindow: 3, longWindow: 12 }, { shortWindow: 4, longWindow: 16 }, { shortWindow: 5, longWindow: 20 }, { shortWindow: 6, longWindow: 24 }
    ],
    selectionMetric: "RETURN_OVER_DRAWDOWN",
    minimumTrades: 1,
    execution: { initialCash: 10_000_000, feeRate: 0.0005, executionCosts: { spreadBps: 0, slippageBps: 10 }, latencyCandles: 0, riskPolicy: {} }
  };
}

test("compoundedSequence multiplies (1+r) across windows, not a plain sum", () => {
  const value = compoundedSequence([0.1, -0.05, 0.02]);
  assert.ok(Math.abs(value - (1.1 * 0.95 * 1.02 - 1)) < 1e-12);
  assert.notEqual(value, 0.1 - 0.05 + 0.02);
});

test("aggregate profitable/losing counts partition all PASSed windows by return sign; no-trade is a separate, non-exclusive dimension", () => {
  // noTradeTestWindows counts zero CLOSED (matched) trades, which can still coincide
  // with a nonzero return from an unclosed position marked to market -- so it is not
  // mutually exclusive with profitable/losing and must not be asserted as additive.
  const result = runWalkForwardRequest(baseRequest(trendingCandles(500)));
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  const { profitableTestWindows, losingTestWindows, noTradeTestWindows, passedWindowCount } = result.aggregate;
  assert.ok(profitableTestWindows + losingTestWindows <= passedWindowCount);
  assert.ok(noTradeTestWindows >= 0 && noTradeTestWindows <= passedWindowCount);
});

test("per-window and pooled trade metrics expose net closed-trade quality and execution costs", () => {
  const request = baseRequest(trendingCandles(500));
  request.execution.fillModel = { maxFillRatio: 0.5 };
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));

  const windows = result.windows.filter((window) => window.status === "PASS");
  const rows = windows.map((window) => window.test.summary.tradeMetrics);
  const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
  for (const window of windows) {
    const summary = window.test.summary;
    const metrics = summary.tradeMetrics;
    assert.equal(metrics.closedTradeCount, summary.tradeCount);
    assert.equal(metrics.partialFillCount, summary.partialFillCount);
    assert.equal(metrics.cancelledRemainderQuantity, summary.cancelledRemainderQuantity);
    assert.ok(metrics.partialFillCount <= metrics.fillCount);
    assert.equal(metrics.winningTradeCount + metrics.losingTradeCount + metrics.breakEvenTradeCount, metrics.closedTradeCount);
    assert.equal(metrics.closedTradeNetProfit, metrics.netWinningProfit - metrics.netLosingLoss);
    assert.equal(metrics.profitFactor, metrics.netLosingLoss > 0 ? metrics.netWinningProfit / metrics.netLosingLoss : null);
    assert.ok(Math.abs(metrics.totalTradingCost - (metrics.feesPaid + metrics.spreadCost + metrics.slippageCost)) < 1e-9);
    assert.ok(metrics.turnoverFractionOfInitialEquity >= 0);
    assert.ok(metrics.exposureFractionOfTestWindow >= 0 && metrics.exposureFractionOfTestWindow <= 1);
    assert.equal(metrics.winRate, metrics.closedTradeCount ? metrics.winningTradeCount / metrics.closedTradeCount : null);
  }

  const pooled = result.aggregate.tradeMetrics;
  const closedTradeCount = sum("closedTradeCount");
  assert.ok(pooled.partialFillCount > 0);
  assert.equal(pooled.partialFillCount, sum("partialFillCount"));
  assert.equal(pooled.cancelledRemainderQuantity, sum("cancelledRemainderQuantity"));
  assert.equal(pooled.closedTradeCount, closedTradeCount);
  assert.equal(pooled.winningTradeCount, sum("winningTradeCount"));
  assert.equal(pooled.losingTradeCount, sum("losingTradeCount"));
  assert.equal(pooled.closedTradeNetProfit, sum("closedTradeNetProfit"));
  assert.equal(pooled.averageWinNet, pooled.winningTradeCount ? pooled.netWinningProfit / pooled.winningTradeCount : null);
  assert.equal(pooled.averageLossNet, pooled.losingTradeCount ? pooled.netLosingLoss / pooled.losingTradeCount : null);
  assert.equal(pooled.totalTradingCost, sum("totalTradingCost"));
  assert.equal(
    pooled.expectancyNetPerClosedTrade,
    closedTradeCount ? pooled.closedTradeNetProfit / closedTradeCount : null
  );
  assert.equal(
    pooled.meanExposureFractionPerTestWindow,
    rows.length ? sum("exposureFractionOfTestWindow") / rows.length : 0
  );
});

test("aggregate risk metrics state their window-return basis and report unannualized Sharpe, Sortino, and HAC interval", () => {
  const result = runWalkForwardRequest(baseRequest(trendingCandles(2000)));
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  const windows = result.windows.filter((window) => window.status === "PASS");
  const values = windows.map((window) => window.test.summary.totalReturn);
  const risk = result.aggregate.riskMetrics;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const sampleDeviation = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
  const downsideDeviation = Math.sqrt(values.reduce((sum, value) => sum + Math.min(0, value) ** 2, 0) / values.length);

  assert.equal(risk.contractId, "ALPHA_GAUNTLET_WINDOW_RISK_METRICS_V1");
  assert.equal(risk.returnBasis, "PASS_TEST_WINDOW_NET_MARK_TO_MARKET_TOTAL_RETURN");
  assert.equal(risk.observationUnit, "FIXED_LENGTH_TEST_WINDOW");
  assert.equal(risk.testWindowCandles, 60);
  assert.equal(risk.candleInterval, "1m");
  assert.equal(risk.annualized, false);
  assert.equal(risk.riskFreeReturnPerWindow, 0);
  assert.equal(risk.downsideTargetReturnPerWindow, 0);
  assert.equal(risk.sampleCount, values.length);
  assert.ok(Math.abs(risk.meanReturnPerWindow - mean) < 1e-12);
  assert.ok(Math.abs(risk.sampleStandardDeviationPerWindow - sampleDeviation) < 1e-12);
  assert.ok(Math.abs(risk.sharpeRatio - mean / sampleDeviation) < 1e-12);
  assert.ok(Math.abs(risk.downsideDeviationPerWindow - downsideDeviation) < 1e-12);
  assert.equal(risk.sortinoRatio, downsideDeviation > 0 ? mean / downsideDeviation : null);
  assert.equal(risk.meanReturnInterval95Hac.method, "NEWEY_WEST_BARTLETT_NORMAL_95");
  assert.equal(risk.meanReturnInterval95Hac.status, "AVAILABLE");
  assert.equal(risk.meanReturnInterval95Hac.sampleCount, values.length);
  assert.equal(risk.meanReturnInterval95Hac.tStatisticMethod, "MEAN_DIVIDED_BY_NEWEY_WEST_BARTLETT_STANDARD_ERROR");
  assert.equal(risk.meanReturnInterval95Hac.tStatisticUse, "DESCRIPTIVE_ONLY; NO_P_VALUE_OR_PROMOTION_GATE");
  assert.ok(Math.abs(risk.meanReturnInterval95Hac.tStatistic - mean / risk.meanReturnInterval95Hac.standardError) < 1e-12);
  assert.ok(risk.meanReturnInterval95Hac.lowerBound <= mean);
  assert.ok(risk.meanReturnInterval95Hac.upperBound >= mean);
  assert.equal(
    result.aggregate.maxDrawdownConvention,
    "PEAK_TO_TROUGH_FRACTION_OF_SEQUENTIALLY_COMPOUNDED_PASS_TEST_MARK_TO_MARKET_EQUITY"
  );
  assert.ok(result.aggregate.aggregateMaxDrawdown >= 0 && result.aggregate.aggregateMaxDrawdown <= 1);
});

test("HAC interval stays unavailable when fewer than eight test windows are available", () => {
  const result = runWalkForwardRequest(baseRequest(trendingCandles(500)));
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  const interval = result.aggregate.riskMetrics.meanReturnInterval95Hac;
  assert.ok(interval.sampleCount < interval.minimumTestWindows);
  assert.equal(interval.status, "INSUFFICIENT_TEST_WINDOWS");
  assert.equal(interval.tStatistic, null);
  assert.equal(interval.lowerBound, null);
  assert.equal(interval.upperBound, null);
});

test("compoundedOosReturn matches the product-of-(1+return) formula over recorded test returns", () => {
  const result = runWalkForwardRequest(baseRequest(trendingCandles(500)));
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  const expected = compoundedSequence(result.windows.map((w) => w.test.summary.totalReturn));
  assert.ok(Math.abs(expected - result.aggregate.compoundedOosReturn) < 1e-9);
});

test("benchmarks include cash (always flat), buy-and-hold, and fixed 5/20", () => {
  const result = runWalkForwardRequest(baseRequest(trendingCandles(500)));
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.benchmarks.cash.compoundedReturn, 0);
  assert.ok(Number.isFinite(result.benchmarks.buyAndHold.compoundedReturn));
  assert.ok(Number.isFinite(result.benchmarks.fixedParameter5x20.compoundedReturn));
});

test("parameter stability summary reports a most-selected parameter drawn from the grid", () => {
  const result = runWalkForwardRequest(baseRequest(trendingCandles(500)));
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  const gridKeys = new Set(result.parameterGrid.map((p) => `${p.shortWindow}/${p.longWindow}`));
  assert.ok(gridKeys.has(result.aggregate.parameterStability.mostSelectedParameter));
  assert.ok(result.aggregate.parameterStability.parameterSwitchCount >= 0);
  assert.ok(result.aggregate.parameterStability.uniqueParameterCount >= 1);
});

test("degradation records one entry per PASSed window with training/validation/test deltas", () => {
  const result = runWalkForwardRequest(baseRequest(trendingCandles(500)));
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.aggregate.degradation.perWindow.length, result.aggregate.passedWindowCount);
  for (const entry of result.aggregate.degradation.perWindow) assert.ok(typeof entry.trainingToTest === "number");
});

test("the result is JSON-serializable", () => {
  const result = runWalkForwardRequest(baseRequest(trendingCandles(400)));
  assert.doesNotThrow(() => JSON.stringify(result));
});

test("the input request object is not mutated by the runner", () => {
  const request = baseRequest(trendingCandles(400));
  const before = JSON.parse(JSON.stringify(request));
  runWalkForwardRequest(request);
  assert.deepEqual(request, before);
});
