"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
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
const { runWalkForwardRequest, estimateGauntletWorkUnits, validateRequest, aggregateCandidateNetR } = require("../scripts/lib/walk-forward-runner.js");
const { verifyWalkForwardResult, candidateNetRFromFoldEvidence, independentlyEstimateComputeWork } = require("../scripts/lib/walk-forward-verifier.js");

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

function syntheticNetRTrade(market, entryLotId, netPnL, initialRiskAmount, allocatedRiskAmount = initialRiskAmount, riskStatus = "AVAILABLE") {
  const risk = riskStatus === "AVAILABLE"
    ? { status: "AVAILABLE", initialRiskAmount, allocatedRiskAmount, netRMultiple: netPnL / allocatedRiskAmount }
    : { status: "UNAVAILABLE", reason: "RISK_LAYER_NOT_CONFIGURED" };
  return { market, entryLotId, netPnL, risk };
}

function syntheticNetRFold(trades, openPosition = { status: "FLAT" }) {
  return { trades, openPosition };
}

function syntheticClosedLots(market, count, netR = 0.25) {
  return Array.from({ length: count }, (_, index) => {
    const initialRiskAmount = 10 + (index % 3);
    return syntheticNetRTrade(market, `${market}-lot-${index}`, initialRiskAmount * netR, initialRiskAmount);
  });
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

test("candidate net R groups partial exits by original entry lot and equally weights lots across folds", () => {
  const result = aggregateCandidateNetR([
    syntheticNetRFold([
      syntheticNetRTrade("KRW-BTC", "lot-a", 2, 10, 4),
      syntheticNetRTrade("KRW-BTC", "lot-a", 4, 10, 6),
      syntheticNetRTrade("KRW-ETH", "lot-b", -10, 20)
    ]),
    syntheticNetRFold([syntheticNetRTrade("KRW-ETH", "lot-c", 2.5, 5)])
  ], { providerStatus: "AVAILABLE", markets: ["KRW-BTC", "KRW-ETH"] });
  assert.equal(result.status, "INSUFFICIENT_SAMPLE");
  assert.equal(result.completedEntryLotCount, 3, "two partial exits from lot-a count once");
  assert.equal(result.sampleFloorSatisfied, false);
  assert.ok(Math.abs(result.byFold[0].netRMultiple - 0.05) < 1e-12);
  assert.ok(Math.abs(result.netRMultiple - 0.2) < 1e-12, "candidate mean equally weights three entry lots across folds");
  assert.deepEqual(result.byMarket.map(({ market, completedEntryLotCount }) => [market, completedEntryLotCount]), [["KRW-BTC", 1], ["KRW-ETH", 2]]);
  assert.ok(Math.abs(result.byMarket[0].netRMultiple - 0.6) < 1e-12);
  assert.equal(result.byMarket[1].netRMultiple, 0);
  assert.deepEqual(candidateNetRFromFoldEvidence(result.byFold, "AVAILABLE"), result, "independent verifier arithmetic matches the candidate aggregate");
  const alteredFolds = structuredClone(result.byFold);
  alteredFolds[0].netRMultiple += 0.1;
  assert.notEqual(candidateNetRFromFoldEvidence(alteredFolds, "AVAILABLE").netRMultiple, result.netRMultiple);
});

test("candidate net R requires 30 completed entry lots in every outer test fold", () => {
  const result = aggregateCandidateNetR([
    syntheticNetRFold(syntheticClosedLots("KRW-BTC", 30)),
    syntheticNetRFold(syntheticClosedLots("KRW-BTC", 29))
  ], { providerStatus: "AVAILABLE", markets: ["KRW-BTC"] });
  assert.equal(result.completedEntryLotCount, 59);
  assert.equal(result.byFold[0].status, "AVAILABLE");
  assert.equal(result.byFold[0].sampleFloorSatisfied, true);
  assert.equal(result.byFold[1].status, "INSUFFICIENT_SAMPLE");
  assert.equal(result.byFold[1].sampleFloorSatisfied, false);
  assert.equal(result.status, "INSUFFICIENT_SAMPLE");
  assert.equal(result.sampleFloorSatisfied, false);
  assert.equal(result.minimumCompletedEntryLotsPerFold, 30);
  assert.equal(result.netRMultiple, 0.25);
});

test("candidate net R fails closed for any missing risk metadata instead of omitting a lot", () => {
  const result = aggregateCandidateNetR([syntheticNetRFold([
    ...syntheticClosedLots("KRW-BTC", 30),
    syntheticNetRTrade("KRW-BTC", "missing-risk", 3, 10, 10, "UNAVAILABLE")
  ])], { providerStatus: "AVAILABLE", markets: ["KRW-BTC"] });
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.netRMultiple, null);
  assert.equal(result.completedEntryLotCount, 31);
  assert.equal(result.unavailableReason, "RISK_METADATA_UNAVAILABLE");
});

