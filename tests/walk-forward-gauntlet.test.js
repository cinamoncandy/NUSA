"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");
const {
  validateGauntletPolicy,
  buildProtectedWindowPlan,
  holmCorrection,
  blockSignRealityCheck,
  pairedReturnMetrics,
  bootstrapMeanInterval,
  classifyRegime,
  resolveSameBarStopTarget,
  appendLedgerRecord,
  verifyLedgerRecords,
  appendLedgerFileSync,
  verifyLedgerFileSync
} = require("../scripts/lib/walk-forward-gauntlet.js");
const { runWalkForwardRequest } = require("../scripts/lib/walk-forward-runner.js");
const { verifyWalkForwardResult } = require("../scripts/lib/walk-forward-verifier.js");

function policy() {
  return {
    stage: "EXPLORATION", alpha: 0.05, declaredLookCount: 4,
    multipleTesting: "HOLM_PLUS_BLOCK_SIGN_MAX",
    purgeCandles: 2, embargoCandles: 2, untouchedOosCandles: 6,
    featureLookbackCandles: 2, forwardLabelCandles: 2, holdingCandles: 2,
    regimeLookbackCandles: 2, regimeThreshold: 0.005,
    bootstrap: { replicates: 399, blockLength: 1, seed: 42 }
  };
}

test("protected rolling plan purges and embargoes boundaries and reserves a final tail", () => {
  const result = buildProtectedWindowPlan(60, { trainingCandles: 12, validationCandles: 6, testCandles: 6, stepCandles: 6 }, policy());
  assert.ok(result.length > 0);
  for (const window of result) {
    assert.equal(window.purgeStartIndex, window.trainingEndIndex + 1);
    assert.equal(window.validationStartIndex - window.purgeEndIndex - 1, 0);
    assert.equal(window.testStartIndex - window.validationEndIndex - 1, 2);
    assert.ok(window.testEndIndex < window.reservedOosStartIndex);
    assert.equal(window.reservedOosStartIndex, 54);
  }
});

test("policy validation fails closed on short purge, short embargo, and wrong per-side costs", () => {
  const valid = policy();
  assert.deepEqual(validateGauntletPolicy(valid, 4, { feeRate: 0.0015, executionCosts: {} }), []);
  assert.ok(validateGauntletPolicy({ ...valid, purgeCandles: 1 }, 4, { feeRate: 0.0015, executionCosts: {} }).some((error) => error.includes("purgeCandles")));
  assert.ok(validateGauntletPolicy({ ...valid, embargoCandles: 1 }, 4, { feeRate: 0.0015, executionCosts: {} }).some((error) => error.includes("embargoCandles")));
  assert.ok(validateGauntletPolicy(valid, 4, { feeRate: 0.0005, executionCosts: {} }).some((error) => error.includes("15 bps")));
});

test("Holm step-down correction accounts for declared but unobserved looks", () => {
  const corrected = holmCorrection([0.01, 0.04, 0.03], 4, 0.05);
  assert.deepEqual(corrected.map((row) => row.adjustedPValue), [0.04, 0.09, 0.09]);
  assert.equal(corrected.every((row) => row.significant), false);
});

test("zero bootstrap seed is deterministic without using xorshift's absorbing zero state", () => {
  const settings = { replicates: 63, blockLength: 1, seed: 0 };
  const series = { look: [-1, 1, -1, 1, -1, 1] };
  const first = blockSignRealityCheck(series, settings);
  assert.deepEqual(blockSignRealityCheck(series, settings), first);
  assert.ok(first.pValue < 1);
});

