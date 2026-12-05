"use strict";
/**
 * Deterministic Walk-Forward validation runner (WO-0027).
 *
 * SCOPE NOTE (read before touching this file): the literal WO-0027 spec asked for a
 * brand-new MarketCandle contract, a HistoricalDatasetDescriptor with separate
 * source/normalized SHA-256 hashes, and a purpose-built candle-native BacktestEngine.
 * None of that exists in this repository (verified by direct grep before starting this
 * work; WO-0023 through WO-0026 were never implemented under those names). Rather than
 * inventing a parallel, untested contract stack, this runner reuses the REAL, already
 * tested, deterministic production modules that exist today:
 *
 *   - apps/desktop/src/cloud/researchDataset.ts  (candle validation + single contentSha256)
 *   - apps/desktop/src/strategy/backtestEngine.ts   (runBacktest: real PaperBroker + StrategyEngine)
 *   - apps/desktop/src/strategy/strategyEngine.ts   (SmaCrossoverStrategy, configurable periods)
 *
 * Consequences that must be disclosed, not hidden:
 *   - There is a single dataset content hash, not a source/normalized pair.
 *   - runBacktest() uses close-only BacktestPoint values and schedules a signal formed
 *     from completed observation t for the next eligible observation's close, adjusted
 *     by spread/slippage. It does not model the next candle's open or intrabar OHLC stops.
 *     `execution.latencyCandles` is only accepted as 0 because this runner does not add
 *     any configurable delay beyond the production engine's next-observation execution.
 *   - Only rolling windows are supported (anchored is explicitly out of scope, matching
 *     the WO's own "초기 구현은 rolling window 하나만 지원" recommendation).
 *   - Only one selection metric (RETURN_OVER_DRAWDOWN) is implemented.
 *
 * This module never bypasses PaperBroker and never reimplements a mini broker: every
 * candidate is evaluated through the real runBacktest() function.
 */
const path = require("node:path");
const { canonicalHash } = require("./canonical-hash.js");
const {
  validateGauntletPolicy,
  buildProtectedWindowPlan,
  holmCorrection,
  blockSignRealityCheck,
  pairedReturnMetrics,
  bootstrapMeanInterval,
  classifyRegime,
  appendLedgerRecord
} = require("./walk-forward-gauntlet.js");

const MIN_CANDIDATES = 4;
const MAX_CANDIDATES = 12;
const VALIDATION_SHORTLIST_SIZE = 3;

function loadProductionModules(repositoryRoot) {
  const distRoot = path.join(repositoryRoot, "dist", "apps", "desktop", "src");
  return {
    researchDataset: require(path.join(distRoot, "cloud", "researchDataset.js")),
    backtestEngine: require(path.join(distRoot, "strategy", "backtestEngine.js")),
    strategyEngine: require(path.join(distRoot, "strategy", "strategyEngine.js"))
  };
}

function isPositiveInteger(value) { return Number.isInteger(value) && value > 0; }
function isNonNegativeInteger(value) { return Number.isInteger(value) && value >= 0; }

function validateRequest(request, modules) {
  const errors = [];
  if (request == null || typeof request !== "object") { errors.push("request must be an object"); return errors; }
  if (request.schemaVersion !== 1) errors.push(`unsupported schemaVersion: ${request.schemaVersion}`);
  if (typeof request.id !== "string" || request.id.length === 0) errors.push("request.id must be a non-empty string");
  if (typeof request.market !== "string" || request.market.length === 0) errors.push("request.market must be a non-empty string");

  if (!Array.isArray(request.candles) || request.candles.length === 0) {
    errors.push("request.candles must be a non-empty array");
  } else {
    const reserved = Number.isSafeInteger(request.gauntlet?.untouchedOosCandles) && request.gauntlet.untouchedOosCandles > 0 ? request.gauntlet.untouchedOosCandles : 0;
    const evaluationCandles = request.candles.slice(0, Math.max(0, request.candles.length - reserved));
    try { modules.researchDataset.validateResearchCandles(evaluationCandles, { allowMissing: false }); }
    catch (error) { errors.push(`candles failed validation: ${error instanceof Error ? error.message : String(error)}`); }
  }

  const windows = request.windows ?? {};
  if (!isPositiveInteger(windows.trainingCandles)) errors.push("windows.trainingCandles must be a positive integer");
  if (!isNonNegativeInteger(windows.validationCandles)) errors.push("windows.validationCandles must be a non-negative integer");
  if (!isPositiveInteger(windows.testCandles)) errors.push("windows.testCandles must be a positive integer");
  if (!isPositiveInteger(windows.stepCandles)) errors.push("windows.stepCandles must be a positive integer");
  if (isPositiveInteger(windows.stepCandles) && isPositiveInteger(windows.testCandles) && windows.stepCandles < windows.testCandles) {
    errors.push("windows.stepCandles must not be smaller than windows.testCandles (it would overlap test windows)");
  }

  const grid = request.parameterGrid;
  if (!Array.isArray(grid) || grid.length < MIN_CANDIDATES || grid.length > MAX_CANDIDATES) {
    errors.push(`parameterGrid must contain between ${MIN_CANDIDATES} and ${MAX_CANDIDATES} candidates`);
  } else {
    const seen = new Set();
    for (const candidate of grid) {
      if (!isPositiveInteger(candidate?.shortWindow)) { errors.push("every parameterGrid entry needs a positive integer shortWindow"); continue; }
      if (!isPositiveInteger(candidate?.longWindow) || candidate.longWindow <= candidate.shortWindow) { errors.push(`parameterGrid entry ${candidate.shortWindow}/${candidate.longWindow} must have longWindow > shortWindow`); continue; }
      if (isPositiveInteger(windows.trainingCandles) && candidate.longWindow >= windows.trainingCandles) errors.push(`parameterGrid entry ${candidate.shortWindow}/${candidate.longWindow}: longWindow must be smaller than windows.trainingCandles`);
      const key = `${candidate.shortWindow}/${candidate.longWindow}`;
      if (seen.has(key)) errors.push(`duplicate parameterGrid tuple: ${key}`);
      seen.add(key);
    }
  }

  if (request.selectionMetric !== "RETURN_OVER_DRAWDOWN") errors.push(`unsupported selectionMetric: ${request.selectionMetric} (only RETURN_OVER_DRAWDOWN is implemented)`);
  if (!isNonNegativeInteger(request.minimumTrades)) errors.push("request.minimumTrades must be a non-negative integer");

  const execution = request.execution ?? {};
  if (!Number.isFinite(execution.initialCash) || execution.initialCash <= 0) errors.push("execution.initialCash must be a positive finite number");
  if (!Number.isFinite(execution.feeRate) || execution.feeRate < 0) errors.push("execution.feeRate must be a non-negative finite number");
  if (execution.latencyCandles !== undefined && execution.latencyCandles !== 0) errors.push("execution.latencyCandles must be 0 (next-candle latency is not supported by the reused BacktestEngine; see file header)");
  const costs = execution.executionCosts ?? {};
  if (costs.spreadBps !== undefined && (!Number.isFinite(costs.spreadBps) || costs.spreadBps < 0)) errors.push("execution.executionCosts.spreadBps must be a non-negative finite number");
  if (costs.slippageBps !== undefined && (!Number.isFinite(costs.slippageBps) || costs.slippageBps < 0)) errors.push("execution.executionCosts.slippageBps must be a non-negative finite number");
  if (request.gauntlet !== undefined) errors.push(...validateGauntletPolicy(request.gauntlet, Array.isArray(request.parameterGrid) ? request.parameterGrid.length : 0, execution, windows));

  return errors;
}