test("candidate net R rejects non-finite PnL and inconsistent per-trade R metadata", () => {
  const invalidPnl = syntheticNetRTrade("KRW-BTC", "invalid-pnl", 1, 10);
  invalidPnl.netPnL = Infinity;
  const invalidPnlResult = aggregateCandidateNetR([syntheticNetRFold([invalidPnl])], { providerStatus: "AVAILABLE", markets: ["KRW-BTC"] });
  assert.equal(invalidPnlResult.status, "UNAVAILABLE");
  assert.equal(invalidPnlResult.unavailableReason, "TRADE_PNL_INVALID");

  const inconsistent = syntheticNetRTrade("KRW-BTC", "inconsistent-r", 2, 10);
  inconsistent.risk.netRMultiple = 0.1;
  const inconsistentResult = aggregateCandidateNetR([syntheticNetRFold([inconsistent])], { providerStatus: "AVAILABLE", markets: ["KRW-BTC"] });
  assert.equal(inconsistentResult.status, "UNAVAILABLE");
  assert.equal(inconsistentResult.unavailableReason, "TRADE_NET_R_INCONSISTENT");
});

test("candidate net R is unavailable when an outer fold ends with an open position", () => {
  const result = aggregateCandidateNetR([syntheticNetRFold(
    syntheticClosedLots("KRW-BTC", 30),
    { status: "OPEN_POSITION", quantity: 1 }
  )], { providerStatus: "AVAILABLE", markets: ["KRW-BTC"] });
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.netRMultiple, null);
  assert.equal(result.completedEntryLotCount, null, "open lots are not treated as completed or zero-filled");
  assert.equal(result.byFold[0].unavailableReason, "OPEN_POSITION_AT_FOLD_END");
  assert.equal(result.byFold[0].openPositionStatus, "OPEN_POSITION");
});

test("serialized Gauntlet candidate R remains unavailable even when synthetic result rows carry risk metadata", () => {
  const result = aggregateCandidateNetR([syntheticNetRFold(syntheticClosedLots("KRW-BTC", 30))], { markets: ["KRW-BTC"] });
  assert.equal(result.providerStatus, "NONE");
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.netRMultiple, null);
  assert.equal(result.unavailableReason, "the serialized Gauntlet request has no approved risk-layer initial-risk provider; per-trade net R remains unavailable");
  assert.equal(result.byFold[0].completedEntryLotCount, 30, "closed-lot count remains diagnostic only");
});

test("candidate net R rejects inconsistent partial-risk allocation and separates same IDs by market", () => {
  const incomplete = aggregateCandidateNetR([syntheticNetRFold([
    syntheticNetRTrade("KRW-BTC", "lot-x", 1, 10, 4),
    syntheticNetRTrade("KRW-BTC", "lot-x", 1, 10, 5)
  ])], { providerStatus: "AVAILABLE", markets: ["KRW-BTC"] });
  assert.equal(incomplete.status, "UNAVAILABLE");
  assert.equal(incomplete.unavailableReason, "ENTRY_LOT_RISK_ALLOCATION_INCOMPLETE");

  const separate = aggregateCandidateNetR([syntheticNetRFold([
    syntheticNetRTrade("KRW-BTC", "shared-id", 1, 10),
    syntheticNetRTrade("KRW-ETH", "shared-id", 2, 10)
  ])], { providerStatus: "AVAILABLE", markets: ["KRW-BTC", "KRW-ETH"] });
  assert.equal(separate.completedEntryLotCount, 2);
  assert.ok(Math.abs(separate.netRMultiple - 0.15) < 1e-12);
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
  assert.deepEqual(long, { outcome: "STOP", price: 90, adverseTieBreak: true, gapThroughStop: false });
  const short = resolveSameBarStopTarget({ open: 100, high: 112, low: 88, close: 101 }, "SHORT", 110, 90);
  assert.deepEqual(short, { outcome: "STOP", price: 110, adverseTieBreak: true, gapThroughStop: false });
});

