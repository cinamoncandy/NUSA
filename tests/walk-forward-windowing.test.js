const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildWindowPlan, validateRequest } = require("../scripts/lib/walk-forward-runner.js");
const { rebuildBoundaries, verifyWalkForwardResult } = require("../scripts/lib/walk-forward-verifier.js");

function candle(openTime) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: 100, high: 110, low: 90, close: 105, volume: 1 };
}

function candles(count) {
  return Array.from({ length: count }, (_, i) => candle(i * 60_000));
}

test("rolling window boundaries match the documented example (train 100, validation 20, test 40, step 40)", () => {
  const plan = buildWindowPlan(candles(500), { trainingCandles: 100, validationCandles: 20, testCandles: 40, stepCandles: 40 });
  assert.equal(plan[0].trainingStartIndex, 0);
  assert.equal(plan[0].trainingEndIndex, 99);
  assert.equal(plan[0].validationStartIndex, 100);
  assert.equal(plan[0].validationEndIndex, 119);
  assert.equal(plan[0].testStartIndex, 120);
  assert.equal(plan[0].testEndIndex, 159);

  assert.equal(plan[1].trainingStartIndex, 40);
  assert.equal(plan[1].trainingEndIndex, 139);
  assert.equal(plan[1].validationStartIndex, 140);
  assert.equal(plan[1].testStartIndex, 160);
  assert.equal(plan[1].testEndIndex, 199);
});

test("without a validation window, test starts immediately after training ends", () => {
  const plan = buildWindowPlan(candles(300), { trainingCandles: 100, validationCandles: 0, testCandles: 40, stepCandles: 40 });
  assert.equal(plan[0].validationStartIndex, null);
  assert.equal(plan[0].validationEndIndex, null);
  assert.equal(plan[0].testStartIndex, 100);
  assert.equal(plan[0].testEndIndex, 139);
});

test("an explicit boundary gap excludes candles before validation and test", () => {
  const data = candles(200);
  const windows = { trainingCandles: 20, validationCandles: 10, testCandles: 10, stepCandles: 10, boundaryGapCandles: 3 };
  const plan = buildWindowPlan(data, windows);
  assert.equal(plan[0].trainingEndIndex, 19);
  assert.equal(plan[0].validationStartIndex, 23);
  assert.equal(plan[0].validationEndIndex, 32);
  assert.equal(plan[0].testStartIndex, 36);
  assert.equal(plan[0].testEndIndex, 45);
  assert.deepEqual(rebuildBoundaries(data, windows)[0], {
    trainingStartIndex: 0, trainingEndIndex: 19, validationStartIndex: 23,
    validationEndIndex: 32, testStartIndex: 36, testEndIndex: 45,
  });
  const withoutValidation = buildWindowPlan(data, { ...windows, validationCandles: 0 });
  assert.equal(withoutValidation[0].testStartIndex, 23);
});

test("a declared label horizon is purged before validation and test, with embargo kept separate", () => {
  const windows = { trainingCandles: 20, validationCandles: 10, testCandles: 10, stepCandles: 13, labelHorizonCandles: 2, embargoCandles: 1, requireLabelHorizon: true };
  const plan = buildWindowPlan(candles(100), windows);
  assert.equal(plan[0].trainingEndIndex, 19);
  assert.equal(plan[0].validationStartIndex, 23);
  assert.equal(plan[0].validationEndIndex, 32);
  assert.equal(plan[0].testStartIndex, 36);
  assert.equal(plan[0].purgeCandles, 2);
  assert.equal(plan[0].embargoCandles, 1);
  assert.ok(plan[0].trainingEndIndex + windows.labelHorizonCandles < plan[0].validationStartIndex);
  assert.ok(plan[0].validationEndIndex + windows.labelHorizonCandles < plan[0].testStartIndex);
  for (let index = 1; index < plan.length; index += 1) {
    assert.ok(plan[index - 1].testEndIndex + windows.labelHorizonCandles + windows.embargoCandles < plan[index].testStartIndex);
  }
});