function sortedGrid(grid) {
  return [...grid].sort((a, b) => a.shortWindow - b.shortWindow || a.longWindow - b.longWindow);
}

function buildWindowPlan(candles, windows, gauntletPolicy = null) {
  if (gauntletPolicy) {
    return buildProtectedWindowPlan(candles.length, windows, gauntletPolicy).map((boundary) => Object.freeze({
      ...boundary,
      trainingStartTime: candles[boundary.trainingStartIndex].openTime,
      trainingEndTime: candles[boundary.trainingEndIndex].closeTime,
      validationStartTime: boundary.validationStartIndex == null ? null : candles[boundary.validationStartIndex].openTime,
      validationEndTime: boundary.validationEndIndex == null ? null : candles[boundary.validationEndIndex].closeTime,
      testStartTime: candles[boundary.testStartIndex].openTime,
      testEndTime: candles[boundary.testEndIndex].closeTime
    }));
  }
  const { trainingCandles, validationCandles, testCandles, stepCandles } = windows;
  const plan = [];
  for (let index = 0, base = 0; ; index += 1, base += stepCandles) {
    const trainingStartIndex = base;
    const trainingEndIndex = trainingStartIndex + trainingCandles - 1;
    const hasValidation = validationCandles > 0;
    const validationStartIndex = hasValidation ? trainingEndIndex + 1 : null;
    const validationEndIndex = hasValidation ? validationStartIndex + validationCandles - 1 : null;
    const testStartIndex = hasValidation ? validationEndIndex + 1 : trainingEndIndex + 1;
    const testEndIndex = testStartIndex + testCandles - 1;
    if (testEndIndex >= candles.length) break;
    plan.push(Object.freeze({
      index,
      trainingStartIndex, trainingEndIndex,
      validationStartIndex, validationEndIndex,
      testStartIndex, testEndIndex,
      trainingStartTime: candles[trainingStartIndex].openTime,
      trainingEndTime: candles[trainingEndIndex].closeTime,
      validationStartTime: hasValidation ? candles[validationStartIndex].openTime : null,
      validationEndTime: hasValidation ? candles[validationEndIndex].closeTime : null,
      testStartTime: candles[testStartIndex].openTime,
      testEndTime: candles[testEndIndex].closeTime
    }));
  }
  return plan;
}

function computeScore(result) {
  const { totalReturn, maxDrawdown } = result.metrics;
  if (maxDrawdown === 0) return totalReturn;
  return totalReturn / Math.abs(maxDrawdown);
}

/** Fixed, documented, deterministic tie-break order (WO-0027 section G). */
function compareTieBreak(a, b) {
  if (a.result.metrics.maxDrawdown !== b.result.metrics.maxDrawdown) return a.result.metrics.maxDrawdown - b.result.metrics.maxDrawdown;
  const profitFactorA = a.result.performance.profitFactor ?? 0;
  const profitFactorB = b.result.performance.profitFactor ?? 0;
  if (profitFactorA !== profitFactorB) return profitFactorB - profitFactorA;
  if (a.result.metrics.turnover !== b.result.metrics.turnover) return a.result.metrics.turnover - b.result.metrics.turnover;
  if (a.param.longWindow !== b.param.longWindow) return b.param.longWindow - a.param.longWindow;
  if (a.param.shortWindow !== b.param.shortWindow) return a.param.shortWindow - b.param.shortWindow;
  return a.param.longWindow - b.param.longWindow;
}

function runCandidate(modules, points, param, execConfig) {
  const factory = () => new modules.strategyEngine.SmaCrossoverStrategy(param.shortWindow, param.longWindow);
  return modules.backtestEngine.runBacktest(points, factory, execConfig);
}