test("same-bar stop gap fills at the adverse open while target gaps never improve the target fill", () => {
  const longStopGap = resolveSameBarStopTarget({ open: 85, high: 92, low: 80, close: 89 }, "LONG", 90, 110);
  assert.deepEqual(longStopGap, { outcome: "STOP", price: 85, adverseTieBreak: false, gapThroughStop: true });

  const shortStopGap = resolveSameBarStopTarget({ open: 115, high: 120, low: 108, close: 111 }, "SHORT", 110, 90);
  assert.deepEqual(shortStopGap, { outcome: "STOP", price: 115, adverseTieBreak: false, gapThroughStop: true });

  const longTargetGap = resolveSameBarStopTarget({ open: 115, high: 120, low: 111, close: 118 }, "LONG", 90, 110);
  assert.deepEqual(longTargetGap, { outcome: "TARGET", price: 110, adverseTieBreak: false, gapThroughStop: false });

  const shortTargetGap = resolveSameBarStopTarget({ open: 85, high: 89, low: 80, close: 82 }, "SHORT", 110, 90);
  assert.deepEqual(shortTargetGap, { outcome: "TARGET", price: 90, adverseTieBreak: false, gapThroughStop: false });
});

test("same-bar resolver rejects malformed OHLC bounds", () => {
  assert.throws(() => resolveSameBarStopTarget({ open: 95, high: 90, low: 80, close: 85 }, "LONG", 90, 110), /invalid same-bar/);
  assert.throws(() => resolveSameBarStopTarget({ open: 100, high: 110, low: 90, close: 120 }, "LONG", 90, 110), /invalid same-bar/);
  assert.throws(() => resolveSameBarStopTarget({ open: 100, high: 110, low: 90, close: 105 }, "LONG", 110, 90), /invalid same-bar/);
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
  const backtestConfigs = [];
  return {
    backtestConfigs,
    researchDataset: {
      validateResearchCandles(candles) {
        for (const candle of candles) if (!Number.isFinite(candle.close)) throw new Error("invalid synthetic candle");
      },
      calculateCandleSha256(candles) {
        const canonical = candles.map((candle) => {
          const output = { market: candle.market, interval: candle.interval, openTime: candle.openTime, closeTime: candle.closeTime, open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume };
          if (candle.quoteVolume != null) output.quoteVolume = candle.quoteVolume;
          if (candle.tradeCount != null) output.tradeCount = candle.tradeCount;
          return output;
        });
        return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
      },
      candlesToBacktestPoints(candles) { return candles.map((candle) => ({ timestamp: candle.closeTime, close: candle.close })); }
    },
    strategyEngine: { SmaCrossoverStrategy: class { constructor(shortWindow, longWindow) { this.shortWindow = shortWindow; this.longWindow = longWindow; } } },
    backtestEngine: {
      runBacktest(points, factory, config) {
        backtestConfigs.push({ market: config.market, initialCash: config.initialCash, orderQuantity: config.orderQuantity, maxRealizedLoss: config.riskPolicy?.maxRealizedLoss, maxOrderNotional: config.riskPolicy?.maxOrderNotional, executionCosts: config.executionCosts });
        const strategy = factory();
        const change = points.at(-1).close / points[0].close - 1;
        const paramEdge = ((strategy.shortWindow % 3) - 1) * 0.002;
        const totalReturn = change * 0.1 + paramEdge;
        const equity = config.initialCash * (1 + totalReturn);
        const adverseEntryRate = (config.executionCosts?.spreadBps ?? 0) / 20_000 + (config.executionCosts?.slippageBps ?? 0) / 10_000;
        const benchmark = points.at(-1).close / (points[0].close * (1 + adverseEntryRate) * (1 + config.feeRate)) - 1;
        return {
          metrics: { totalReturn, maxDrawdown: Math.max(0, -totalReturn), feesPaid: 1, turnover: 0.5, initialEquity: config.initialCash, finalEquity: equity },
          performance: { profitFactor: totalReturn > 0 ? 1.5 : 0.5, trades: 2, winRate: totalReturn > 0 ? 0.5 : 0 },
          benchmark: { buyAndHoldReturn: benchmark, outperformance: totalReturn - benchmark },
          equityCurve: [{ timestamp: points[0].timestamp, equity: config.initialCash }, { timestamp: points.at(-1).timestamp, equity }],
          decisions: [], trades: [], openPosition: { status: "FLAT" }, finalPaperState: {}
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
    windows: { trainingCandles: 9, validationCandles: 6, testCandles: 6, stepCandles: 6 },
    parameterGrid: [{ shortWindow: 2, longWindow: 4 }, { shortWindow: 3, longWindow: 5 }, { shortWindow: 4, longWindow: 6 }, { shortWindow: 5, longWindow: 7 }],
    selectionMetric: "RETURN_OVER_DRAWDOWN", minimumTrades: 1,
    execution: { initialCash: 10_000, feeRate: 0.0015, orderQuantity: 1, riskPolicy: {}, executionCosts: {}, latencyCandles: 0 },
    gauntlet: { ...policy(), featureLookbackCandles: 7, embargoCandles: 7 }
  };
}

test("existing walk-forward runner protects final tail and emits exploration-only corrected report", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request, { modules: makeModules() });
  assert.equal(result.status, "P1_CORE_INCOMPLETE", JSON.stringify(result.failures));
  assert.equal(result.stage, "EXPLORATION");
  assert.equal(result.promotionDecision, "NOT_ELIGIBLE");
  assert.equal(result.gauntlet.completionStatus, "P1_CORE_INCOMPLETE");
  assert.equal(result.gauntlet.computeBudget.status, "IN_PROCESS_LIMITS_NOT_ENFORCED");
  assert.ok(result.gauntlet.blockers.some((blocker) => blocker.startsWith("COMPUTE_BUDGET_NOT_ENFORCED:")));
  assert.equal(result.windows[0].test.summary.netRMultiple, null);
  assert.match(result.windows[0].test.summary.netRMultipleUnavailableReason, /no approved risk-layer initial-risk provider/);
  assert.equal(result.windows[0].test.summary.netR.providerStatus, "NONE");
  assert.ok(result.gauntlet.blockers.some((blocker) => blocker.includes("NET_R_MULTIPLE_UNAVAILABLE") && blocker.includes("no approved risk-layer initial-risk provider")));
  assert.ok(result.windows.every((window) => window.status === "EVALUATED"));
  assert.deepEqual(result.untouchedOos, { startIndex: 54, candleCount: 6, accessed: false });
  assert.ok(result.windows.every((window) => window.boundaries.testEndIndex < 54));
  assert.ok(result.gauntlet.candidates.every((candidate) => candidate.decision === "NOT_ELIGIBLE_P1_CORE_INCOMPLETE"));
  assert.ok(result.gauntlet.candidates.every((candidate) => candidate.netRStatus === "UNAVAILABLE" && candidate.netRMultiple === null && candidate.netRProviderStatus === "NONE"));
  assert.equal(result.gauntlet.candidates[0].minimumCompletedEntryLotsPerFold, 30);
  assert.equal(result.gauntlet.candidates[0].netRByFold.length, result.windows.length);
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
  const alteredNetR = structuredClone(result);
  alteredNetR.gauntlet.candidates[0].netRStatus = "AVAILABLE";
  alteredNetR.gauntlet.candidates[0].netRMultiple = 0.5;
  alteredNetR.hashes.gauntletResultSha256 = canonicalHash(alteredNetR.gauntlet);
  const netRCheck = verifyWalkForwardResult(request, alteredNetR);
  assert.equal(netRCheck.status, "FAIL");
  assert.ok(netRCheck.errors.some((error) => error.includes("candidate net-R aggregate mismatch")));
  const alteredBudget = structuredClone(result);
  alteredBudget.gauntlet.computeBudget.estimatedWorkUnits += 1;
  alteredBudget.hashes.gauntletResultSha256 = canonicalHash(alteredBudget.gauntlet);
  const budgetCheck = verifyWalkForwardResult(request, alteredBudget);
  assert.equal(budgetCheck.status, "FAIL");
  assert.ok(budgetCheck.errors.some((error) => error.includes("compute work estimate mismatch")));
});

test("invalid OOS reserves and mis-sized panels fail before candle validation", () => {
  const reserveRequest = baseRequest();
  reserveRequest.gauntlet.untouchedOosCandles = 0;
  const reserveModules = makeModules();
  let reserveValidationCalls = 0;
  reserveModules.researchDataset.validateResearchCandles = () => { reserveValidationCalls += 1; };
  const reserveErrors = validateRequest(reserveRequest, reserveModules);
  assert.ok(reserveErrors.some((error) => error.includes("untouchedOosCandles")));
  assert.equal(reserveValidationCalls, 0, "invalid reserve is rejected before any candle fields are read");

  const panelRequest = baseRequest();
  panelRequest.marketPanels = [{ market: "KRW-ETH", candles: Array.from({ length: 53 }, () => ({ close: 1 })) }];
  const panelModules = makeModules();
  let panelValidationCalls = 0;
  panelModules.researchDataset.validateResearchCandles = () => { panelValidationCalls += 1; };
  const panelErrors = validateRequest(panelRequest, panelModules);
  assert.ok(panelErrors.some((error) => error.includes("candle count must match")));
  assert.equal(panelValidationCalls, 0, "mis-sized panel is rejected before primary or panel candle access");
});

test("single-market Gauntlet rejects candles that do not match the declared market", () => {
  const request = baseRequest();
  request.market = "KRW-ETH";
  const modules = makeModules();
  const result = runWalkForwardRequest(request, { modules });
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((failure) => failure.includes("request.candles market must match request.market")));
  assert.equal(modules.backtestConfigs.length, 0, "mismatched market is rejected before candidate evaluation");
});

test("Gauntlet rejects candidate lookbacks beyond the declaration without rewriting embargo policy", () => {
  const validRequest = baseRequest();
  assert.deepEqual(validateRequest(validRequest, makeModules()), []);

  const underDeclared = baseRequest();
  underDeclared.parameterGrid[3].longWindow = 8;
  const priorEmbargo = underDeclared.gauntlet.embargoCandles;
  const modules = makeModules();
  const errors = validateRequest(underDeclared, modules);
  assert.ok(errors.some((error) => error.includes("featureLookbackCandles is smaller than the maximum candidate longWindow")));
  assert.equal(underDeclared.gauntlet.embargoCandles, priorEmbargo, "validation never changes the declared embargo");

  const result = runWalkForwardRequest(underDeclared, { modules });
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((error) => error.includes("featureLookbackCandles is smaller than the maximum candidate longWindow")));
  assert.equal(modules.backtestConfigs.length, 0, "under-declared feature history is rejected before candidate evaluation");
});

