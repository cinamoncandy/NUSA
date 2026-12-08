"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");
const { runParameterRobustnessRequest } = require("../scripts/lib/parameter-robustness-runner.js");
const { verifyParameterRobustnessResult } = require("../scripts/lib/parameter-robustness-verifier.js");
const { verifyLedgerFileSync } = require("../scripts/lib/walk-forward-gauntlet.js");
const { runCli } = require("../scripts/run-parameter-robustness.js");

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

function makeRequest() {
  const candles = Array.from({ length: 60 }, (_, index) => ({
    market: "KRW-BTC", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
    open: 100 + index, high: 101 + index, low: 99 + index, close: 100 + index, volume: 1
  }));
  for (let index = 54; index < candles.length; index += 1) {
    const opaque = {};
    for (const field of ["market", "interval", "openTime", "closeTime", "open", "high", "low", "close", "volume"]) {
      Object.defineProperty(opaque, field, { get() { throw new Error("reserved tail bytes were accessed"); }, enumerable: true });
    }
    candles[index] = opaque;
  }
  const candidateGrid = [
    { key: "c1", parameters: { shortWindow: 2, longWindow: 4 }, neighbors: ["c2"] },
    { key: "c2", parameters: { shortWindow: 3, longWindow: 5 }, neighbors: ["c1", "c3"] },
    { key: "c3", parameters: { shortWindow: 4, longWindow: 6 }, neighbors: ["c2", "c4"] },
    { key: "c4", parameters: { shortWindow: 5, longWindow: 7 }, neighbors: ["c3"] }
  ];
  return {
    schemaVersion: 1, id: "GAUNTLET-ROBUSTNESS-SYNTHETIC", market: "KRW-BTC", candles,
    strategyFamily: "sma-crossover", candidateGrid,
    referenceParameters: [{ source: "MANUAL_RESEARCH_REFERENCE", candidateKey: "c1", parameters: candidateGrid[0].parameters }],
    minimumTrades: 1,
    execution: { initialCash: 10_000, orderQuantity: 1, riskPolicy: {}, executionCosts: {} },
    evaluation: { mode: "WALK_FORWARD_OOS_WINDOWS", oosWindows: { trainingCandles: 12, testCandles: 6, stepCandles: 6 } },
    costConditions: [
      { name: "BASE", feeRate: 0.0015, slippageBps: 0 },
      { name: "MODERATE", feeRate: 0.0015, slippageBps: 5 },
      { name: "SEVERE", feeRate: 0.0015, slippageBps: 10 }
    ],
    gauntlet: policy()
  };
}

function makeModules(options = {}) {
  let calls = 0;
  return {
    researchDataset: {
      validateResearchCandles(rows) { for (const candle of rows) assert.ok(Number.isFinite(candle.close)); },
      calculateCandleSha256(rows) { return canonicalHash(rows); },
      candlesToBacktestPoints(rows) { return rows.map((candle) => ({ timestamp: candle.closeTime, close: candle.close })); }
    },
    strategyEngine: { SmaCrossoverStrategy: class { constructor(shortWindow, longWindow) { this.shortWindow = shortWindow; this.longWindow = longWindow; } } },
    backtestEngine: {
      runBacktest(points, factory, config) {
        calls += 1;
        if (calls === options.failAt) throw new Error("synthetic private exception sentinel");
        const strategy = factory();
        const change = points.at(-1).close / points[0].close - 1;
        const totalReturn = change * 0.1 + ((strategy.shortWindow % 3) - 1) * 0.002;
        const finalEquity = config.initialCash * (1 + totalReturn);
        return {
          metrics: { totalReturn, maxDrawdown: Math.max(0, -totalReturn), feesPaid: 1, totalTradingCost: 1, turnover: 0.5, initialEquity: config.initialCash, finalEquity },
          performance: { profitFactor: totalReturn > 0 ? 1.5 : 0.5, trades: 2, winRate: totalReturn > 0 ? 0.5 : 0, netProfit: finalEquity - config.initialCash, netWinningProfit: Math.max(0, finalEquity - config.initialCash), netLosingLoss: Math.max(0, config.initialCash - finalEquity), exposure: 0.5 },
          benchmark: { buyAndHoldReturn: change - 0.003, outperformance: totalReturn - (change - 0.003) },
          equityCurve: [{ timestamp: points[0].timestamp, equity: config.initialCash }, { timestamp: points.at(-1).timestamp, equity: finalEquity }],
          trades: []
        };
      }
    },
    get calls() { return calls; }
  };
}