class CandidateTrialExecutionError extends Error {
  constructor(context, records) {
    super("CANDIDATE_EXECUTION_FAILED");
    this.name = "CandidateTrialExecutionError";
    this.context = context;
    this.trialRecords = records;
  }
}

function runCandidateAttempt(modules, points, param, execConfig, attemptContext) {
  if (!attemptContext) return runCandidate(modules, points, param, execConfig);

  const attemptIndex = attemptContext.records.length + 1;
  const payload = {
    recordType: "GAUNTLET_CANDIDATE_TRIAL",
    requestId: attemptContext.requestId,
    requestSha256: attemptContext.requestSha256,
    datasetContentSha256: attemptContext.datasetContentSha256,
    attemptIndex,
    stage: attemptContext.stage,
    windowIndex: attemptContext.windowIndex,
    candidateKey: `${param.shortWindow}/${param.longWindow}`
  };
  let result;
  try {
    result = runCandidate(modules, points, param, execConfig);
  } catch {
    const failedPayload = { ...payload, outcome: "FAILED", failureCode: "CANDIDATE_EXECUTION_FAILED" };
    attemptContext.record(failedPayload);
    throw new CandidateTrialExecutionError({
      stage: payload.stage,
      windowIndex: payload.windowIndex,
      candidateKey: payload.candidateKey,
      failureCode: failedPayload.failureCode,
      attemptIndex
    }, attemptContext.records);
  }
  attemptContext.record({ ...payload, outcome: "SUCCEEDED" });
  return result;
}

function evaluateCandidates(modules, grid, points, execConfig, minimumTrades, attemptContextFor = null) {
  return grid.map((param) => {
    const attemptContext = attemptContextFor?.("TRAIN", param) ?? null;
    const result = runCandidateAttempt(modules, points, param, execConfig, attemptContext);
    const eligible = result.performance.trades >= minimumTrades;
    return { param, result, eligible, score: eligible ? computeScore(result) : null };
  });
}

function selectCandidate(evaluatedTraining, validationPoints, modules, execConfig, attemptContextFor = null) {
  const eligible = evaluatedTraining.filter((c) => c.eligible);
  if (eligible.length === 0) return { error: "ALL_CANDIDATES_INVALID" };

  const rankedByTraining = [...eligible].sort((a, b) => (b.score - a.score) || compareTieBreak(a, b));

  if (!validationPoints) {
    const winner = rankedByTraining[0];
    return { selected: winner.param, trainResult: winner.result, validationResult: null, selectionReason: "highest eligible train-only RETURN_OVER_DRAWDOWN score (no validation window configured)" };
  }

  const shortlist = rankedByTraining.slice(0, Math.min(VALIDATION_SHORTLIST_SIZE, rankedByTraining.length));
  const withValidation = shortlist.map((candidate) => {
    const attemptContext = attemptContextFor?.("VALIDATION", candidate.param) ?? null;
    const validationResult = runCandidateAttempt(modules, validationPoints, candidate.param, execConfig, attemptContext);
    return { ...candidate, validationResult, validationScore: computeScore(validationResult) };
  });
  withValidation.sort((a, b) => (b.validationScore - a.validationScore) || compareTieBreak(
    { param: a.param, result: a.validationResult },
    { param: b.param, result: b.validationResult }
  ));
  const winner = withValidation[0];
  return { selected: winner.param, trainResult: winner.result, validationResult: winner.validationResult, selectionReason: `best validation RETURN_OVER_DRAWDOWN score among top ${shortlist.length} training-ranked candidates` };
}

function summarize(result) {
  return {
    totalReturn: result.metrics.totalReturn,
    maxDrawdown: result.metrics.maxDrawdown,
    profitFactor: result.performance.profitFactor ?? null,
    expectancy: result.performance.expectancy ?? null,
    winRate: result.performance.winRate ?? null,
    netProfit: result.performance.netProfit ?? null,
    netWinningProfit: result.performance.netWinningProfit ?? null,
    netLosingLoss: result.performance.netLosingLoss ?? null,
    tradeCount: result.performance.trades,
    turnover: result.metrics.turnover,
    marketExposure: result.performance.exposure ?? null,
    fees: result.metrics.feesPaid,
    totalTradingCost: result.metrics.totalTradingCost ?? result.metrics.feesPaid,
    benchmarkReturn: result.benchmark.buyAndHoldReturn,
    benchmarkExcessReturn: result.benchmark.outperformance,
    initialEquity: result.metrics.initialEquity,
    finalEquity: result.metrics.finalEquity,
    netRMultiple: null,
    netRMultipleUnavailableReason: "the serialized Gauntlet request has no approved risk-layer initial-risk provider; per-trade net R remains unavailable"
  };
}

function computeMaxDrawdownFromCurve(curve) {
  let peak = curve[0]?.equity ?? 0;
  let maxDrawdown = 0;
  for (const point of curve) {
    peak = Math.max(peak, point.equity);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - point.equity) / peak);
  }
  return maxDrawdown;
}

function compoundedSequence(returns) {
  let multiplier = 1;
  for (const value of returns) multiplier *= (1 + value);
  return multiplier - 1;
}