test("Gauntlet work estimate bounds windows, candidates, lookback, markets, and bootstrap without changing alpha look count", () => {
  const request = baseRequest();
  const estimate = estimateGauntletWorkUnits(request);
  assert.ok(estimate.estimatedWorkUnits > 0);
  assert.equal(estimate.marketCount, 1);
  assert.equal(estimate.plannedWindowCount, 5);
  assert.equal(estimate.estimatedWorkUnits, 59_460, "test work includes every declared candidate");

  const expensive = baseRequest();
  expensive.candles = Array.from({ length: 100 }, (_, index) => ({
    market: "KRW-BTC", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
    open: 100 + index, high: 101 + index, low: 99 + index, close: 100 + index, volume: 1
  }));
  expensive.windows = { trainingCandles: 40, validationCandles: 6, testCandles: 6, stepCandles: 1 };
  expensive.parameterGrid = Array.from({ length: 12 }, (_, index) => ({ shortWindow: index + 2, longWindow: index + 20 }));
  expensive.gauntlet.declaredLookCount = 12;
  expensive.gauntlet.bootstrap.replicates = 100_000;
  const expensiveEstimate = estimateGauntletWorkUnits(expensive);
  assert.ok(expensiveEstimate.estimatedWorkUnits > 100_000_000);
  const modules = makeModules();
  const errors = validateRequest(expensive, modules);
  assert.ok(errors.some((error) => error.includes("estimated work exceeds the fixed budget")));
  const rejected = runWalkForwardRequest(expensive, { modules });
  assert.equal(rejected.status, "FAIL");
  assert.equal(modules.backtestConfigs.length, 0, "resource over-budget requests fail before any candidate execution");
  assert.ok(rejected.failures.some((error) => error.includes("estimated work exceeds the fixed budget")));
  assert.equal(expensive.gauntlet.declaredLookCount, 12, "resource caps do not rewrite the declared alpha look budget");
});