test("parameter robustness uses the shared protected folds and leaves the reserved tail opaque", () => {
  const request = makeRequest();
  const result = runParameterRobustnessRequest(request, { modules: makeModules() });
  assert.equal(result.status, "P1_CORE_INCOMPLETE");
  assert.equal(result.stage, "EXPLORATION");
  assert.equal(result.promotionDecision, "NOT_ELIGIBLE");
  assert.equal(result.dataset.candleCount, 54);
  assert.equal(result.untouchedOos.startIndex, 54);
  assert.equal(result.untouchedOos.accessed, false);
  assert.equal(result.windowPlan.foldCount, 6);
  assert.equal(result.gauntlet.totalBacktestRunCount, 72);
  assert.equal(result.gauntlet.actualTrialCount, 72);
  assert.equal(result.gauntlet.trialLedger.records.length, 72);
  assert.ok(result.gauntlet.trialLedger.records.every((record) => record.payload.outcome === "SUCCEEDED"));
  assert.ok(result.windowPlan.folds.every((fold) => fold.testStartIndex === fold.trainingEndIndex + 1 + 4));
  assert.ok(result.gauntlet.candidates.every((candidate) => candidate.decision === "NOT_ELIGIBLE_P1_CORE_INCOMPLETE"));
  assert.ok(result.gauntlet.blockers.some((blocker) => blocker.startsWith("PARAMETER_ROBUSTNESS_LEDGER_PERSISTENCE_PENDING:")));
  assert.deepEqual(verifyParameterRobustnessResult(request, result), { status: "PASS", errors: [] });

  const promoted = structuredClone(result);
  promoted.gauntlet.candidates[0].decision = "EXPLORATION_SURVIVOR";
  promoted.hashes.gauntletResultSha256 = canonicalHash(promoted.gauntlet);
  const promotedCheck = verifyParameterRobustnessResult(request, promoted);
  assert.equal(promotedCheck.status, "FAIL");
  assert.ok(promotedCheck.errors.some((error) => error.includes("must remain ineligible")));

  const alteredFold = structuredClone(result);
  alteredFold.windowPlan.folds[0].embargoEndIndex += 1;
  alteredFold.hashes.foldPlanSha256 = canonicalHash(alteredFold.windowPlan.folds);
  const alteredFoldCheck = verifyParameterRobustnessResult(request, alteredFold);
  assert.equal(alteredFoldCheck.status, "FAIL");
  assert.ok(alteredFoldCheck.errors.some((error) => error.includes("protected fold plan mismatch")));
});

test("invalid OOS reserves fail before candle validation or candidate execution", () => {
  for (const reserve of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const request = makeRequest();
    request.gauntlet.untouchedOosCandles = reserve;
    const modules = makeModules();
    let validationCalls = 0;
    modules.researchDataset.validateResearchCandles = () => {
      validationCalls += 1;
      throw new Error("candle validation must not run with an invalid OOS reserve");
    };

    const result = runParameterRobustnessRequest(request, { modules });
    assert.equal(result.status, "FAIL");
    assert.ok(result.failures.some((failure) => failure.includes("untouchedOosCandles")));
    assert.equal(validationCalls, 0);
    assert.equal(modules.calls, 0);
  }
});

test("parameter robustness records a sanitized failed trial and cannot expose a partial result as eligible", () => {
  const request = makeRequest();
  const modules = makeModules({ failAt: 3 });
  const result = runParameterRobustnessRequest(request, { modules });

  assert.equal(modules.calls, 3);
  assert.equal(result.status, "FAIL");
  assert.equal(result.failureKind, "CANDIDATE_TRIAL_FAILED");
  assert.equal(result.stage, "EXPLORATION");
  assert.equal(result.promotionDecision, "NOT_ELIGIBLE");
  assert.deepEqual(result.candidates, []);
  assert.equal(result.aggregate, null);
  assert.equal(result.untouchedOos.accessed, false);
  assert.equal(result.gauntlet.actualTrialCount, 3);
  assert.equal(result.gauntlet.trialLedgerPersistence.status, "PENDING");
  assert.deepEqual(result.gauntlet.trialLedger.records.map((record) => record.payload.outcome), ["SUCCEEDED", "SUCCEEDED", "FAILED"]);
  assert.equal(result.failedTrial.failureCode, "CANDIDATE_EXECUTION_FAILED");
  assert.equal(JSON.stringify(result).includes("synthetic private exception sentinel"), false);
  assert.deepEqual(verifyParameterRobustnessResult(request, result), { status: "PASS", errors: [] });

  const corrupted = structuredClone(result);
  corrupted.failedTrial.failureCode = "";
  assert.equal(verifyParameterRobustnessResult(request, corrupted).status, "FAIL");
});