function buildAggregate(windowResults, initialCash) {
  const passed = windowResults.filter((w) => w.status === "PASS" || w.status === "EVALUATED");
  const testReturns = passed.map((w) => w.test.summary.totalReturn);
  const profitable = testReturns.filter((r) => r > 0).length;
  const losing = testReturns.filter((r) => r < 0).length;
  const noTrade = passed.filter((w) => w.test.summary.tradeCount === 0).length;

  let base = initialCash;
  const sequentialCurve = [];
  for (const window of passed) {
    const curve = window.test.equityCurve;
    const windowInitial = window.test.summary.initialEquity;
    for (const point of curve) sequentialCurve.push({ timestamp: point.timestamp, equity: base * (point.equity / windowInitial) });
    base *= (1 + window.test.summary.totalReturn);
  }
  const aggregateMaxDrawdown = sequentialCurve.length ? computeMaxDrawdownFromCurve(sequentialCurve) : 0;

  const sorted = [...testReturns].sort((a, b) => a - b);
  const median = sorted.length === 0 ? 0 : sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const average = sorted.length === 0 ? 0 : sorted.reduce((sum, v) => sum + v, 0) / sorted.length;

  let parameterSwitchCount = 0;
  for (let index = 1; index < passed.length; index += 1) {
    const previous = passed[index - 1].selectedParameter;
    const current = passed[index].selectedParameter;
    if (previous.shortWindow !== current.shortWindow || previous.longWindow !== current.longWindow) parameterSwitchCount += 1;
  }

  const selectionCounts = new Map();
  for (const window of passed) {
    const key = `${window.selectedParameter.shortWindow}/${window.selectedParameter.longWindow}`;
    selectionCounts.set(key, (selectionCounts.get(key) ?? 0) + 1);
  }
  let mostSelected = null;
  let mostSelectedCount = -1;
  for (const [key, count] of selectionCounts) { if (count > mostSelectedCount) { mostSelected = key; mostSelectedCount = count; } }
  let longestStreak = 0;
  let currentStreak = 0;
  for (let index = 0; index < passed.length; index += 1) {
    if (index === 0 || (passed[index - 1].selectedParameter.shortWindow === passed[index].selectedParameter.shortWindow && passed[index - 1].selectedParameter.longWindow === passed[index].selectedParameter.longWindow)) currentStreak += 1;
    else currentStreak = 1;
    longestStreak = Math.max(longestStreak, currentStreak);
  }

  const degradations = passed.map((window) => {
    const trainingReturn = window.training.summary.totalReturn;
    const validationReturn = window.validation ? window.validation.summary.totalReturn : null;
    const testReturn = window.test.summary.totalReturn;
    return {
      trainingToValidation: validationReturn == null ? null : trainingReturn - validationReturn,
      validationToTest: validationReturn == null ? null : validationReturn - testReturn,
      trainingToTest: trainingReturn - testReturn,
      trainingPositiveTestNegative: trainingReturn > 0 && testReturn < 0,
      validationTestReversal: validationReturn != null && ((validationReturn > 0 && testReturn < 0) || (validationReturn < 0 && testReturn > 0))
    };
  });

  return {
    windowCount: windowResults.length,
    passedWindowCount: passed.length,
    profitableTestWindows: profitable,
    losingTestWindows: losing,
    noTradeTestWindows: noTrade,
    positiveReturnRatio: passed.length === 0 ? 0 : profitable / passed.length,
    compoundedOosReturn: compoundedSequence(testReturns),
    aggregateMaxDrawdown,
    averageTestReturn: average,
    medianTestReturn: median,
    worstTestReturn: sorted.length ? sorted[0] : 0,
    bestTestReturn: sorted.length ? sorted[sorted.length - 1] : 0,
    totalTrades: passed.reduce((sum, w) => sum + w.test.summary.tradeCount, 0),
    totalFees: passed.reduce((sum, w) => sum + w.test.summary.fees, 0),
    averageProfitFactor: (() => {
      const values = passed.map((w) => w.test.summary.profitFactor).filter((v) => v != null);
      return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
    })(),
    parameterStability: {
      mostSelectedParameter: mostSelected,
      mostSelectedCount,
      uniqueParameterCount: selectionCounts.size,
      parameterSwitchCount,
      longestConsecutiveRepeat: longestStreak
    },
    degradation: {
      perWindow: degradations,
      trainingPositiveTestNegativeCount: degradations.filter((d) => d.trainingPositiveTestNegative).length,
      validationTestReversalCount: degradations.filter((d) => d.validationTestReversal).length
    }
  };
}

function buildWarnings(aggregate, _windowResults) {
  const warnings = [];
  const passedCount = aggregate.passedWindowCount;
  if (passedCount >= 2 && aggregate.degradation.trainingPositiveTestNegativeCount / passedCount >= 0.5) warnings.push("TRAINING_POSITIVE_TEST_NEGATIVE_REPEATED");
  if (passedCount > 1 && aggregate.parameterStability.parameterSwitchCount / (passedCount - 1) >= 0.5) warnings.push("FREQUENT_PARAMETER_SWITCHING");
  if (aggregate.totalTrades < passedCount) warnings.push("LOW_TRADE_COUNT");
  if (passedCount >= 2 && aggregate.degradation.validationTestReversalCount / passedCount >= 0.5) warnings.push("VALIDATION_TEST_DIRECTION_REVERSAL");
  return warnings;
}