test("Gauntlet rejects an unsafe step size when the work estimate cannot be computed", () => {
  const request = baseRequest();
  request.id = "GAUNTLET-UNSAFE-STEP-SYNTHETIC";
  request.candles = Array.from({ length: 50_100 }, (_, index) => ({
    market: "KRW-BTC", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
    open: 100, high: 101, low: 99, close: 100 + index, volume: 1
  }));
  request.windows.stepCandles = Number.MAX_SAFE_INTEGER + 1;
  assert.equal(estimateGauntletWorkUnits(request), null);

  const modules = makeModules();
  const errors = validateRequest(request, modules);
  assert.ok(errors.some((error) => error.includes("cannot be safely estimated")));

  const result = runWalkForwardRequest(request, { modules });
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((failure) => failure.includes("cannot be safely estimated")));
  assert.equal(modules.backtestConfigs.length, 0, "unestimable requests fail before candidate execution");
});

test("uncomputable work-estimate inputs fail before candidate execution and verifier arithmetic", () => {
  const cases = [
    ["unsafe bootstrap replicate count", (request) => { request.gauntlet.bootstrap.replicates = Number.MAX_SAFE_INTEGER + 1; }],
    ["unsafe candidate work weight", (request) => {
      request.parameterGrid[0].shortWindow = Number.MAX_SAFE_INTEGER - 10;
      request.parameterGrid[0].longWindow = Number.MAX_SAFE_INTEGER - 9;
    }],
    ["non-array candidate grid", (request) => { request.parameterGrid = null; }]
  ];
  for (const [label, mutate] of cases) {
    const request = baseRequest();
    request.id = `GAUNTLET-UNCOMPUTABLE-${label.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "-")}`;
    mutate(request);
    assert.equal(estimateGauntletWorkUnits(request), null, label);
    assert.equal(independentlyEstimateComputeWork(request), null, `${label}: independent verifier must not throw or infer a bound`);

    const modules = makeModules();
    const result = runWalkForwardRequest(request, { modules });
    assert.equal(result.status, "FAIL", label);
    assert.equal(modules.backtestConfigs.length, 0, `${label}: no candidate executes`);
    const verification = verifyWalkForwardResult(request, result);
    assert.equal(verification.status, "FAIL", `${label}: malformed/unestimable request does not verify as PASS`);
    assert.match(verification.errors.join(" "), /safely estimated|compute work estimate mismatch/i, label);
  }
});