test("a request requiring purging cannot omit the label horizon or overlap test label intervals", () => {
  const modules = { researchDataset: { validateResearchCandles() {} } };
  const base = {
    schemaVersion: 1, id: "synthetic", market: "KRW-BTC", candles: candles(100),
    windows: { trainingCandles: 30, validationCandles: 10, testCandles: 10, stepCandles: 10, requireLabelHorizon: true },
    parameterGrid: [{ shortWindow: 1, longWindow: 2 }, { shortWindow: 2, longWindow: 3 }, { shortWindow: 3, longWindow: 4 }, { shortWindow: 4, longWindow: 5 }],
    selectionMetric: "RETURN_OVER_DRAWDOWN", minimumTrades: 0, execution: { initialCash: 100, feeRate: 0 },
  };
  assert.ok(validateRequest(base, modules).some((error) => error.includes("labelHorizonCandles must be a positive integer")));
  const overlap = { ...base, windows: { ...base.windows, labelHorizonCandles: 2, embargoCandles: 1, stepCandles: 12 } };
  assert.ok(validateRequest(overlap, modules).some((error) => error.includes("testCandles + labelHorizonCandles + embargoCandles")));
});

test("the legacy boundaryGapCandles alias enforces the full gap between adjacent test windows", () => {
  const modules = { researchDataset: { validateResearchCandles() {} } };
  const base = {
    schemaVersion: 1, id: "synthetic", market: "KRW-BTC", candles: candles(100),
    windows: { trainingCandles: 20, validationCandles: 0, testCandles: 10, stepCandles: 12, boundaryGapCandles: 3 },
    parameterGrid: [{ shortWindow: 1, longWindow: 2 }, { shortWindow: 2, longWindow: 3 }, { shortWindow: 3, longWindow: 4 }, { shortWindow: 4, longWindow: 5 }],
    selectionMetric: "RETURN_OVER_DRAWDOWN", minimumTrades: 0,
    execution: { initialCash: 100, feeRate: 0.0015 },
  };
  assert.ok(validateRequest(base, modules).some((error) => error.includes("testCandles + labelHorizonCandles + embargoCandles")));

  const windows = { ...base.windows, stepCandles: 13 };
  const plan = buildWindowPlan(base.candles, windows);
  assert.ok(plan.length > 1);
  for (let index = 1; index < plan.length; index += 1) {
    assert.ok(plan[index - 1].testEndIndex + windows.boundaryGapCandles < plan[index].testStartIndex);
  }

  // Imported results are independently checked, including legacy-alias-only requests.
  // This synthetic result intentionally carries the runner's adjacent test windows
  // from a too-small step to prove the verifier applies the alias separation rule.
  const overlappingWindows = { ...base.windows, stepCandles: 10 };
  const forgedBoundaries = rebuildBoundaries(base.candles, overlappingWindows);
  const forged = {
    status: "FAIL", researchConclusion: "EXPLORATION_ONLY", promotionEligible: false,
    windowPlan: {
      totalWindows: forgedBoundaries.length, labelHorizonCandles: null,
      requireLabelHorizon: false, purgeCandles: 0, embargoCandles: 3,
      effectiveGapCandles: 3, boundaryGapCandles: 3,
    },
    windows: forgedBoundaries.map((boundary) => ({
      status: "FAIL", boundaries: { ...boundary, purgeCandles: 0, embargoCandles: 3 },
    })),
    aggregate: { compoundedOosReturn: 0, profitableTestWindows: 0, totalFees: 0, totalTrades: 0 },
    benchmarks: { buyAndHold: { compoundedReturn: 0 } },
  };
  const verification = verifyWalkForwardResult({ ...base, windows: overlappingWindows }, forged);
  assert.ok(verification.errors.some((error) => error.includes("prior test label horizon or embargo reaches the next test window")));
});