function buildGauntletAssessment(grid, outcomes, baselines, regimes, policy, initialCash, options = {}) {
  const keyFor = (candidate) => candidate.candidateKey ?? `${candidate.shortWindow}/${candidate.longWindow}`;
  const keys = grid.map(keyFor);
  const matrix = Object.fromEntries(keys.map((key) => [key, outcomes.get(key).map((result) => result.metrics.totalReturn)]));
  const bootstrap = { ...policy.bootstrap };
  const baselineSeries = {
    cash: baselines.cash,
    buyAndHold: baselines.buyAndHold,
    equalWeightBasket: baselines.equalWeightBasket
  };
  const excessByCandidate = Object.fromEntries(keys.map((key) => [key, Object.fromEntries(
    Object.entries(baselineSeries).map(([name, series]) => [name, matrix[key].map((value, index) => value - series[index])])
  )]));
  // Treat a candidate as a survivor only if it clears every declared baseline.
  // The max p-value is the intersection-union test; Holm then controls the
  // declared candidate family without choosing the most favorable benchmark.
  const individualPValues = keys.map((key) => Math.max(...Object.values(excessByCandidate[key]).map((returns) =>
    blockSignRealityCheck({ [key]: returns }, bootstrap).pValue)));
  const corrected = holmCorrection(individualPValues, policy.declaredLookCount, policy.alpha);
  const comparisonFamily = Object.fromEntries(keys.flatMap((key) => Object.entries(excessByCandidate[key]).map(([name, returns]) => [`${key}::${name}`, returns])));
  const realityCheck = blockSignRealityCheck(comparisonFamily, bootstrap);
  const candidateSummaries = keys.map((key, index) => {
    const candidateReturns = matrix[key];
    const metrics = Object.fromEntries(Object.entries(baselineSeries).map(([name, series]) => [name, pairedReturnMetrics(candidateReturns, series, initialCash)]));
    const windowResults = outcomes.get(key);
    const tradeCount = windowResults.reduce((sum, item) => sum + item.performance.trades, 0);
    const netWinningProfit = windowResults.reduce((sum, item) => sum + (item.performance.netWinningProfit ?? 0), 0);
    const netLosingLoss = windowResults.reduce((sum, item) => sum + (item.performance.netLosingLoss ?? 0), 0);
    const netProfit = windowResults.reduce((sum, item) => sum + (item.performance.netProfit ?? 0), 0);
    const regimeMetrics = {};
    for (const label of ["UP", "DOWN", "SIDEWAYS"]) {
      const indexes = regimes.map((entry, i) => entry.label === label ? i : -1).filter((i) => i >= 0);
      if (indexes.length === 0) { regimeMetrics[label] = { foldCount: 0, status: "NO_OBSERVATIONS" }; continue; }
      const selectedReturns = indexes.map((i) => candidateReturns[i]);
      const selectedBaseline = indexes.map((i) => baselineSeries.buyAndHold[i]);
      regimeMetrics[label] = { foldCount: indexes.length, ...pairedReturnMetrics(selectedReturns, selectedBaseline, initialCash) };
    }
    return {
      key,
      returnsByFold: candidateReturns,
      tradeCount,
      winRateByTrade: windowResults.reduce((sum, item) => sum + (item.performance.winRate ?? 0) * item.performance.trades, 0) / Math.max(1, tradeCount),
      expectancyPerTrade: tradeCount ? netProfit / tradeCount : null,
      profitFactorByTrade: netLosingLoss > 0 ? netWinningProfit / netLosingLoss : netWinningProfit > 0 ? null : 0,
      totalNetProfit: netProfit,
      totalTradingCost: windowResults.reduce((sum, item) => sum + (item.metrics.totalTradingCost ?? item.metrics.feesPaid ?? 0), 0),
      turnover: windowResults.reduce((sum, item) => sum + (item.metrics.turnover ?? 0), 0),
      averageMarketExposure: windowResults.reduce((sum, item) => sum + (item.performance.exposure ?? 0), 0) / Math.max(1, windowResults.length),
      netRMultiple: null,
      netRMultipleUnavailableReason: "the serialized Gauntlet request has no approved risk-layer initial-risk provider; per-trade net R remains unavailable",
      meanReturnConfidenceInterval: bootstrapMeanInterval(candidateReturns, { replicates: policy.bootstrap.replicates, seed: (policy.bootstrap.seed + index + 17) >>> 0 }),
      regimeMetrics,
      metricsVsBaselines: metrics,
      excessReturnsByBaseline: excessByCandidate[key],
      pValue: corrected[index].pValue,
      holmAdjustedPValue: corrected[index].adjustedPValue,
      decision: "NOT_ELIGIBLE_P1_CORE_INCOMPLETE"
    };
  });
  const ledgerRecords = candidateSummaries.reduce((records, candidate) => appendLedgerRecord(records, {
    recordType: "GAUNTLET_EXPLORATION_LOOK",
    lookId: candidate.key,
    returnsByFold: candidate.returnsByFold,
    excessReturnsByBaseline: candidate.excessReturnsByBaseline,
    pValue: candidate.pValue,
    holmAdjustedPValue: candidate.holmAdjustedPValue,
    decision: candidate.decision
  }), []);
  const trialRecords = options.trialRecords;
  return {
    stage: "EXPLORATION",
    completionStatus: "P1_CORE_INCOMPLETE",
    decisionAuthority: "NONE",
    alpha: policy.alpha,
    multipleTesting: policy.multipleTesting,
    declaredLookCount: policy.declaredLookCount,
    actualLookCount: keys.length,
    candidateFoldEvaluationCount: keys.length * baselines.cash.length,
    actualTrialCount: Array.isArray(trialRecords) ? trialRecords.length : null,
    trialLedger: Array.isArray(trialRecords) ? {
      records: trialRecords,
      recordCount: trialRecords.length,
      tailHash: trialRecords.at(-1)?.hash ?? "0".repeat(64)
    } : null,
    dataSnoopingControl: realityCheck,
    baselines: baselineSeries,
    candidates: candidateSummaries,
    regimeRule: { type: "FIXED_LOOKBACK_RETURN_THRESHOLD", lookbackCandles: policy.regimeLookbackCandles, threshold: policy.regimeThreshold, labels: regimes.map((entry) => entry.label) },
    ledger: { records: ledgerRecords, recordCount: ledgerRecords.length, tailHash: ledgerRecords.at(-1)?.hash ?? "0".repeat(64) },
    blockers: [
      "NET_R_MULTIPLE_UNAVAILABLE: the serialized Gauntlet request has no approved risk-layer initial-risk provider; per-trade net R remains unavailable",
      "SINGLE_MARKET_ONLY: equalWeightBasket is identical to buyAndHold for this runner; cross-market portfolio fills are not implemented",
      "CLOSE_ONLY_BACKTEST: the same-bar stop/target adverse helper is tested as a contract but this reused runner has no OHLC stop/target execution path",
      "COMPUTE_BUDGET_NOT_ENFORCED: this runner records candidate/fold evaluations but has no CPU-time, memory, or per-arm budget limiter",
      "TERMINAL_HOLDOUT_AUDIT_PENDING: this Stage 1 core reserves and avoids the final tail but does not implement the separate frozen-finalist, one-time terminal-audit protocol",
      ...(options.additionalBlockers ?? [])
    ],
    disclaimer: "Exploratory selection aid only. This result is not confirmation, alpha admission, PASS, or trading authority."
  };
}