test("test-phase work for every candidate trips the fixed cap before any backtest", () => {
  const request = {
    ...baseRequest(),
    id: "GAUNTLET-TEST-WORK-BUDGET-SYNTHETIC",
    candles: Array.from({ length: 50_000 }, (_, index) => ({
      market: "KRW-BTC", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
      open: 100, high: 101, low: 99, close: 100 + index, volume: 1
    })),
    marketPanels: [{
      market: "KRW-ETH",
      candles: Array.from({ length: 50_000 }, (_, index) => ({
        market: "KRW-ETH", interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
        open: 200, high: 201, low: 199, close: 200 + index, volume: 1
      }))
    }],
    windows: { trainingCandles: 100, validationCandles: 0, testCandles: 49_000, stepCandles: 49_000 },
    parameterGrid: Array.from({ length: 12 }, (_, index) => ({ shortWindow: index + 1, longWindow: 99 }))
  };
  request.gauntlet.declaredLookCount = 12;
  request.gauntlet.untouchedOosCandles = 1;
  request.gauntlet.purgeCandles = 1;
  request.gauntlet.embargoCandles = 99;
  request.gauntlet.featureLookbackCandles = 99;
  request.gauntlet.forwardLabelCandles = 1;
  request.gauntlet.holdingCandles = 1;
  request.gauntlet.regimeLookbackCandles = 1;
  request.gauntlet.bootstrap.replicates = 199;

  const estimate = estimateGauntletWorkUnits(request);
  assert.equal(Buffer.byteLength(JSON.stringify(request), "utf8") < 16 * 1024 * 1024, true);
  assert.equal(estimate.plannedWindowCount, 1);
  assert.equal(estimate.estimatedWorkUnits, 124_337_916);
  assert.ok(estimate.estimatedWorkUnits > 100_000_000);

  const modules = makeModules();
  const result = runWalkForwardRequest(request, { modules });
  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((error) => error.includes("estimated work exceeds the fixed budget")));
  assert.equal(modules.backtestConfigs.length, 0, "the fixed work cap rejects before candidate execution");
});