test("zero-edge null produces no corrected survivors while a planted positive control is detectable", () => {
  const nullMatrix = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`null-${index}`, Array(24).fill(0)]));
  const nullP = blockSignRealityCheck(nullMatrix, { replicates: 999, blockLength: 1, seed: 123 });
  assert.equal(nullP.pValue, 1);
  const nullIndividual = Object.keys(nullMatrix).map((key) => blockSignRealityCheck({ [key]: nullMatrix[key] }, { replicates: 999, blockLength: 1, seed: 123 }).pValue);
  assert.equal(holmCorrection(nullIndividual, 8, 0.05).some((row) => row.significant), false);

  const noiseMatrix = Object.fromEntries(Array.from({ length: 8 }, (_, look) => [`noise-${look}`, Array.from({ length: 24 }, (_, fold) => (fold + look) % 2 === 0 ? -0.01 : 0.01)]));
  const noiseGlobal = blockSignRealityCheck(noiseMatrix, { replicates: 999, blockLength: 1, seed: 123 });
  const noiseIndividual = Object.keys(noiseMatrix).map((key) => blockSignRealityCheck({ [key]: noiseMatrix[key] }, { replicates: 999, blockLength: 1, seed: 123 }).pValue);
  assert.ok(noiseGlobal.pValue > 0.05);
  assert.equal(holmCorrection(noiseIndividual, 8, 0.05).some((row) => row.significant), false);

  const positiveMatrix = Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`edge-${index}`, Array(24).fill(0.04)]));
  const positiveP = blockSignRealityCheck(positiveMatrix, { replicates: 999, blockLength: 1, seed: 123 });
  const positiveIndividual = Object.keys(positiveMatrix).map((key) => blockSignRealityCheck({ [key]: positiveMatrix[key] }, { replicates: 999, blockLength: 1, seed: 123 }).pValue);
  assert.ok(positiveP.pValue <= 0.05);
  assert.equal(holmCorrection(positiveIndividual, 4, 0.05).every((row) => row.significant), true);
});

test("candidate must beat every benchmark, not only the favorable cash baseline", () => {
  const { buildGauntletAssessment } = require("../scripts/lib/walk-forward-runner.js");
  const grid = [{ shortWindow: 2, longWindow: 4 }];
  const makeResult = (value) => ({
    metrics: { totalReturn: value, totalTradingCost: 1, feesPaid: 1, turnover: 0 },
    performance: { trades: 1, netProfit: value, netWinningProfit: Math.max(0, value), netLosingLoss: Math.max(0, -value), winRate: value > 0 ? 1 : 0, exposure: 1 }
  });
  const outcomes = new Map([["2/4", Array.from({ length: 4 }, () => makeResult(0.04))]]);
  const baselines = { cash: [0, 0, 0, 0], buyAndHold: [0.05, 0.05, 0.05, 0.05], equalWeightBasket: [0.05, 0.05, 0.05, 0.05] };
  const assessment = buildGauntletAssessment(grid, outcomes, baselines, Array.from({ length: 4 }, () => ({ label: "UP" })), { ...policy(), declaredLookCount: 1 }, 10_000);
  assert.ok(assessment.candidates[0].metricsVsBaselines.cash.netExcessReturn > 0);
  assert.ok(assessment.candidates[0].metricsVsBaselines.buyAndHold.netExcessReturn < 0);
  assert.equal(assessment.candidates[0].decision, "NOT_ELIGIBLE_P1_CORE_INCOMPLETE");
  assert.equal(assessment.candidates[0].holmAdjustedPValue, 1);
});

test("baseline-relative return metrics match hand-computed values", () => {
  const metrics = pairedReturnMetrics([0.1, -0.1], [0, 0], 100);
  assert.ok(Math.abs(metrics.compoundedNetReturn - (-0.01)) < 1e-12);
  assert.equal(metrics.compoundedBaselineReturn, 0);
  assert.ok(Math.abs(metrics.maxDrawdown - 0.1) < 1e-12);
  assert.equal(metrics.profitFactorByFold, 1);
  assert.equal(metrics.expectancyPerFold, 0);
});