function runWalkForwardRequestImpl(request, options = {}) {
  const repositoryRoot = options.repositoryRoot || path.resolve(__dirname, "..", "..");
  const modules = options.modules || loadProductionModules(repositoryRoot);

  const requestErrors = validateRequest(request, modules);
  if (requestErrors.length > 0) {
    return { schemaVersion: 1, requestId: request && request.id, status: "FAIL", windows: [], aggregate: null, benchmarks: null, warnings: [], failures: requestErrors, hashes: null };
  }

  const reservedOosCount = request.gauntlet?.untouchedOosCandles ?? 0;
  // Keep the final tail opaque: only its count and the start index are used.
  const candles = request.gauntlet
    ? request.candles.slice(0, request.candles.length - reservedOosCount)
    : request.candles;
  const grid = sortedGrid(request.parameterGrid);
  const plan = buildWindowPlan(request.gauntlet ? request.candles : candles, request.windows, request.gauntlet ?? null);
  if (plan.length === 0) {
    return { schemaVersion: 1, requestId: request.id, status: "FAIL", windows: [], aggregate: null, benchmarks: null, warnings: [], failures: ["no complete window can be built from the supplied candles and window plan"], hashes: null };
  }

  const points = modules.researchDataset.candlesToBacktestPoints(candles);
  const execConfig = {
    market: request.market,
    initialCash: request.execution.initialCash,
    feeRate: request.execution.feeRate,
    orderQuantity: request.execution.orderQuantity,
    riskPolicy: request.execution.riskPolicy,
    executionCosts: { spreadBps: request.execution.executionCosts?.spreadBps ?? 0, slippageBps: request.execution.executionCosts?.slippageBps ?? 0 }
  };

  const gauntletDatasetContentSha256 = request.gauntlet
    ? modules.researchDataset.calculateCandleSha256(candles)
    : null;
  const gauntletRequestSha256 = request.gauntlet
    ? canonicalHash({
      ...request,
      candles: {
        evaluatedCount: candles.length,
        evaluatedSha256: gauntletDatasetContentSha256,
        reservedOosCount: reservedOosCount
      }
    })
    : null;
  const trialState = { records: [] };
  const attemptContextFor = (stage, windowIndex) => request.gauntlet ? ({
    requestId: request.id,
    requestSha256: gauntletRequestSha256,
    datasetContentSha256: gauntletDatasetContentSha256,
    stage,
    windowIndex,
    get records() { return trialState.records; },
    record(payload) {
      trialState.records = appendLedgerRecord(trialState.records, payload);
      options.onTrialRecord?.(payload);
    }
  }) : null;

  const failures = [];
  const windowResults = [];
  const gauntletOutcomes = request.gauntlet ? new Map(grid.map((param) => [`${param.shortWindow}/${param.longWindow}`, []])) : null;
  const gauntletBaselines = request.gauntlet ? { cash: [], buyAndHold: [], equalWeightBasket: [] } : null;
  const gauntletRegimes = request.gauntlet ? [] : null;

  for (const boundary of plan) {
    const trainPoints = points.slice(boundary.trainingStartIndex, boundary.trainingEndIndex + 1);
    const validationPoints = boundary.validationStartIndex == null ? null : points.slice(boundary.validationStartIndex, boundary.validationEndIndex + 1);
    const testPoints = points.slice(boundary.testStartIndex, boundary.testEndIndex + 1);

    const evaluatedTraining = evaluateCandidates(
      modules,
      grid,
      trainPoints,
      execConfig,
      request.minimumTrades,
      request.gauntlet ? (stage) => attemptContextFor(stage, boundary.index) : null
    );
    const selection = selectCandidate(
      evaluatedTraining,
      validationPoints,
      modules,
      execConfig,
      request.gauntlet ? (stage) => attemptContextFor(stage, boundary.index) : null
    );

    // Every declared candidate is measured on the same outer test folds. These
    // returns are collected only for the corrected Stage 1 report and never feed
    // back into training, validation, or the selected parameter.
    const testCandidateRuns = request.gauntlet
      ? grid.map((param) => ({
        param,
        result: runCandidateAttempt(modules, testPoints, param, execConfig, attemptContextFor("TEST", boundary.index, param))
      }))
      : null;
    const candidateTestEvaluations = testCandidateRuns?.map(({ param, result }) => ({ shortWindow: param.shortWindow, longWindow: param.longWindow, summary: summarize(result) })) ?? null;
    if (testCandidateRuns) {
      for (const { param, result } of testCandidateRuns) gauntletOutcomes.get(`${param.shortWindow}/${param.longWindow}`).push(result);
      gauntletRegimes.push(classifyRegime(testPoints, request.gauntlet.regimeLookbackCandles, request.gauntlet.regimeThreshold));
      const benchmark = testCandidateRuns[0]?.result.benchmark.buyAndHoldReturn ?? 0;
      gauntletBaselines.cash.push(0);
      gauntletBaselines.buyAndHold.push(benchmark);
      // The current shared runner is single-market. Its equal-weight basket
      // baseline is therefore exactly the same one-market buy-and-hold series.
      gauntletBaselines.equalWeightBasket.push(benchmark);
    }

    if (selection.error) {
      failures.push(`window ${boundary.index}: ${selection.error}`);
      const failedWindow = { index: boundary.index, boundaries: boundary, status: "FAIL", failureReason: selection.error, candidateEvaluations: evaluatedTraining.map((c) => ({ shortWindow: c.param.shortWindow, longWindow: c.param.longWindow, eligible: c.eligible, score: c.score, trades: c.result.performance.trades })), ...(candidateTestEvaluations ? { candidateTestEvaluations } : {}) };
      if (candidateTestEvaluations) failedWindow.hashes = { candidateTestResultsSha256: canonicalHash(candidateTestEvaluations) };
      windowResults.push(failedWindow);
      continue;
    }

    const selectedTest = request.gauntlet ? testCandidateRuns.find(({ param }) => param.shortWindow === selection.selected.shortWindow && param.longWindow === selection.selected.longWindow)?.result : null;
    const testResult = selectedTest || runCandidate(modules, testPoints, selection.selected, execConfig);
    const windowResult = {
      index: boundary.index,
      boundaries: boundary,
      candidateEvaluations: evaluatedTraining.map((c) => ({ shortWindow: c.param.shortWindow, longWindow: c.param.longWindow, eligible: c.eligible, score: c.score, trades: c.result.performance.trades })),
      selectedParameter: selection.selected,
      selectionReason: selection.selectionReason,
      training: { summary: summarize(selection.trainResult) },
      validation: selection.validationResult ? { summary: summarize(selection.validationResult) } : null,
      test: { summary: summarize(testResult), equityCurve: testResult.equityCurve },
      ...(candidateTestEvaluations ? { candidateTestEvaluations } : {}),
      status: request.gauntlet ? "EVALUATED" : "PASS"
    };
    windowResult.hashes = {
      trainingResultSha256: canonicalHash(windowResult.training.summary),
      validationResultSha256: windowResult.validation ? canonicalHash(windowResult.validation.summary) : null,
      testResultSha256: canonicalHash(windowResult.test.summary)
    };
    if (candidateTestEvaluations) windowResult.hashes.candidateTestResultsSha256 = canonicalHash(candidateTestEvaluations);
    windowResults.push(windowResult);
  }

  const overallStatus = failures.length === 0 ? "PASS" : "FAIL";
  const aggregate = buildAggregate(windowResults, request.execution.initialCash);
  const warnings = buildWarnings(aggregate, windowResults);
  const gauntletAssessment = request.gauntlet
    ? buildGauntletAssessment(grid, gauntletOutcomes, gauntletBaselines, gauntletRegimes, request.gauntlet, request.execution.initialCash, { trialRecords: trialState.records })
    : null;

  // Benchmarks: CASH is trivially flat; BUY_AND_HOLD is compounded from each PASSed
  // test window's own benchmark field (already computed by the real BacktestEngine
  // under identical dataset/cost/window boundaries); FIXED_PARAMETER_5_20 re-runs the
  // production default on the exact same test windows with no re-selection.
  const passedWindows = windowResults.filter((w) => w.status === "PASS" || w.status === "EVALUATED");
  const buyAndHoldCompounded = compoundedSequence(passedWindows.map((w) => w.test.summary.benchmarkReturn));
  // The legacy fixed 5x20 comparator is omitted from a Gauntlet family: if it were
  // retained as an uncorrected extra candidate it would be an undeclared look.
  const fixedParam = request.gauntlet ? null : { shortWindow: 5, longWindow: 20 };
  const fixedResults = fixedParam ? plan.map((boundary) => runCandidate(modules, points.slice(boundary.testStartIndex, boundary.testEndIndex + 1), fixedParam, execConfig)) : [];
  const fixedCompounded = compoundedSequence(fixedResults.map((r) => r.metrics.totalReturn));

  const windowsForHash = windowResults.map((w) => ({ index: w.index, boundaries: w.boundaries }));
  const result = {
    schemaVersion: 1,
    requestId: request.id,
    status: request.gauntlet && overallStatus === "PASS" ? "P1_CORE_INCOMPLETE" : overallStatus,
    dataset: { market: request.market, candleCount: candles.length, datasetContentSha256: gauntletDatasetContentSha256 ?? modules.researchDataset.calculateCandleSha256(candles) },
    windowPlan: { trainingCandles: request.windows.trainingCandles, validationCandles: request.windows.validationCandles, testCandles: request.windows.testCandles, stepCandles: request.windows.stepCandles, totalWindows: plan.length, incompleteFinalWindowPolicy: "EXCLUDED", ...(request.gauntlet ? { purgeCandles: request.gauntlet.purgeCandles, embargoCandles: request.gauntlet.embargoCandles, untouchedOosCandles: reservedOosCount, reservedOosStartIndex: request.candles.length - reservedOosCount } : {}) },
    parameterGrid: grid,
    selectionMetric: request.selectionMetric,
    minimumTrades: request.minimumTrades,
    windows: windowResults,
    aggregate,
    benchmarks: {
      cash: { compoundedReturn: 0 },
      buyAndHold: { compoundedReturn: buyAndHoldCompounded },
      ...(request.gauntlet ? {} : { fixedParameter5x20: { compoundedReturn: fixedCompounded, vsSelected: aggregate.compoundedOosReturn - fixedCompounded } })
    },
    warnings,
    failures,
    ...(request.gauntlet ? { stage: "EXPLORATION", promotionDecision: "NOT_ELIGIBLE", gauntlet: gauntletAssessment, untouchedOos: { startIndex: request.candles.length - reservedOosCount, candleCount: reservedOosCount, accessed: false } } : {})
  };
  result.hashes = {
    requestSha256: request.gauntlet
      ? gauntletRequestSha256
      : canonicalHash(request),
    datasetContentSha256: result.dataset.datasetContentSha256,
    windowPlanSha256: canonicalHash(windowsForHash),
    candidateGridSha256: canonicalHash(grid),
    aggregateResultSha256: canonicalHash(aggregate),
    ...(request.gauntlet ? { gauntletResultSha256: canonicalHash(gauntletAssessment) } : {})
  };
  return result;
}

