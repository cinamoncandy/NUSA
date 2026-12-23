"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { runParameterRobustnessRequest } = require("../scripts/lib/parameter-robustness-runner.js");
const { verifyParameterRobustnessResult } = require("../scripts/lib/parameter-robustness-verifier.js");

function candle(openTime, close) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: close, high: close + 5, low: close - 5, close, volume: 1 };
}
function candles(count = 300) {
  return Array.from({ length: count }, (_, i) => candle(i * 60_000, Math.round(100_000 + Math.sin(i / 5) * 3000 + Math.sin(i / 31) * 5000)));
}
function request() {
  return {
    schemaVersion: 1,
    id: "RSI-ROBUST-001",
    market: "KRW-BTC",
    candles: candles(),
    strategyFamily: "rsi-mean-reversion",
    candidateGrid: [
      { key: "rsi-7-25-75", parameters: { period: 7, oversold: 25, overbought: 75 }, neighbors: ["rsi-7-30-70", "rsi-14-25-75"] },
      { key: "rsi-7-30-70", parameters: { period: 7, oversold: 30, overbought: 70 }, neighbors: ["rsi-7-25-75", "rsi-14-30-70"] },
      { key: "rsi-14-25-75", parameters: { period: 14, oversold: 25, overbought: 75 }, neighbors: ["rsi-7-25-75", "rsi-14-30-70"] },
      { key: "rsi-14-30-70", parameters: { period: 14, oversold: 30, overbought: 70 }, neighbors: ["rsi-7-30-70", "rsi-14-25-75"] },
    ],
    referenceParameters: [
      { source: "PRODUCTION_DEFAULT", candidateKey: "rsi-14-30-70", parameters: { period: 14, oversold: 30, overbought: 70 } },
      { source: "MANUAL_RESEARCH_REFERENCE", candidateKey: "rsi-7-25-75", parameters: { period: 7, oversold: 25, overbought: 75 } },
    ],
    minimumTrades: 0,
    execution: { initialCash: 10_000_000, orderQuantity: 0.001, executionCosts: { spreadBps: 5 }, latencyCandles: 0, riskPolicy: {} },
    evaluation: { mode: "BOTH", oosWindows: { trainingCandles: 120, testCandles: 20, stepCandles: 20 } },
    costConditions: [
      { name: "BASE", feeRate: 0.0005, slippageBps: 10 },
      { name: "MODERATE", feeRate: 0.00075, slippageBps: 10 },
      { name: "SEVERE", feeRate: 0.001, slippageBps: 30 },
    ],
  };
}

test("generic robustness evaluates the exact precommitted RSI grid and verifies independently", () => {
  const input = request();
  let searchStarted = false;
  let backtestCalls = 0;
  const enginePath = path.resolve(__dirname, "../dist/apps/desktop/src/strategy/backtestEngine.js");
  const engine = require(enginePath);
  const originalRunBacktest = engine.runBacktest;
  engine.runBacktest = (...args) => {
    assert.equal(searchStarted, true, "the reservation callback must run before the first candidate backtest");
    backtestCalls += 1;
    return originalRunBacktest(...args);
  };
  let result;
  try {
    result = runParameterRobustnessRequest(input, { onSearchStart: () => { searchStarted = true; } });
  } finally {
    engine.runBacktest = originalRunBacktest;
  }
  assert.equal(result.status, "PASS", result.failures.join(","));
  assert.equal(backtestCalls > 0, true);
  assert.equal(result.strategyFamily, "rsi-mean-reversion");
  assert.equal(result.candidates.length, 4);
  assert.ok(result.executionCostBasis.conditions.every((condition) => condition.totalBpsPerSide >= 15));
  assert.deepEqual(result.candidates.map((candidate) => candidate.candidateKey), ["rsi-14-25-75", "rsi-14-30-70", "rsi-7-25-75", "rsi-7-30-70"]);
  assert.equal(verifyParameterRobustnessResult(input, result).status, "PASS");
});