test("fixed-rule regime split and bootstrap interval are deterministic", () => {
  const points = [{ close: 100 }, { close: 101 }, { close: 102 }];
  assert.equal(classifyRegime(points, 2, 0.005).label, "UP");
  const first = bootstrapMeanInterval([0.01, 0.02, 0.03], { replicates: 399, seed: 10 });
  const second = bootstrapMeanInterval([0.01, 0.02, 0.03], { replicates: 399, seed: 10 });
  assert.deepEqual(first, second);
});

test("same-bar stop and target resolves to the adverse stop for both directions", () => {
  const long = resolveSameBarStopTarget({ open: 100, high: 112, low: 88, close: 101 }, "LONG", 90, 110);
  assert.deepEqual(long, { outcome: "STOP", price: 90, adverseTieBreak: true });
  const short = resolveSameBarStopTarget({ open: 100, high: 112, low: 88, close: 101 }, "SHORT", 110, 90);
  assert.deepEqual(short, { outcome: "STOP", price: 110, adverseTieBreak: true });
});

test("hash-chained ledger appends without rewriting and detects payload tampering", () => {
  const first = appendLedgerRecord([], { id: "synthetic-1", status: "NO_SURVIVOR" });
  const second = appendLedgerRecord(first, { id: "synthetic-2", status: "EXPLORATION_SURVIVOR" });
  assert.equal(verifyLedgerRecords(second).status, "PASS");
  assert.equal(second[0], first[0]);
  const tampered = JSON.parse(JSON.stringify(second));
  tampered[0].payload.status = "PASS";
  assert.equal(verifyLedgerRecords(tampered).status, "FAIL");
  assert.throws(() => appendLedgerRecord(tampered, { id: "synthetic-3" }), /invalid ledger/);
});

