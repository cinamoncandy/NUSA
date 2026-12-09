const test = require("node:test");
const assert = require("node:assert/strict");
const { runParameterRobustnessRequest } = require("../scripts/lib/parameter-robustness-runner.js");
const { verifyParameterRobustnessResult } = require("../scripts/lib/parameter-robustness-verifier.js");

function candle(openTime, close) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: close, high: close + 5, low: close - 5, close, volume: 1 };
}
function trendingCandles(count) {
  return Array.from({ length: count }, (_, i) => candle(i * 60_000, Math.round(100_000 + Math.sin(i / 6) * 800 + Math.sin(i / 40) * 4000)));
}

function baseRequest() {
  return {
    schemaVersion: 1,
    id: "ROBUST-TEST-001",
    market: "KRW-BTC",
    candles: trendingCandles(300),
    referenceParameters: [{ source: "PRODUCTION_DEFAULT", shortWindow: 5, longWindow: 20 }],
    neighborhood: { shortOffsets: [-2, -1, 0, 1, 2], longOffsets: [-5, -2, 0, 2, 5] },
    minimumTrades: 0,
    execution: { initialCash: 10_000_000, executionCosts: { spreadBps: 0 }, latencyCandles: 0, riskPolicy: {} },
    evaluation: { mode: "FULL_SAMPLE" },
    costConditions: [
      { name: "BASE", feeRate: 0.0005, slippageBps: 10 },
      { name: "MODERATE", feeRate: 0.001, slippageBps: 10 },
      { name: "SEVERE", feeRate: 0.002, slippageBps: 30 }
    ]
  };
}

test("a well-formed request runs without schema failures", () => {
  const result = runParameterRobustnessRequest(baseRequest());
  assert.deepEqual(result.failures, []);
  assert.equal(result.researchConclusion, "EXPLORATION_ONLY");
  assert.equal(result.promotionEligible, false);
  assert.equal(result.oosWindowPlan, null);
  assert.equal(result.hashes.oosWindowPlanSha256, null);
  assert.equal(result.executionCostBasis.conditions.find((condition) => condition.name === "BASE").totalBpsPerSide, 15);
});

test("declared fill constraints reach PaperBroker across every cost condition", () => {
  const request = baseRequest();
  request.execution.riskPolicy.minOrderNotional = 1;
  request.execution.fillModel = { maxFillRatio: 0.5 };
  const result = runParameterRobustnessRequest(request);

  assert.deepEqual(result.failures, []);
  assert.equal(result.executionFillContract.minimumOrderNotional, 1);
  assert.equal(result.executionFillContract.maxFillRatio, 0.5);
  assert.equal(result.executionFillContract.unfilledRemainderPolicy, "CANCEL_NO_QUEUE_NO_RETRY");
  const baseResults = result.candidates.filter((candidate) => candidate.status === "EVALUATED").map((candidate) => candidate.costResults.BASE.fullSample);
  assert.ok(baseResults.some((summary) => summary.partialFillCount > 0));
  assert.ok(baseResults.every((summary) => summary.totalTradingCost >= summary.fees));
  assert.ok(result.hashes.executionFillContractSha256);
  assert.equal(verifyParameterRobustnessResult(request, result).status, "PASS");
});

test("invalid minimum notional and unsupported fill-cost fields fail closed", () => {
  const invalidMinimum = baseRequest();
  invalidMinimum.execution.riskPolicy.minOrderNotional = -1;
  assert.ok(runParameterRobustnessRequest(invalidMinimum).failures.some((message) => message.includes("minOrderNotional")));

  const nullRiskPolicy = baseRequest();
  nullRiskPolicy.execution.riskPolicy = null;
  assert.ok(runParameterRobustnessRequest(nullRiskPolicy).failures.some((message) => message.includes("riskPolicy must be an object")));

  const doubleCharge = baseRequest();
  doubleCharge.execution.fillModel = { maxFillRatio: 0.5, spreadBps: 10 };
  assert.ok(runParameterRobustnessRequest(doubleCharge).failures.some((message) => message.includes("unsupported")));
});

test("each cost condition must reach the 15 bps per side floor", () => {
  const request = baseRequest();
  request.costConditions[0].slippageBps = 9.99;
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((message) => message.includes("BASE must charge at least 15 bps per side")));
});

test("missing schemaVersion is rejected", () => {
  const request = baseRequest(); delete request.schemaVersion;
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("schemaVersion")));
});