test("main-thread callers cannot claim bounded-worker enforcement through an option flag", () => {
  const result = runWalkForwardRequest(baseRequest(), {
    modules: makeModules(),
    resourceBudget: { enforced: true, wallTimeMs: 1, cpuTimeMs: 1 }
  });
  assert.equal(result.gauntlet.computeBudget.status, "IN_PROCESS_LIMITS_NOT_ENFORCED");
  assert.ok(result.gauntlet.blockers.some((blocker) => blocker.startsWith("COMPUTE_BUDGET_NOT_ENFORCED:")));
});

function makeOpaqueOosCandle() {
  const opaque = {};
  for (const field of ["market", "interval", "openTime", "closeTime", "open", "high", "low", "close", "volume"]) {
    Object.defineProperty(opaque, field, { get() { throw new Error("reserved final OOS bytes were accessed"); }, enumerable: true });
  }
  return opaque;
}

function syntheticMarketCandles(market, closeAt) {
  return Array.from({ length: 60 }, (_, index) => {
    if (index >= 54) return makeOpaqueOosCandle();
    const close = closeAt(index);
    return {
      market, interval: "1m", openTime: index * 60_000, closeTime: (index + 1) * 60_000,
      open: close, high: close + 1, low: close - 1, close, volume: 1
    };
  });
}