if (!Number.isSafeInteger(fs.constants.O_NOFOLLOW) || fs.constants.O_NOFOLLOW === 0) {
  test("persistent append-only ledger fails closed when O_NOFOLLOW is unavailable", { skip: true }, () => {});
} else {
  test("persistent ledger appends across runs and fails closed after tampering", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-gauntlet-ledger-"));
    try {
      const ledgerPath = path.join(root, "results.jsonl");
      const first = appendLedgerFileSync(ledgerPath, [
        { runId: "run-1", lookId: "2/4" },
        { runId: "run-1", lookId: "3/5" }
      ], { allowedRoot: root });
      assert.equal(first.count, 2);
      const second = appendLedgerFileSync(ledgerPath, [{ runId: "run-2", lookId: "4/6" }], { allowedRoot: root });
      assert.equal(second.count, 3);
      assert.equal(verifyLedgerFileSync(ledgerPath, { allowedRoot: root }).status, "PASS");
      const originalText = fs.readFileSync(ledgerPath, "utf8");
      fs.writeFileSync(ledgerPath, `${originalText.trimEnd().split("\n").slice(0, 2).join("\n")}\n`);
      assert.equal(verifyLedgerFileSync(ledgerPath, { allowedRoot: root }).status, "FAIL");
      fs.writeFileSync(ledgerPath, originalText);
      const rows = originalText.trimEnd().split("\n").map((line) => JSON.parse(line));
      rows[0].payload.lookId = "tampered";
      fs.writeFileSync(ledgerPath, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
      assert.equal(verifyLedgerFileSync(ledgerPath, { allowedRoot: root }).status, "FAIL");
      assert.throws(() => appendLedgerFileSync(ledgerPath, [{ runId: "run-3" }], { allowedRoot: root }), /invalid ledger/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

function makeModules() {
  return {
    researchDataset: {
      validateResearchCandles(candles) {
        for (const candle of candles) if (!Number.isFinite(candle.close)) throw new Error("invalid synthetic candle");
      },
      calculateCandleSha256(candles) { return canonicalHash(candles); },
      candlesToBacktestPoints(candles) { return candles.map((candle) => ({ timestamp: candle.closeTime, close: candle.close })); }
    },
    strategyEngine: { SmaCrossoverStrategy: class { constructor(shortWindow, longWindow) { this.shortWindow = shortWindow; this.longWindow = longWindow; } } },
    backtestEngine: {
      runBacktest(points, factory, config) {
        const strategy = factory();
        const change = points.at(-1).close / points[0].close - 1;
        const paramEdge = ((strategy.shortWindow % 3) - 1) * 0.002;
        const totalReturn = change * 0.1 + paramEdge;
        const equity = config.initialCash * (1 + totalReturn);
        const benchmark = change - 0.003;
        return {
          metrics: { totalReturn, maxDrawdown: Math.max(0, -totalReturn), feesPaid: 1, turnover: 0.5, initialEquity: config.initialCash, finalEquity: equity },
          performance: { profitFactor: totalReturn > 0 ? 1.5 : 0.5, trades: 2, winRate: totalReturn > 0 ? 0.5 : 0 },
          benchmark: { buyAndHoldReturn: benchmark, outperformance: totalReturn - benchmark },
          equityCurve: [{ timestamp: points[0].timestamp, equity: config.initialCash }, { timestamp: points.at(-1).timestamp, equity }],
          trades: []
        };
      }
    }
  };
}

function baseRequest() {
  const candles = Array.from({ length: 60 }, (_, index) => ({
    market: "KRW-BTC", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
    open: 100 + index, high: 101 + index, low: 99 + index, close: 100 + index, volume: 1
  }));
  for (let index = 54; index < candles.length; index += 1) {
    const opaque = {};
    for (const field of ["market", "interval", "openTime", "closeTime", "open", "high", "low", "close", "volume"]) {
      Object.defineProperty(opaque, field, { get() { throw new Error("reserved final OOS bytes were accessed"); }, enumerable: true });
    }
    candles[index] = opaque;
  }
  return {
    schemaVersion: 1, id: "GAUNTLET-SYNTHETIC-001", market: "KRW-BTC", candles,
    windows: { trainingCandles: 12, validationCandles: 6, testCandles: 6, stepCandles: 6 },
    parameterGrid: [{ shortWindow: 2, longWindow: 4 }, { shortWindow: 3, longWindow: 5 }, { shortWindow: 4, longWindow: 6 }, { shortWindow: 5, longWindow: 7 }],
    selectionMetric: "RETURN_OVER_DRAWDOWN", minimumTrades: 1,
    execution: { initialCash: 10_000, feeRate: 0.0015, orderQuantity: 1, riskPolicy: {}, executionCosts: {}, latencyCandles: 0 },
    gauntlet: policy()
  };
}

test("existing walk-forward runner protects final tail and emits exploration-only corrected report", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request, { modules: makeModules() });
  assert.equal(result.status, "P1_CORE_INCOMPLETE");
  assert.equal(result.stage, "EXPLORATION");
  assert.equal(result.promotionDecision, "NOT_ELIGIBLE");
  assert.equal(result.gauntlet.completionStatus, "P1_CORE_INCOMPLETE");
  assert.equal(result.windows[0].test.summary.netRMultiple, null);
  assert.match(result.windows[0].test.summary.netRMultipleUnavailableReason, /no approved risk-layer initial-risk provider/);
  assert.ok(result.gauntlet.blockers.some((blocker) => blocker.includes("NET_R_MULTIPLE_UNAVAILABLE") && blocker.includes("no approved risk-layer initial-risk provider")));
  assert.ok(result.windows.every((window) => window.status === "EVALUATED"));
  assert.deepEqual(result.untouchedOos, { startIndex: 54, candleCount: 6, accessed: false });
  assert.ok(result.windows.every((window) => window.boundaries.testEndIndex < 54));
  assert.ok(result.gauntlet.candidates.every((candidate) => candidate.decision === "NOT_ELIGIBLE_P1_CORE_INCOMPLETE"));
  assert.equal(result.gauntlet.actualTrialCount, result.gauntlet.trialLedger.recordCount);
  assert.ok(result.gauntlet.trialLedger.records.length > 0);
  assert.ok(result.gauntlet.trialLedger.records.every((record) => record.payload.outcome === "SUCCEEDED"));
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));
  const alteredMetrics = structuredClone(result);
  alteredMetrics.gauntlet.candidates[0].metricsVsBaselines.cash.netExcessReturn += 0.01;
  alteredMetrics.hashes.gauntletResultSha256 = canonicalHash(alteredMetrics.gauntlet);
  const independentMetricsCheck = verifyWalkForwardResult(request, alteredMetrics);
  assert.equal(independentMetricsCheck.status, "FAIL");
  assert.ok(independentMetricsCheck.errors.some((error) => error.includes("baseline metrics mismatch")));
});

test("no eligible candidate still emits a verified fail-closed exploration ledger", () => {
  const request = baseRequest();
  request.minimumTrades = 3;
  const result = runWalkForwardRequest(request, { modules: makeModules() });
  assert.equal(result.status, "FAIL");
  assert.ok(result.gauntlet);
  assert.ok(result.windows.every((window) => window.status === "FAIL"));
  assert.ok(result.gauntlet.ledger.records.every((record) => record.payload.decision === "NOT_ELIGIBLE_P1_CORE_INCOMPLETE"));
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");
});

test("outer-fold selection is unchanged when only that fold's test values change", () => {
  const modules = makeModules();
  const first = baseRequest();
  const firstResult = runWalkForwardRequest(first, { modules });
  const second = baseRequest();
  for (let index = 22; index <= 27; index += 1) second.candles[index] = { ...second.candles[index], close: 500 + index };
  const secondResult = runWalkForwardRequest(second, { modules });
  assert.deepEqual(firstResult.windows[0].selectedParameter, secondResult.windows[0].selectedParameter);
});

if (!Number.isSafeInteger(fs.constants.O_NOFOLLOW) || fs.constants.O_NOFOLLOW === 0) {
  test("failed Gauntlet candidate attempts are represented in the result ledger", { skip: true }, () => {});
} else {
  test("failed Gauntlet candidate attempts remain sanitized and durably appended", () => {
    const request = baseRequest();
    const modules = makeModules();
    const runBacktest = modules.backtestEngine.runBacktest;
    let calls = 0;
    modules.backtestEngine.runBacktest = (...args) => {
      calls += 1;
      if (calls === 2) throw new Error("synthetic secret diagnostic that must not escape");
      return runBacktest(...args);
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-gauntlet-failed-trial-"));
    const ledgerPath = path.join(root, "results.jsonl");
    try {
      const result = runWalkForwardRequest(request, {
        modules,
        onTrialRecord(payload) {
          appendLedgerFileSync(ledgerPath, [{
            runId: `${request.id}:trial:${payload.attemptIndex}`,
            parentRunId: request.id,
            ...payload
          }], { allowedRoot: root });
        }
      });
      assert.equal(result.status, "FAIL");
      assert.equal(result.failureKind, "CANDIDATE_TRIAL_FAILED");
      assert.equal(result.promotionDecision, "NOT_ELIGIBLE");
      assert.equal(result.gauntlet.trialLedger.recordCount, 2);
      assert.deepEqual(result.gauntlet.trialLedger.records.map((record) => record.payload.outcome), ["SUCCEEDED", "FAILED"]);
      assert.equal(result.gauntlet.failedTrials[0].failureCode, "CANDIDATE_EXECUTION_FAILED");
      assert.equal(JSON.stringify(result).includes("synthetic secret diagnostic"), false);
      assert.equal(verifyLedgerFileSync(ledgerPath, { allowedRoot: root }).status, "PASS");
      const persistedRecords = verifyLedgerFileSync(ledgerPath, { allowedRoot: root }).records;
      assert.equal(persistedRecords.length, 2);
      assert.equal(persistedRecords[1].payload.outcome, "FAILED");
      const verification = verifyWalkForwardResult(request, result);
      assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