test("an empty referenceParameters array is rejected", () => {
  const request = baseRequest(); request.referenceParameters = [];
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
});

test("a reference with longWindow <= shortWindow is rejected", () => {
  const request = baseRequest(); request.referenceParameters[0] = { source: "PRODUCTION_DEFAULT", shortWindow: 20, longWindow: 5 };
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
});

test("an unknown reference source is rejected", () => {
  const request = baseRequest(); request.referenceParameters[0].source = "GUESS";
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("invalid source")));
});

test("neighborhood offsets must be non-empty integer arrays", () => {
  const request = baseRequest(); request.neighborhood.shortOffsets = [];
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
});

test("an unsupported evaluation.mode is rejected", () => {
  const request = baseRequest(); request.evaluation.mode = "SHARPE_ONLY";
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
});

test("WALK_FORWARD_OOS_WINDOWS mode requires oosWindows to be present and valid", () => {
  const request = baseRequest(); request.evaluation = { mode: "WALK_FORWARD_OOS_WINDOWS" };
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("oosWindows")));
});

test("costConditions must contain exactly BASE, MODERATE, and SEVERE", () => {
  const request = baseRequest(); request.costConditions = request.costConditions.slice(0, 2);
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("exactly 3 entries")));
});

test("MODERATE cannot be less stressful than BASE", () => {
  const request = baseRequest();
  request.costConditions = [
    { name: "BASE", feeRate: 0.002, slippageBps: 30 },
    { name: "MODERATE", feeRate: 0.0005, slippageBps: 10 },
    { name: "SEVERE", feeRate: 0.003, slippageBps: 40 }
  ];
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((m) => m.includes("MODERATE must not be less stressful")));
});

test("a non-zero execution.latencyCandles is rejected", () => {
  const request = baseRequest(); request.execution.latencyCandles = 1;
  const result = runParameterRobustnessRequest(request);
  assert.equal(result.status, "FAIL");
});

test("OOS requires purge and embargo separation, a complete window, and an OOS-only untouched tail", () => {
  const base = baseRequest();
  base.neighborhood = { shortOffsets: [0], longOffsets: [0] };
  base.evaluation = { mode: "WALK_FORWARD_OOS_WINDOWS", oosWindows: {
    trainingCandles: 100,
    testCandles: 30,
    stepCandles: 38,
    labelHorizonCandles: 5,
    requireLabelHorizon: true,
    embargoCandles: 3,
    untouchedOosTailCandles: 40,
    requireUntouchedOosTail: true
  } };
  const result = runParameterRobustnessRequest(base);
  assert.equal(result.status, "PASS");
  assert.equal(result.researchConclusion, "EXPLORATION_ONLY");
  assert.equal(result.promotionEligible, false);
  assert.equal(result.oosWindowPlan.windows.length, 4);
  assert.equal(result.oosWindowPlan.windows.at(-1).testEndIndex < result.oosWindowPlan.evaluationCandleCount, true);

  const missingHorizon = structuredClone(base);
  delete missingHorizon.evaluation.oosWindows.labelHorizonCandles;
  assert.ok(runParameterRobustnessRequest(missingHorizon).failures.some((message) => message.includes("positive when requireLabelHorizon")));

  const shortStep = structuredClone(base);
  shortStep.evaluation.oosWindows.stepCandles = 37;
  assert.ok(runParameterRobustnessRequest(shortStep).failures.some((message) => message.includes("testCandles + labelHorizonCandles + embargoCandles")));

  const fullSampleTail = structuredClone(base);
  fullSampleTail.evaluation.mode = "FULL_SAMPLE";
  assert.ok(runParameterRobustnessRequest(fullSampleTail).failures.some((message) => message.includes("only in WALK_FORWARD_OOS_WINDOWS")));
  const bothTail = structuredClone(base);
  bothTail.evaluation.mode = "BOTH";
  assert.ok(runParameterRobustnessRequest(bothTail).failures.some((message) => message.includes("only in WALK_FORWARD_OOS_WINDOWS")));

  const noCompleteWindow = structuredClone(base);
  noCompleteWindow.evaluation.oosWindows.untouchedOosTailCandles = 250;
  assert.ok(runParameterRobustnessRequest(noCompleteWindow).failures.some((message) => message.includes("fit at least one complete test window")));
});