test("Gauntlet pairs every candidate with an equal-initial-cash multi-market buy-and-hold basket", () => {
  const request = baseRequest();
  const alternateCandles = syntheticMarketCandles("KRW-ETH", (index) => 300 - index * 2);
  request.marketPanels = [{ market: "KRW-ETH", candles: alternateCandles }];
  request.execution.riskPolicy = { maxRealizedLoss: 100, maxOrderNotional: 1_000 };
  const modules = makeModules();

  const result = runWalkForwardRequest(request, { modules });
  assert.equal(result.status, "P1_CORE_INCOMPLETE", JSON.stringify(result.failures));
  assert.equal(result.gauntlet.marketCount, 2);
  assert.equal(result.gauntlet.actualBacktestExecutionCount, result.gauntlet.actualTrialCount * 2);
  assert.equal(result.gauntlet.declaredLookCount, request.gauntlet.declaredLookCount);
  assert.deepEqual(result.gauntlet.equalWeightBasket, {
    method: "EQUAL_INITIAL_CASH_BUY_AND_HOLD_NO_REBALANCE",
    marketCount: 2,
    markets: ["KRW-BTC", "KRW-ETH"],
    initialAllocationPerMarket: 5_000,
    missingMarketDataPolicy: "FAIL_CLOSED"
  });
  assert.ok(!result.gauntlet.blockers.some((blocker) => blocker.startsWith("SINGLE_MARKET_ONLY:")));
  assert.ok(modules.backtestConfigs.length > 0);
  assert.ok(modules.backtestConfigs.every((entry) => entry.initialCash === 5_000 && entry.orderQuantity === request.execution.orderQuantity && entry.maxRealizedLoss === 50 && entry.maxOrderNotional === 1_000));
  assert.deepEqual([...new Set(modules.backtestConfigs.map((entry) => entry.market))].sort(), ["KRW-BTC", "KRW-ETH"]);

  const firstWindow = result.windows[0];
  const { testStartIndex, testEndIndex } = firstWindow.boundaries;
  const buyHold = (candles) => candles.at(testEndIndex).close / (candles.at(testStartIndex).close * (1 + request.execution.feeRate)) - 1;
  const expectedPrimary = buyHold(request.candles);
  const expectedBasket = (expectedPrimary + buyHold(alternateCandles)) / 2;
  assert.ok(Math.abs(firstWindow.test.summary.benchmarkReturn - expectedBasket) < 1e-12);
  assert.ok(Math.abs(firstWindow.test.summary.primaryMarketBuyAndHoldReturn - expectedPrimary) < 1e-12);
  assert.ok(Math.abs(firstWindow.test.summary.equalWeightBasketReturn - expectedBasket) < 1e-12);
  assert.equal(result.gauntlet.baselines.buyAndHold[0], expectedBasket);
  assert.equal(result.gauntlet.baselines.equalWeightBasket[0], expectedBasket);
  assert.equal(result.benchmarks.equalWeightBasket.compoundedReturn, result.gauntlet.baselines.equalWeightBasket.reduce((product, value) => product * (1 + value), 1) - 1);
  assert.deepEqual(result.gauntlet.candidates[0].netRByMarket.map(({ market }) => market), ["KRW-BTC", "KRW-ETH"]);
  assert.ok(result.gauntlet.candidates[0].netRByMarket.every(({ completedEntryLotCount, netRMultiple }) => completedEntryLotCount === 0 && netRMultiple === null));
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));

  const tampered = structuredClone(result);
  tampered.windows[0].candidateTestEvaluations[0].summary.equalWeightBasketReturn += 0.01;
  tampered.windows[0].hashes.candidateTestResultsSha256 = canonicalHash(tampered.windows[0].candidateTestEvaluations);
  tampered.hashes.gauntletResultSha256 = canonicalHash(tampered.gauntlet);
  assert.equal(verifyWalkForwardResult(request, tampered).status, "FAIL");

  const alteredTopLevelBasket = structuredClone(result);
  alteredTopLevelBasket.benchmarks.equalWeightBasket.compoundedReturn += 0.01;
  assert.ok(verifyWalkForwardResult(request, alteredTopLevelBasket).errors.some((error) => error.includes("equalWeightBasket benchmark mismatch")));
});

test("multi-market Gauntlet rejects missing or time-misaligned market data before any backtest", () => {
  for (const invalid of ["missing", "misaligned"]) {
    const request = baseRequest();
    const candles = syntheticMarketCandles("KRW-ETH", (index) => 200 + index);
    if (invalid === "missing") candles.pop();
    else candles[10] = { ...candles[10], openTime: candles[10].openTime + 60_000 };
    request.marketPanels = [{ market: "KRW-ETH", candles }];
    const modules = makeModules();
    const result = runWalkForwardRequest(request, { modules });
    assert.equal(result.status, "FAIL");
    assert.equal(modules.backtestConfigs.length, 0);
    assert.ok(result.failures.some((failure) => invalid === "missing" ? failure.includes("candle count") : failure.includes("timestamps must exactly align")));
  }
});

test("multi-market Gauntlet rejects duplicate, unsorted, and oversized declared market sets", () => {
  const cases = [
    { panels: [{ market: "KRW-BTC", candles: [] }], reason: "duplicate market panel" },
    { panels: [{ market: "KRW-XRP", candles: [] }, { market: "KRW-ETH", candles: [] }], reason: "sorted by market" },
    { panels: Array.from({ length: 12 }, (_, index) => ({ market: `KRW-${String(index).padStart(2, "0")}`, candles: [] })), reason: "between 1 and 11" }
  ];
  for (const { panels, reason } of cases) {
    const request = baseRequest();
    request.marketPanels = panels;
    const modules = makeModules();
    const result = runWalkForwardRequest(request, { modules });
    assert.equal(result.status, "FAIL");
    assert.equal(modules.backtestConfigs.length, 0);
    assert.ok(result.failures.some((failure) => failure.includes(reason)));
  }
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
