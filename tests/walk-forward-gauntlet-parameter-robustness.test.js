"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");
const { runParameterRobustnessRequest } = require("../scripts/lib/parameter-robustness-runner.js");
const { verifyParameterRobustnessResult } = require("../scripts/lib/parameter-robustness-verifier.js");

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

function makeModules() {
  return {
    researchDataset: {
      validateResearchCandles(rows) { for (const candle of rows) assert.ok(Number.isFinite(candle.close)); },
      calculateCandleSha256(rows) { return canonicalHash(rows); },
      candlesToBacktestPoints(rows) { return rows.map((candle) => ({ timestamp: candle.closeTime, close: candle.close })); }
    },
    strategyEngine: { SmaCrossoverStrategy: class { constructor(shortWindow, longWindow) { this.shortWindow = shortWindow; this.longWindow = longWindow; } } },
    backtestEngine: {
      runBacktest(points, factory, config) {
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
    }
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
  assert.ok(result.windowPlan.folds.every((fold) => fold.testStartIndex === fold.trainingEndIndex + 1 + 4));
  assert.ok(result.gauntlet.candidates.every((candidate) => candidate.decision === "NOT_ELIGIBLE_P1_CORE_INCOMPLETE"));
  assert.ok(result.gauntlet.blockers.some((blocker) => blocker.startsWith("PARAMETER_ROBUSTNESS_LEDGER_SINK_PENDING")));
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
