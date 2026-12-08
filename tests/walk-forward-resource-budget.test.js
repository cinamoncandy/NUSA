"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runBoundedWorker } = require("../scripts/lib/run-bounded-worker.js");
const { GAUNTLET_RESOURCE_LIMITS, sanitizeGauntletRequestForWorker } = require("../scripts/lib/walk-forward-resource-budget.js");
const realGauntletWorker = path.resolve(__dirname, "../scripts/lib/walk-forward-gauntlet-worker.js");

function testLimits(overrides = {}) {
  return {
    wallTimeMs: 2_000,
    cpuTimeMs: 2_000,
    maxOldGenerationSizeMb: 64,
    maxYoungGenerationSizeMb: 16,
    pollIntervalMs: 5,
    ...overrides
  };
}

function writeWorker(source) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gauntlet-worker-test-"));
  const filename = path.join(directory, "worker.js");
  fs.writeFileSync(filename, source);
  return { filename, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

test("fixed resource limits are code-owned and not raised by request data", () => {
  assert.equal(GAUNTLET_RESOURCE_LIMITS.wallTimeMs, 300_000);
  assert.equal(GAUNTLET_RESOURCE_LIMITS.cpuTimeMs, 240_000);
  assert.equal(GAUNTLET_RESOURCE_LIMITS.maxOldGenerationSizeMb, 256);
  assert.equal(GAUNTLET_RESOURCE_LIMITS.evaluatedCandlesPerMarket, 50_000);
});

test("worker request cloning replaces all reserved OOS candles without reading them", () => {
  const evaluated = [{ close: 1 }, { close: 2 }];
  const primary = [...evaluated];
  Object.defineProperty(primary, 2, { get() { throw new Error("read primary OOS candle"); }, enumerable: true });
  const panel = [...evaluated];
  Object.defineProperty(panel, 2, { get() { throw new Error("read panel OOS candle"); }, enumerable: true });
  const request = {
    id: "synthetic",
    candles: primary,
    marketPanels: [{ market: "KRW-ETH", candles: panel }],
    gauntlet: { untouchedOosCandles: 1 }
  };

  const sanitized = sanitizeGauntletRequestForWorker(request);
  assert.deepEqual(sanitized.candles, [{ close: 1 }, { close: 2 }, null]);
  assert.deepEqual(sanitized.marketPanels[0].candles, [{ close: 1 }, { close: 2 }, null]);
});

test("invalid OOS reserves fail before reading or cloning reserved candles", () => {
  for (const reserve of [0, -1, 3]) {
    let oosReads = 0;
    const candles = [{ close: 1 }];
    Object.defineProperty(candles, 1, { get() { oosReads += 1; return { close: 999 }; }, enumerable: true });
    candles.length = 2;
    assert.throws(
      () => sanitizeGauntletRequestForWorker({ candles, gauntlet: { untouchedOosCandles: reserve } }),
      /invalid untouched OOS reserve/
    );
    assert.equal(oosReads, 0, `reserve ${reserve} is rejected without reading the suffix`);
  }
});

test("mis-sized market panels are rejected before any candle row is cloned", () => {
  let primaryTailReads = 0;
  const primary = [{ close: 1 }];
  Object.defineProperty(primary, 1, { get() { primaryTailReads += 1; return { close: 999 }; }, enumerable: true });
  primary.length = 2;
  let panelReads = 0;
  const shortPanel = [];
  Object.defineProperty(shortPanel, 0, { get() { panelReads += 1; return { close: 2 }; }, enumerable: true });
  shortPanel.length = 1;
  assert.throws(() => sanitizeGauntletRequestForWorker({
    candles: primary,
    marketPanels: [{ market: "KRW-ETH", candles: shortPanel }],
    gauntlet: { untouchedOosCandles: 1 }
  }), /market panel candle count/);
  assert.equal(primaryTailReads, 0);
  assert.equal(panelReads, 0);
});

test("bounded worker waits for durable trial-record acknowledgement before returning", async () => {
  const fixture = writeWorker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const ack = new Int32Array(workerData.acknowledgementBuffer);
    parentPort.postMessage({ type: "trial-record", payload: { attemptIndex: 1 } });
    const state = Atomics.wait(ack, 0, 0, 1000);
    parentPort.postMessage({ type: "result", value: { state, acknowledged: Atomics.load(ack, 0) === 1 } });
    parentPort.close();
  `);
  try {
    const records = [];
    const outcome = await runBoundedWorker(fixture.filename, {}, {
      limits: testLimits(),
      onTrialRecord(record) { records.push(record); }
    });
    assert.equal(outcome.status, "COMPLETED");
    assert.deepEqual(records, [{ attemptIndex: 1 }]);
    assert.equal(outcome.value.acknowledged, true);
  } finally { fixture.cleanup(); }
});

test("real Gauntlet worker runs, persists each synthetic trial, and independently verifies bounded metadata", async () => {
  const repositoryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gauntlet-isolated-root-"));
  const sourceRoot = path.join(repositoryRoot, "dist", "apps", "desktop", "src");
  fs.mkdirSync(path.join(sourceRoot, "cloud"), { recursive: true });
  fs.mkdirSync(path.join(sourceRoot, "strategy"), { recursive: true });
  const request = syntheticRequest();
  fs.writeFileSync(path.join(sourceRoot, "cloud", "researchDataset.js"), `
    const { createHash } = require("node:crypto");
    exports.validateResearchCandles = (candles) => {
      if (!Array.isArray(candles) || candles.some((c) => !Number.isFinite(c.close))) throw new Error("invalid synthetic candles");
    };
    exports.calculateCandleSha256 = (candles) => createHash("sha256").update(JSON.stringify(candles.map((c) => ({ market:c.market, interval:c.interval, openTime:c.openTime, closeTime:c.closeTime, open:c.open, high:c.high, low:c.low, close:c.close, volume:c.volume }))), "utf8").digest("hex");
    exports.candlesToBacktestPoints = (candles) => candles.map((c) => ({ timestamp:c.closeTime, close:c.close }));
  `);
  fs.writeFileSync(path.join(sourceRoot, "strategy", "strategyEngine.js"), `
    exports.SmaCrossoverStrategy = class { constructor(shortWindow, longWindow) { this.shortWindow=shortWindow; this.longWindow=longWindow; } };
  `);
  fs.writeFileSync(path.join(sourceRoot, "strategy", "backtestEngine.js"), `
    exports.runBacktest = (points, factory, config) => {
      const strategy = factory();
      const change = points.at(-1).close / points[0].close - 1;
      const totalReturn = change * 0.1 + ((strategy.shortWindow % 3) - 1) * 0.002;
      const initial = config.initialCash;
      const final = initial * (1 + totalReturn);
      const entry = points[0].close * (1 + (config.executionCosts.spreadBps / 20000) + (config.executionCosts.slippageBps / 10000));
      const benchmark = (initial / (entry * (1 + config.feeRate)) * points.at(-1).close) / initial - 1;
      return {
        metrics:{ initialEquity:initial, finalEquity:final, totalReturn, benchmarkReturn:benchmark, excessReturn:totalReturn-benchmark, outperformance:totalReturn-benchmark, maxDrawdown:Math.max(0,-totalReturn), turnover:0.5, fillCount:2, rejectionCount:0, feesPaid:1, spreadCost:0, slippageCost:0, totalTradingCost:1 },
        performance:{ profitFactor:totalReturn>0?1.5:0.5, expectancy:totalReturn/2, averageWin:1, averageLoss:-1, winRate:0.5, lossRate:0.5, exposure:0.5, trades:2, grossProfit:2, grossLoss:1, netWinningProfit:2, netLosingLoss:1, netProfit:1 },
        benchmark:{ strategyReturn:totalReturn, buyAndHoldReturn:benchmark, outperformance:totalReturn-benchmark },
        equityCurve:points.map((p,i)=>({ timestamp:p.timestamp, equity:initial+(final-initial)*i/Math.max(1,points.length-1) })),
        decisions:[], trades:[], equityAnalytics:{ maximumDrawdown:Math.max(0,-totalReturn) }, openPosition:{status:"FLAT"}, finalPaperState:{}
      };
    };
  `);

  try {
    const trialRecords = [];
    const outcome = await runBoundedWorker(realGauntletWorker, {
      request: sanitizeGauntletRequestForWorker(request),
      repositoryRoot
    }, {
      limits: GAUNTLET_RESOURCE_LIMITS,
      onTrialRecord(record) { trialRecords.push(record); }
    });
    assert.equal(outcome.status, "COMPLETED", JSON.stringify(outcome));
    assert.equal(outcome.value.result.status, "P1_CORE_INCOMPLETE");
    assert.equal(outcome.value.verification.status, "PASS", JSON.stringify(outcome.value.verification.errors));
    assert.equal(outcome.value.result.gauntlet.computeBudget.status, "BOUNDED_WORKER_HEAP");
    assert.ok(trialRecords.length > 0);
    assert.equal(trialRecords.length, outcome.value.result.gauntlet.actualTrialCount);
    assert.ok(!outcome.value.result.gauntlet.blockers.some((blocker) => blocker.startsWith("COMPUTE_BUDGET_NOT_ENFORCED:")));
    assert.ok(outcome.value.result.gauntlet.blockers.some((blocker) => blocker.startsWith("PROCESS_RSS_LIMIT_NOT_ENFORCED:")));
  } finally { fs.rmSync(repositoryRoot, { recursive: true, force: true }); }
});

test("bounded worker terminates when the wall-time cap is exceeded", async () => {
  const fixture = writeWorker(`
    const { parentPort } = require("node:worker_threads");
    setTimeout(() => { parentPort.postMessage({ type: "result", value: "late" }); parentPort.close(); }, 500);
  `);
  try {
    const outcome = await runBoundedWorker(fixture.filename, {}, {
      limits: testLimits({ wallTimeMs: 60, cpuTimeMs: 5_000 })
    });
    assert.equal(outcome.status, "RESOURCE_LIMIT");
    assert.equal(outcome.limit, "WALL_TIME");
  } finally { fixture.cleanup(); }
});

test("bounded worker terminates when aggregate process CPU exceeds the cap", async () => {
  const fixture = writeWorker(`
    const { parentPort } = require("node:worker_threads");
    const end = Date.now() + 1500;
    while (Date.now() < end) {}
    parentPort.postMessage({ type: "result", value: "late" });
    parentPort.close();
  `);
  try {
    const outcome = await runBoundedWorker(fixture.filename, {}, {
      limits: testLimits({ wallTimeMs: 5_000, cpuTimeMs: 50 })
    });
    assert.equal(outcome.status, "RESOURCE_LIMIT");
    assert.equal(outcome.limit, "CPU_TIME");
  } finally { fixture.cleanup(); }
});

test("bounded worker reports a worker-heap exhaustion as a failed closed run", async () => {
  const fixture = writeWorker(`
    const { parentPort } = require("node:worker_threads");
    const rows = [];
    while (true) rows.push({ index: rows.length, payload: rows.length + ":" + "x".repeat(4096) });
    parentPort.close();
  `);
  try {
    const outcome = await runBoundedWorker(fixture.filename, {}, {
      limits: testLimits({ maxOldGenerationSizeMb: 16, cpuTimeMs: 60_000, wallTimeMs: 5_000 })
    });
    assert.equal(outcome.status, "WORKER_FAILED");
    assert.equal(outcome.failureCode, "MEMORY_HEAP");
  } finally { fixture.cleanup(); }
});

test("ledger append failure is acknowledged as a worker failure", async () => {
  const fixture = writeWorker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const ack = new Int32Array(workerData.acknowledgementBuffer);
    parentPort.postMessage({ type: "trial-record", payload: { attemptIndex: 1 } });
    Atomics.wait(ack, 0, 0, 1000);
    if (Atomics.load(ack, 0) !== 1) parentPort.postMessage({ type: "failure", failureCode: "LEDGER_APPEND_FAILED" });
    parentPort.close();
  `);
  try {
    const outcome = await runBoundedWorker(fixture.filename, {}, {
      limits: testLimits(),
      onTrialRecord() { throw new Error("synthetic append failure"); }
    });
    assert.equal(outcome.status, "WORKER_FAILED");
    assert.equal(outcome.failureCode, "LEDGER_APPEND_FAILED");
  } finally { fixture.cleanup(); }
});