test("walk-forward training, validation, test and fixed-baseline calls get only preceding warm-up points", () => {
  const repositoryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-walk-forward-warmup-"));
  const cloudDir = path.join(repositoryRoot, "dist/apps/desktop/src/cloud");
  const strategyDir = path.join(repositoryRoot, "dist/apps/desktop/src/strategy");
  fs.mkdirSync(cloudDir, { recursive: true });
  fs.mkdirSync(strategyDir, { recursive: true });
  fs.writeFileSync(path.join(cloudDir, "researchDataset.js"), `
    exports.validateResearchCandles = () => {};
    exports.candlesToBacktestPoints = (values) => values.map((value) => ({ timestamp: value.openTime, close: value.close }));
    exports.calculateCandleSha256 = () => "${"a".repeat(64)}";
  `);
  fs.writeFileSync(path.join(strategyDir, "strategyEngine.js"), `
    exports.SmaCrossoverStrategy = class { constructor(shortWindow, longWindow) { this.shortWindow = shortWindow; this.longWindow = longWindow; } };
  `);
  fs.writeFileSync(path.join(strategyDir, "backtestEngine.js"), `
    exports.runBacktest = (points, factory, config) => {
      const strategy = factory();
      globalThis.__nusaWalkForwardWarmupCalls.push({
        firstScored: points[0].timestamp,
        scored: points.map((point) => point.timestamp),
        longWindow: strategy.longWindow,
        warmup: (config.warmupPoints || []).map((point) => point.timestamp),
      });
      return {
        metrics: { initialEquity: config.initialCash, finalEquity: config.initialCash, totalReturn: 0, maxDrawdown: 0, turnover: 0, feesPaid: 0 },
        performance: { profitFactor: 1, trades: 1 },
        benchmark: { buyAndHoldReturn: 0, outperformance: 0 },
        equityCurve: points.map((point) => ({ timestamp: point.timestamp, equity: config.initialCash })),
      };
    };
  `);

  const data = candles(26);
  const request = {
    schemaVersion: 1, id: "synthetic-warmup", market: "KRW-BTC", candles: data,
    windows: { trainingCandles: 12, validationCandles: 4, testCandles: 4, stepCandles: 7, labelHorizonCandles: 2, embargoCandles: 1, requireLabelHorizon: true },
    parameterGrid: [{ shortWindow: 1, longWindow: 2 }, { shortWindow: 2, longWindow: 4 }, { shortWindow: 3, longWindow: 6 }, { shortWindow: 4, longWindow: 8 }],
    selectionMetric: "RETURN_OVER_DRAWDOWN", minimumTrades: 0,
    execution: { initialCash: 100, feeRate: 0.0015 },
  };

  try {
    globalThis.__nusaWalkForwardWarmupCalls = [];
    const result = require("../scripts/lib/walk-forward-runner.js").runWalkForwardRequest(request, { repositoryRoot });
    assert.equal(result.status, "PASS", JSON.stringify(result.failures));
    const calls = globalThis.__nusaWalkForwardWarmupCalls;
    const allowedPrior = new Map([
      [0, []],
      [15, data.slice(0, 12)],
      [22, [...data.slice(0, 12), ...data.slice(15, 19)]],
    ]);
    assert.ok(calls.some((call) => call.firstScored === data[15].openTime));
    assert.ok(calls.some((call) => call.firstScored === data[22].openTime));
    for (const call of calls) {
      const startIndex = call.firstScored / 60_000;
      const allowed = allowedPrior.get(startIndex);
      assert.ok(allowed, `unexpected scored segment start ${startIndex}`);
      const expected = allowed.slice(-call.longWindow).map((point) => point.openTime);
      assert.deepEqual(call.warmup, expected);
      assert.ok(call.warmup.every((timestamp) => timestamp < call.firstScored));
      assert.equal(call.scored[0], call.firstScored);
    }
    assert.equal(calls.find((call) => call.firstScored === data[0].openTime).warmup.length, 0);
    for (const call of calls) {
      assert.ok(!call.warmup.some((timestamp) => timestamp >= data[12].openTime && timestamp < data[15].openTime));
      assert.ok(!call.warmup.some((timestamp) => timestamp >= data[19].openTime && timestamp < data[22].openTime));
    }
  } finally {
    delete globalThis.__nusaWalkForwardWarmupCalls;
    fs.rmSync(repositoryRoot, { recursive: true, force: true });
  }
});