test("generic robustness fails closed on asymmetric or post-hoc adjacency", () => {
  const input = request();
  input.candidateGrid[0].neighbors = ["rsi-7-30-70"];
  let searchStarted = false;
  const result = runParameterRobustnessRequest(input, { onSearchStart: () => { searchStarted = true; } });
  assert.equal(result.status, "FAIL");
  assert.equal(searchStarted, false, "invalid candidate graphs must not reserve search looks");
  assert.ok(result.failures.some((failure) => failure.includes("adjacency must be symmetric")));
});

function donchianRequest() {
  const input = request();
  input.id = "DONCHIAN-ROBUST-001";
  input.strategyFamily = "donchian-breakout";
  input.candidateGrid = [10, 20, 30, 40, 55].map((channelPeriod, index, periods) => ({
    key: `donchian-${channelPeriod}`,
    parameters: { channelPeriod },
    neighbors: [index > 0 ? `donchian-${periods[index - 1]}` : null, index + 1 < periods.length ? `donchian-${periods[index + 1]}` : null].filter(Boolean),
  }));
  input.referenceParameters = [
    { source: "PRODUCTION_DEFAULT", candidateKey: "donchian-20", parameters: { channelPeriod: 20 } },
    { source: "MANUAL_RESEARCH_REFERENCE", candidateKey: "donchian-55", parameters: { channelPeriod: 55 } },
  ];
  return input;
}

function volatilityCompressionRequest() {
  const input = request();
  input.id = "VCB-V1-ROBUST-001";
  input.strategyFamily = "volatility-compression-breakout";
  const grid = [10, 20, 30].flatMap((breakoutLookback, i) => [0.5, 0.7, 0.9].map((compressionRatio, j) => ({
    key: `vcb-${breakoutLookback}-${compressionRatio.toFixed(2)}`,
    parameters: { breakoutLookback, compressionRatio },
    neighbors: [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]
      .filter(([li, ri]) => li >= 0 && li < 3 && ri >= 0 && ri < 3)
      .map(([li, ri]) => `vcb-${[10, 20, 30][li]}-${[0.5, 0.7, 0.9][ri].toFixed(2)}`)
      .sort(),
  })));
  input.candidateGrid = grid;
  input.referenceParameters = [
    { source: "PRODUCTION_DEFAULT", candidateKey: "vcb-20-0.70", parameters: { breakoutLookback: 20, compressionRatio: 0.7 } },
    { source: "MANUAL_RESEARCH_REFERENCE", candidateKey: "vcb-10-0.50", parameters: { breakoutLookback: 10, compressionRatio: 0.5 } },
  ];
  return input;
}

test("generic robustness evaluates the exact precommitted Donchian grid and verifies independently", () => {
  const input = donchianRequest();
  const result = runParameterRobustnessRequest(input);
  assert.equal(result.status, "PASS", result.failures.join(","));
  assert.equal(result.strategyFamily, "donchian-breakout");
  assert.equal(result.candidates.length, 5);
  assert.deepEqual(result.candidates.map((candidate) => candidate.candidateKey), ["donchian-10", "donchian-20", "donchian-30", "donchian-40", "donchian-55"]);
  assert.equal(verifyParameterRobustnessResult(input, result).status, "PASS");
});

test("generic robustness accepts only the exact frozen V1 grid and retains all cost gates", () => {
  const input = volatilityCompressionRequest();
  const result = runParameterRobustnessRequest(input);
  assert.equal(result.status, "PASS", result.failures.join(","));
  assert.equal(result.candidates.length, 9);
  assert.deepEqual(result.candidates.map((candidate) => candidate.candidateKey), input.candidateGrid.map((candidate) => candidate.key));
  assert.ok(result.executionCostBasis.conditions.every((condition) => condition.totalBpsPerSide >= 15));
  assert.equal(verifyParameterRobustnessResult(input, result).status, "PASS");

  const altered = structuredClone(input);
  altered.candidateGrid.pop();
  let searchStarted = false;
  const rejectedGrid = runParameterRobustnessRequest(altered, { onSearchStart: () => { searchStarted = true; } });
  assert.equal(rejectedGrid.status, "FAIL");
  assert.equal(searchStarted, false);
  assert.equal(verifyParameterRobustnessResult(altered, rejectedGrid).status, "PASS");

  const excessiveCost = structuredClone(input);
  excessiveCost.costConditions = excessiveCost.costConditions.map((condition) => ({ ...condition, feeRate: 0, slippageBps: 0 }));
  searchStarted = false;
  const rejectedCost = runParameterRobustnessRequest(excessiveCost, { onSearchStart: () => { searchStarted = true; } });
  assert.equal(rejectedCost.status, "FAIL");
  assert.equal(searchStarted, false, "cost-invalid requests fail before reserving search looks");
  assert.ok(rejectedCost.failures.some((failure) => failure.includes("must charge at least 15 bps per side")));
});

