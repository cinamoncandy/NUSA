const test = require("node:test");
const assert = require("node:assert/strict");
const { runWalkForwardRequest } = require("../scripts/lib/walk-forward-runner.js");
const { verifyWalkForwardResult } = require("../scripts/lib/walk-forward-verifier.js");
const { buildWalkForwardLedgerTrial } = require("../scripts/lib/walk-forward-result-ledger.js");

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

test("declared minimum notional and deterministic fill cap reach PaperBroker and are recorded", () => {
  const request = baseRequest();
  request.execution.riskPolicy.minOrderNotional = 0.01;
  request.execution.fillModel = { maxFillRatio: 0.5 };
  const result = runWalkForwardRequest(request);

  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.deepEqual(result.executionFillContract, {
    contractId: "ALPHA_GAUNTLET_DECLARED_FILL_CONSTRAINTS_V1",
    minimumOrderNotional: 0.01,
    minimumOrderPolicy: "CHECK_ACTUAL_FILLED_NOTIONAL_PER_ORDER",
    maxFillRatio: 0.5,
    capacityEvidence: "DECLARED_DETERMINISTIC_CAP_NOT_OBSERVED_LIQUIDITY",
    unfilledRemainderPolicy: "CANCEL_NO_QUEUE_NO_RETRY",
    spreadSlippageAccounting: "EXECUTION_COSTS_ONLY"
  });
  assert.ok(result.windows.every((window) => Number.isInteger(window.test.summary.partialFillCount)));
  assert.ok(result.hashes.executionFillContractSha256);
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));
});

test("invalid minimum notional and fill caps fail closed", () => {
  const belowZeroMinimum = baseRequest();
  belowZeroMinimum.execution.riskPolicy.minOrderNotional = -1;
  assert.ok(runWalkForwardRequest(belowZeroMinimum).failures.some((message) => message.includes("minOrderNotional")));

  const nullRiskPolicy = baseRequest();
  nullRiskPolicy.execution.riskPolicy = null;
  assert.ok(runWalkForwardRequest(nullRiskPolicy).failures.some((message) => message.includes("riskPolicy must be an object")));

  for (const maxFillRatio of [0, -0.1, 1.01, Infinity]) {
    const invalidFillModel = baseRequest();
    invalidFillModel.execution.fillModel = { maxFillRatio };
    assert.ok(runWalkForwardRequest(invalidFillModel).failures.some((message) => message.includes("maxFillRatio")));
  }

  const doubleChargeAttempt = baseRequest();
  doubleChargeAttempt.execution.fillModel = { maxFillRatio: 0.5, slippageBps: 10 };
  assert.ok(runWalkForwardRequest(doubleChargeAttempt).failures.some((message) => message.includes("unsupported by the close-only backtest contract")));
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

test("missing request objects fail closed without throwing", () => {
  for (const request of [null, undefined]) {
    const result = runWalkForwardRequest(request);
    assert.equal(result.status, "FAIL");
    assert.equal(result.promotionEligible, false);
    assert.ok(Array.isArray(result.failures) && result.failures.length > 0);
  }
});

test("fixed SMA 5/20 runs as one declared candidate without grid search or a duplicate fixed benchmark", () => {
  const request = baseRequest(300);
  request.candidateMode = "FIXED_SMA_5_20";
  request.parameterGrid = [{ shortWindow: 5, longWindow: 20 }];
  const result = runWalkForwardRequest(request);

  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.candidateMode, "FIXED_SMA_5_20");
  assert.ok(result.windows.every((window) => window.selectedParameter.shortWindow === 5 && window.selectedParameter.longWindow === 20));
  assert.ok(result.windows.every((window) => window.selectionReason === "fixed SMA 5/20 candidate; no parameter search or selection"));
  assert.equal(result.aggregate.lookAccounting.candidateCount, 1);
  assert.equal(result.aggregate.lookAccounting.fixedParameterBenchmarkEvaluations, 0);
  assert.equal(result.aggregate.lookAccounting.declaredLookCount, result.aggregate.lookAccounting.observedLookCount);
  assert.equal(result.benchmarks.fixedParameter5x20.compoundedReturn, result.aggregate.compoundedOosReturn);
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");

  const ledgerTrial = buildWalkForwardLedgerTrial(request, { result, verification: { status: "PASS", errors: [] } });
  assert.equal(ledgerTrial.parameters.familywiseLookCount, 1);
  assert.equal(ledgerTrial.parameters.candidateMode, "FIXED_SMA_5_20");
  assert.equal(ledgerTrial.parameters.resultStatus, "PASS");

  const forged = structuredClone(result);
  forged.candidateMode = "GRID_SEARCH";
  const forgedVerification = verifyWalkForwardResult(request, forged);
  assert.equal(forgedVerification.status, "FAIL");
  assert.ok(forgedVerification.errors.some((message) => message.includes("candidateMode")));
});

test("legacy grid-search summaries without candidateMode remain independently verifiable", () => {
  const request = baseRequest(300);
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  delete result.candidateMode;
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");
});

test("single-candidate mode cannot be used for arbitrary parameters or to weaken grid search", () => {
  const arbitraryFixed = baseRequest();
  arbitraryFixed.candidateMode = "FIXED_SMA_5_20";
  arbitraryFixed.parameterGrid = [{ shortWindow: 6, longWindow: 24 }];
  assert.ok(runWalkForwardRequest(arbitraryFixed).failures.some((message) => message.includes("requires exactly one")));

  const weakenedGrid = baseRequest();
  weakenedGrid.parameterGrid = [{ shortWindow: 5, longWindow: 20 }];
  assert.ok(runWalkForwardRequest(weakenedGrid).failures.some((message) => message.includes("between 4 and 12")));

  const unknownMode = baseRequest();
  unknownMode.candidateMode = "UNRESTRICTED_SINGLE_CANDIDATE";
  assert.ok(runWalkForwardRequest(unknownMode).failures.some((message) => message.includes("unsupported candidateMode")));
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
