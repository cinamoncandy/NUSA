const test = require("node:test");
const assert = require("node:assert/strict");
const { runWalkForwardRequest } = require("../scripts/lib/walk-forward-runner.js");

function candle(openTime, overrides = {}) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: 100, high: 110, low: 90, close: 105, volume: 1, ...overrides };
}

function baseRequest(candleCount = 260) {
  const candles = [];
  for (let i = 0; i < candleCount; i += 1) candles.push(candle(i * 60_000, { close: 100 + Math.sin(i / 5) * 10 }));
  return {
    schemaVersion: 1,
    id: "WF-TEST-001",
    market: "KRW-BTC",
    candles,
    windows: { trainingCandles: 100, validationCandles: 20, testCandles: 40, stepCandles: 40 },
    parameterGrid: [
      { shortWindow: 2, longWindow: 8 }, { shortWindow: 3, longWindow: 12 }, { shortWindow: 4, longWindow: 16 }, { shortWindow: 5, longWindow: 20 }
    ],
    selectionMetric: "RETURN_OVER_DRAWDOWN",
    minimumTrades: 1,
    execution: { initialCash: 10_000_000, feeRate: 0.0005, executionCosts: { spreadBps: 0, slippageBps: 10 }, latencyCandles: 0, riskPolicy: {} }
  };
}

test("a well-formed request is accepted (execution runs, may PASS or FAIL on trade content but not on schema)", () => {
  const result = runWalkForwardRequest(baseRequest());
  assert.notEqual(result.failures?.length, undefined);
  assert.deepEqual(result.failures, []);
  assert.equal(result.executionCostBasis.conditions[0].totalBpsPerSide, 15);
});

test("a required untouched OOS tail is reserved from every candidate backtest", () => {
  const request = baseRequest(300);
  request.windows.untouchedOosTailCandles = 20;
  request.windows.requireUntouchedOosTail = true;
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.windowPlan.evaluationCandleCount, 280);
  assert.equal(result.windowPlan.untouchedOosTailCandles, 20);
  assert.deepEqual(result.untouchedOosTail, { status: "UNTOUCHED", candleCount: 20 });
  assert.ok(result.windows.every((window) => window.boundaries.testEndIndex < 280));

  const changedTailRequest = JSON.parse(JSON.stringify(request));
  for (const point of changedTailRequest.candles.slice(-20)) {
    point.open = 9_000_000;
    point.high = 9_000_000;
    point.low = 9_000_000;
    point.close = 9_000_000;
  }
  const changedTailResult = runWalkForwardRequest(changedTailRequest);
  assert.equal(changedTailResult.status, "PASS", JSON.stringify(changedTailResult.failures));
  assert.notEqual(changedTailResult.dataset.datasetContentSha256, result.dataset.datasetContentSha256);
  assert.deepEqual(changedTailResult.windowPlan, result.windowPlan);
  assert.deepEqual(changedTailResult.aggregate, result.aggregate);
  assert.deepEqual(
    changedTailResult.windows.map((window) => ({ boundaries: window.boundaries, selectedParameter: window.selectedParameter, test: window.test.summary })),
    result.windows.map((window) => ({ boundaries: window.boundaries, selectedParameter: window.selectedParameter, test: window.test.summary }))
  );
});

test("a required untouched OOS tail must be positive and must leave evaluation candles", () => {
  const missing = baseRequest();
  missing.windows.requireUntouchedOosTail = true;
  const missingResult = runWalkForwardRequest(missing);
  assert.equal(missingResult.status, "FAIL");
  assert.ok(missingResult.failures.some((message) => message.includes("must be positive when requireUntouchedOosTail")));

  const oversized = baseRequest(260);
  oversized.windows.untouchedOosTailCandles = 260;
  oversized.windows.requireUntouchedOosTail = true;
  const oversizedResult = runWalkForwardRequest(oversized);
  assert.equal(oversizedResult.status, "FAIL");
  assert.ok(oversizedResult.failures.some((message) => message.includes("leave at least one candle available")));
});

test("invalid untouched OOS tail declarations fail closed", () => {
  for (const declaredTail of [-1, null, 1.5]) {
    const request = baseRequest();
    request.windows.untouchedOosTailCandles = declaredTail;
    const result = runWalkForwardRequest(request);
    assert.equal(result.status, "FAIL");
    assert.ok(result.failures.some((message) => message.includes("untouchedOosTailCandles must be a non-negative safe integer")));
  }
});

test("execution cost below 15 bps per side is rejected", () => {
  const request = baseRequest();
  request.execution.executionCosts.slippageBps = 9.99;
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((message) => message.includes("at least 15 bps per side")));
});

test("missing schemaVersion is rejected", () => {
  const request = baseRequest(); delete request.schemaVersion;
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("schemaVersion")));
});

test("empty candles array is rejected", () => {
  const request = baseRequest(); request.candles = [];
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
});

test("stepCandles smaller than testCandles is rejected (would overlap test windows)", () => {
  const request = baseRequest(); request.windows.stepCandles = 10; request.windows.testCandles = 40;
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("stepCandles")));
});

test("fewer than 4 parameterGrid candidates is rejected", () => {
  const request = baseRequest(); request.parameterGrid = request.parameterGrid.slice(0, 2);
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("parameterGrid must contain")));
});

test("more than 12 parameterGrid candidates is rejected", () => {
  const request = baseRequest();
  request.parameterGrid = Array.from({ length: 13 }, (_, i) => ({ shortWindow: i + 1, longWindow: i + 30 }));
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
});

test("a duplicate parameterGrid tuple is rejected", () => {
  const request = baseRequest();
  request.parameterGrid.push({ ...request.parameterGrid[0] });
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("duplicate parameterGrid tuple")));
});

test("longWindow <= shortWindow is rejected", () => {
  const request = baseRequest();
  request.parameterGrid[0] = { shortWindow: 10, longWindow: 5 };
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
});

test("longWindow >= trainingCandles is rejected (cannot warm up within training)", () => {
  const request = baseRequest();
  request.parameterGrid[0] = { shortWindow: 5, longWindow: request.windows.trainingCandles };
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("smaller than windows.trainingCandles")));
});

test("an unsupported selectionMetric is rejected", () => {
  const request = baseRequest(); request.selectionMetric = "SHARPE";
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("selectionMetric")));
});

test("extra execution latency is rejected because BacktestEngine uses a fixed one-observation delay", () => {
  const request = baseRequest(); request.execution.latencyCandles = 1;
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("execution.latencyCandles must be 0")));
});

test("a negative minimumTrades is rejected", () => {
  const request = baseRequest(); request.minimumTrades = -1;
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
});

test("a non-positive execution.initialCash is rejected", () => {
  const request = baseRequest(); request.execution.initialCash = 0;
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
});