test("generic-family OOS uses the same purged plan and excludes the reserved tail", () => {
  const input = request();
  input.id = "RSI-ROBUST-PURGED-TAIL";
  input.candles = candles(90);
  input.candidateGrid = [{ key: "rsi-fixed", parameters: { period: 7, oversold: 30, overbought: 70 }, neighbors: [] }];
  input.referenceParameters = [{ source: "PRODUCTION_DEFAULT", candidateKey: "rsi-fixed", parameters: { period: 7, oversold: 30, overbought: 70 } }];
  input.evaluation = { mode: "WALK_FORWARD_OOS_WINDOWS", oosWindows: {
    trainingCandles: 30,
    testCandles: 10,
    stepCandles: 15,
    labelHorizonCandles: 2,
    requireLabelHorizon: true,
    embargoCandles: 1,
    untouchedOosTailCandles: 10,
    requireUntouchedOosTail: true
  } };

  const result = runParameterRobustnessRequest(input);
  assert.equal(result.status, "PASS", result.failures.join(","));
  assert.equal(result.researchConclusion, "EXPLORATION_ONLY");
  assert.equal(result.promotionEligible, false);
  assert.equal(result.oosWindowPlan.evaluationCandleCount, 80);
  assert.equal(result.oosWindowPlan.windows.length, 3);
  assert.equal(result.candidates[0].costResults.BASE.oos.windowCount, 3);
  assert.equal(verifyParameterRobustnessResult(input, result).status, "PASS");

  const altered = structuredClone(input);
  for (const index of [60, 61, 62, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89]) {
    altered.candles[index] = candle(index * 60_000, 700_000 + index);
  }
  const changed = runParameterRobustnessRequest(altered);
  assert.notEqual(changed.dataset.datasetContentSha256, result.dataset.datasetContentSha256);
  assert.deepEqual(changed.candidates, result.candidates);
});

test("generic OOS rejects candidate lookback beyond training before reserving looks", () => {
  const input = request();
  input.id = "DONCHIAN-LOOKBACK-EXCEEDS-TRAINING";
  input.candles = candles(10);
  input.strategyFamily = "donchian-breakout";
  input.candidateGrid = [{ key: "donchian-10", parameters: { channelPeriod: 10 }, neighbors: [] }];
  input.referenceParameters = [{ source: "MANUAL_RESEARCH_REFERENCE", candidateKey: "donchian-10", parameters: { channelPeriod: 10 } }];
  input.minimumTrades = 0;
  input.evaluation = { mode: "WALK_FORWARD_OOS_WINDOWS", oosWindows: { trainingCandles: 6, testCandles: 4, stepCandles: 4 } };

  let searchStarted = false;
  const result = runParameterRobustnessRequest(input, { onSearchStart: () => { searchStarted = true; } });
  const expectedFailure = "candidateGrid donchian-10 requires 11 training observations for its lookback; evaluation.oosWindows.trainingCandles is 6";

  assert.equal(result.status, "FAIL");
  assert.equal(searchStarted, false, "an invalid lookback must be rejected before reserving a search look");
  assert.ok(result.failures.includes(expectedFailure));
  assert.equal(verifyParameterRobustnessResult(input, result).status, "PASS", "the independent verifier should accept the fail-closed result");

  const forgedPass = { ...result, status: "PASS", failures: [] };
  const verification = verifyParameterRobustnessResult(input, forgedPass);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((error) => error.includes(expectedFailure)));
});