test("parameter robustness CLI durably appends failed attempts before writing its FAIL result", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "parameter-robustness-cli-"));
  try {
    const request = makeRequest();
    const serializableRequest = {
      ...request,
      candles: Array.from({ length: 60 }, (_, index) => ({
        market: "KRW-BTC", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
        open: 100 + index, high: 101 + index, low: 99 + index, close: 100 + index, volume: 1
      }))
    };
    const requestPath = path.join(root, "request.json");
    const outputPath = path.join(root, "result.json");
    const ledgerRelative = "research/alpha-lab/reports/gauntlet/synthetic.jsonl";
    const ledgerPath = path.join(root, ledgerRelative);
    fs.writeFileSync(requestPath, JSON.stringify(serializableRequest));
    let stdout = "";
    let stderr = "";
    const outcome = runCli({
      argv: ["--request", requestPath, "--output", outputPath, "--ledger", ledgerRelative],
      repositoryRoot: root,
      modules: makeModules({ failAt: 3 }),
      stdout: { write(value) { stdout += value; } },
      stderr: { write(value) { stderr += value; } }
    });

    assert.equal(outcome.exitCode, 1);
    assert.equal(outcome.result.status, "FAIL");
    assert.equal(outcome.verification.status, "PASS");
    assert.equal(outcome.result.gauntlet.trialLedgerPersistence.status, "ACKNOWLEDGED");
    assert.ok(!outcome.result.gauntlet.blockers.some((blocker) => blocker.startsWith("PARAMETER_ROBUSTNESS_LEDGER_PERSISTENCE_PENDING:")));
    assert.equal(stderr, "");
    assert.match(stdout, /status: FAIL, independent verification: PASS/);
    assert.equal(fs.existsSync(outputPath), true);
    const persisted = verifyLedgerFileSync(ledgerPath, { allowedRoot: path.dirname(ledgerPath) });
    assert.equal(persisted.status, "PASS");
    assert.equal(persisted.count, 3);
    assert.deepEqual(persisted.records.map((record) => record.payload.outcome), ["SUCCEEDED", "SUCCEEDED", "FAILED"]);
    assert.equal(persisted.records.at(-1).payload.failureCode, "CANDIDATE_EXECUTION_FAILED");
    assert.equal(JSON.stringify(persisted.records).includes("synthetic private exception sentinel"), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("parameter robustness CLI appends the completed exploration ledger only after independent verification", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "parameter-robustness-cli-success-"));
  try {
    const request = makeRequest();
    const serializableRequest = {
      ...request,
      candles: Array.from({ length: 60 }, (_, index) => ({
        market: "KRW-BTC", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
        open: 100 + index, high: 101 + index, low: 99 + index, close: 100 + index, volume: 1
      }))
    };
    const requestPath = path.join(root, "request.json");
    const outputPath = path.join(root, "result.json");
    const ledgerRelative = "research/alpha-lab/reports/gauntlet/synthetic.jsonl";
    const ledgerPath = path.join(root, ledgerRelative);
    fs.writeFileSync(requestPath, JSON.stringify(serializableRequest));
    const outcome = runCli({
      argv: ["--request", requestPath, "--output", outputPath, "--ledger", ledgerRelative],
      repositoryRoot: root,
      modules: makeModules(),
      stdout: { write() {} },
      stderr: { write() {} }
    });

    assert.equal(outcome.exitCode, 0);
    assert.equal(outcome.result.status, "P1_CORE_INCOMPLETE");
    assert.equal(outcome.verification.status, "PASS");
    assert.equal(outcome.result.gauntlet.trialLedgerPersistence.status, "ACKNOWLEDGED");
    const persisted = verifyLedgerFileSync(ledgerPath, { allowedRoot: path.dirname(ledgerPath) });
    assert.equal(persisted.status, "PASS");
    assert.equal(persisted.count, 76);
    assert.equal(persisted.records.slice(0, 72).every((record) => record.payload.recordType === "GAUNTLET_PARAMETER_ROBUSTNESS_TRIAL"), true);
    assert.equal(persisted.records.slice(72).every((record) => record.payload.recordType === "GAUNTLET_EXPLORATION_LOOK"), true);
    assert.equal(outcome.persistedLedger.recordCount, 76);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