function syntheticRequest() {
  const candles = Array.from({ length: 60 }, (_, index) => ({
    market: "KRW-BTC", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
    open: 100 + index, high: 101 + index, low: 99 + index, close: 100 + index, volume: 1
  }));
  return {
    schemaVersion: 1, id: "ISOLATED-GAUNTLET-SYNTHETIC", market: "KRW-BTC", candles,
    windows: { trainingCandles: 12, validationCandles: 6, testCandles: 6, stepCandles: 6 },
    parameterGrid: [{ shortWindow: 2, longWindow: 4 }, { shortWindow: 3, longWindow: 5 }, { shortWindow: 4, longWindow: 6 }, { shortWindow: 5, longWindow: 7 }],
    selectionMetric: "RETURN_OVER_DRAWDOWN", minimumTrades: 1,
    execution: { initialCash: 10_000, feeRate: 0.0015, orderQuantity: 1, riskPolicy: {}, executionCosts: {}, latencyCandles: 0 },
    gauntlet: {
      stage: "EXPLORATION", alpha: 0.05, declaredLookCount: 4,
      multipleTesting: "HOLM_PLUS_BLOCK_SIGN_MAX", purgeCandles: 2, embargoCandles: 7, untouchedOosCandles: 6,
      featureLookbackCandles: 7, forwardLabelCandles: 2, holdingCandles: 2,
      regimeLookbackCandles: 2, regimeThreshold: 0.005,
      bootstrap: { replicates: 399, blockLength: 1, seed: 42 }
    }
  };
}