test("generic OOS accepts the exact minimum training history for each supported family", () => {
  const cases = [
    ["sma-crossover", { shortWindow: 2, longWindow: 6 }],
    ["rsi-mean-reversion", { period: 5, oversold: 30, overbought: 70 }],
    ["donchian-breakout", { channelPeriod: 5 }],
  ];
  for (const [index, [strategyFamily, parameters]] of cases.entries()) {
    const input = request();
    const candidateKey = `minimum-history-${index}`;
    input.id = `MINIMUM-HISTORY-${strategyFamily}`;
    input.candles = candles(10);
    input.strategyFamily = strategyFamily;
    input.candidateGrid = [{ key: candidateKey, parameters, neighbors: [] }];
    input.referenceParameters = [{ source: "MANUAL_RESEARCH_REFERENCE", candidateKey, parameters }];
    input.evaluation = { mode: "WALK_FORWARD_OOS_WINDOWS", oosWindows: { trainingCandles: 6, testCandles: 4, stepCandles: 4 } };

    const result = runParameterRobustnessRequest(input);
    assert.equal(result.status, "PASS", `${strategyFamily}: ${result.failures.join(",")}`);
    assert.equal(result.candidates[0].status, "EVALUATED");
    assert.equal(verifyParameterRobustnessResult(input, result).status, "PASS");
  }
});

test("generic OOS rejects one-observation-short histories for every supported family", () => {
  const cases = [
    ["sma-crossover", { shortWindow: 2, longWindow: 7 }],
    ["rsi-mean-reversion", { period: 6, oversold: 30, overbought: 70 }],
    ["donchian-breakout", { channelPeriod: 6 }],
  ];
  for (const [index, [strategyFamily, parameters]] of cases.entries()) {
    const input = request();
    const candidateKey = `overlong-history-${index}`;
    input.id = `OVERLONG-HISTORY-${strategyFamily}`;
    input.candles = candles(10);
    input.strategyFamily = strategyFamily;
    input.candidateGrid = [{ key: candidateKey, parameters, neighbors: [] }];
    input.referenceParameters = [{ source: "MANUAL_RESEARCH_REFERENCE", candidateKey, parameters }];
    input.evaluation = { mode: "WALK_FORWARD_OOS_WINDOWS", oosWindows: { trainingCandles: 6, testCandles: 4, stepCandles: 4 } };

    let searchStarted = false;
    const result = runParameterRobustnessRequest(input, { onSearchStart: () => { searchStarted = true; } });
    assert.equal(result.status, "FAIL", strategyFamily);
    assert.equal(searchStarted, false, `${strategyFamily} must fail before reserving a look`);
    assert.ok(result.failures.some((failure) => failure.includes(`candidateGrid ${candidateKey} requires 7 training observations`)));
    assert.equal(verifyParameterRobustnessResult(input, result).status, "PASS", `${strategyFamily} fail-closed result should verify`);
  }
});

test("generic OOS rejects unrepresentable lookback sizes", () => {
  const input = request();
  input.id = "UNSAFE-LOOKBACK-SIZE";
  input.candles = candles(10);
  input.strategyFamily = "rsi-mean-reversion";
  input.candidateGrid = [{ key: "rsi-unbounded", parameters: { period: 1e20, oversold: 30, overbought: 70 }, neighbors: [] }];
  input.referenceParameters = [{ source: "MANUAL_RESEARCH_REFERENCE", candidateKey: "rsi-unbounded", parameters: input.candidateGrid[0].parameters }];
  input.evaluation = { mode: "WALK_FORWARD_OOS_WINDOWS", oosWindows: { trainingCandles: 6, testCandles: 4, stepCandles: 4 } };

  const result = runParameterRobustnessRequest(input);
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.includes("candidateGrid rsi-unbounded lookback requirement must be a positive safe integer"));
  assert.equal(verifyParameterRobustnessResult(input, result).status, "PASS");
});