function buildCandidateTrialFailureResult(request, modules, error) {
  const reservedOosCount = request.gauntlet.untouchedOosCandles;
  const candles = request.candles.slice(0, request.candles.length - reservedOosCount);
  const datasetContentSha256 = modules.researchDataset.calculateCandleSha256(candles);
  const requestSha256 = canonicalHash({
    ...request,
    candles: { evaluatedCount: candles.length, evaluatedSha256: datasetContentSha256, reservedOosCount }
  });
  const trialRecords = error.trialRecords;
  const failedTrial = error.context;
  const assessment = {
    stage: "EXPLORATION",
    completionStatus: "P1_CORE_INCOMPLETE",
    decisionAuthority: "NONE",
    declaredLookCount: request.gauntlet.declaredLookCount,
    actualLookCount: 0,
    actualTrialCount: trialRecords.length,
    failedTrialCount: 1,
    failedTrials: [failedTrial],
    candidates: [],
    ledger: { records: [], recordCount: 0, tailHash: "0".repeat(64) },
    trialLedger: {
      records: trialRecords,
      recordCount: trialRecords.length,
      tailHash: trialRecords.at(-1)?.hash ?? "0".repeat(64)
    },
    blockers: [
      "NET_R_MULTIPLE_UNAVAILABLE: the serialized Gauntlet request has no approved risk-layer initial-risk provider; per-trade net R remains unavailable",
      "SINGLE_MARKET_ONLY: equalWeightBasket is identical to buyAndHold for this runner; cross-market portfolio fills are not implemented",
      "CLOSE_ONLY_BACKTEST: the same-bar stop/target adverse helper is tested as a contract but this reused runner has no OHLC stop/target execution path",
      "COMPUTE_BUDGET_NOT_ENFORCED: this runner records candidate/fold evaluations but has no CPU-time, memory, or per-arm budget limiter",
      "TERMINAL_HOLDOUT_AUDIT_PENDING: this Stage 1 core reserves and avoids the final tail but does not implement the separate frozen-finalist, one-time terminal-audit protocol",
      "CANDIDATE_TRIAL_FAILED: the run stopped at the first failed candidate attempt and no candidate can be considered eligible"
    ],
    disclaimer: "Exploratory selection aid only. This result is not confirmation, alpha admission, PASS, or trading authority."
  };
  const result = {
    schemaVersion: 1,
    requestId: request.id,
    status: "FAIL",
    failureKind: "CANDIDATE_TRIAL_FAILED",
    stage: "EXPLORATION",
    promotionDecision: "NOT_ELIGIBLE",
    dataset: { market: request.market, candleCount: candles.length, datasetContentSha256 },
    windowPlan: {
      trainingCandles: request.windows.trainingCandles,
      validationCandles: request.windows.validationCandles,
      testCandles: request.windows.testCandles,
      stepCandles: request.windows.stepCandles,
      purgeCandles: request.gauntlet.purgeCandles,
      embargoCandles: request.gauntlet.embargoCandles,
      untouchedOosCandles: reservedOosCount,
      reservedOosStartIndex: candles.length,
      totalWindows: buildProtectedWindowPlan(request.candles.length, request.windows, request.gauntlet).length
    },
    windows: [],
    aggregate: null,
    benchmarks: null,
    warnings: [],
    failures: ["candidate execution failed; see the sanitized failed-trial ledger record"],
    gauntlet: assessment,
    untouchedOos: { startIndex: request.candles.length - reservedOosCount, candleCount: reservedOosCount, accessed: false },
    hashes: {
      requestSha256,
      datasetContentSha256,
      gauntletResultSha256: canonicalHash(assessment)
    }
  };
  return result;
}

function runWalkForwardRequest(request, options = {}) {
  const repositoryRoot = options.repositoryRoot || path.resolve(__dirname, "..", "..");
  const modules = options.modules || loadProductionModules(repositoryRoot);
  try {
    return runWalkForwardRequestImpl(request, { ...options, repositoryRoot, modules });
  } catch (error) {
    if (request?.gauntlet && error instanceof CandidateTrialExecutionError) {
      return buildCandidateTrialFailureResult(request, modules, error);
    }
    throw error;
  }
}

module.exports = { runWalkForwardRequest, validateRequest, buildWindowPlan, sortedGrid, computeScore, compareTieBreak, compoundedSequence, computeMaxDrawdownFromCurve, buildGauntletAssessment };