test("invalid boundary gaps are rejected at request validation", () => {
  const modules = { researchDataset: { validateResearchCandles() {} } };
  for (const gap of [-1, 1.5, null, "3", Number.MAX_SAFE_INTEGER + 1]) {
    const errors = validateRequest({
      schemaVersion: 1, id: "synthetic", market: "KRW-BTC", candles: candles(100),
      windows: { trainingCandles: 30, validationCandles: 10, testCandles: 10, stepCandles: 10, boundaryGapCandles: gap },
      parameterGrid: [{ shortWindow: 1, longWindow: 2 }, { shortWindow: 2, longWindow: 3 }, { shortWindow: 3, longWindow: 4 }, { shortWindow: 4, longWindow: 5 }],
      selectionMetric: "RETURN_OVER_DRAWDOWN", minimumTrades: 0, execution: { initialCash: 100, feeRate: 0 },
    }, modules);
    assert.ok(errors.includes("windows.boundaryGapCandles must be a non-negative safe integer"));
  }
});

test("the verifier detects a forged gap and shifted test boundary", () => {
  const data = candles(35);
  const windows = { trainingCandles: 20, validationCandles: 0, testCandles: 10, stepCandles: 10, boundaryGapCandles: 3 };
  const boundaries = buildWindowPlan(data, windows)[0];
  const request = { candles: data, windows, parameterGrid: [] };
  const result = {
    status: "FAIL", windowPlan: { totalWindows: 1, boundaryGapCandles: 0 },
    windows: [{ status: "FAIL", boundaries: { ...boundaries, testStartIndex: 20 } }],
    aggregate: { compoundedOosReturn: 0, profitableTestWindows: 0, totalFees: 0, totalTrades: 0 },
    benchmarks: { buyAndHold: { compoundedReturn: 0 } },
  };
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((error) => error.includes("boundaryGapCandles")));
  assert.ok(verification.errors.some((error) => error.includes("testStartIndex mismatch")));
  const { boundaryGapCandles, ...legacyWindows } = windows;
  const forgedMetadata = verifyWalkForwardResult({ ...request, windows: legacyWindows }, {
    ...result, windowPlan: { totalWindows: 1, boundaryGapCandles },
  });
  assert.ok(forgedMetadata.errors.some((error) => error.includes("boundaryGapCandles")));
});

test("training, validation, and test never overlap for any window", () => {
  const plan = buildWindowPlan(candles(1000), { trainingCandles: 150, validationCandles: 30, testCandles: 60, stepCandles: 60 });
  for (const window of plan) {
    assert.ok(window.trainingEndIndex < window.validationStartIndex);
    assert.ok(window.validationEndIndex < window.testStartIndex);
  }
});

test("an incomplete final test window is excluded, not padded", () => {
  // 100 training + 40 test = 140; with 145 candles the second window's test would run
  // past the end of the dataset and must be dropped rather than shortened.
  const plan = buildWindowPlan(candles(145), { trainingCandles: 100, validationCandles: 0, testCandles: 40, stepCandles: 40 });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].testEndIndex, 139);
});

test("boundaries record candle open/close times matching the underlying candle array", () => {
  const data = candles(200);
  const plan = buildWindowPlan(data, { trainingCandles: 100, validationCandles: 20, testCandles: 40, stepCandles: 40 });
  assert.equal(plan[0].trainingStartTime, data[0].openTime);
  assert.equal(plan[0].trainingEndTime, data[99].closeTime);
  assert.equal(plan[0].testStartTime, data[120].openTime);
  assert.equal(plan[0].testEndTime, data[159].closeTime);
});

test("step moves every boundary forward by exactly stepCandles", () => {
  const plan = buildWindowPlan(candles(600), { trainingCandles: 100, validationCandles: 20, testCandles: 40, stepCandles: 40 });
  for (let i = 1; i < plan.length; i += 1) {
    assert.equal(plan[i].trainingStartIndex - plan[i - 1].trainingStartIndex, 40);
    assert.equal(plan[i].testStartIndex - plan[i - 1].testStartIndex, 40);
  }
});

test("insufficient candles for even one complete window yields an empty plan", () => {
  const plan = buildWindowPlan(candles(50), { trainingCandles: 100, validationCandles: 20, testCandles: 40, stepCandles: 40 });
  assert.equal(plan.length, 0);
});
