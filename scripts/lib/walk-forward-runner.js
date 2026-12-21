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
 *   - runBacktest() forms a signal from completed observation t and executes it when
 *     the next observation arrives, at that observation's close adjusted by spread/slippage.
 *     BacktestPoint has closes only, so this is next-observation-close execution, not
 *     next-open, queue-position, or observed-liquidity simulation. A request may pass
 *     a declared `maxFillRatio` to the existing PaperBroker; the cap is deterministic,
 *     the unfilled remainder is canceled without retry, and it is not an observed fill
 *     probability. `execution.latencyCandles` must remain 0 because the reused engine
 *     has a fixed one-observation delay; extra delay values are unsupported.
 *   - Only rolling windows are supported (anchored is explicitly out of scope, matching
 *     the WO's own "초기 구현은 rolling window 하나만 지원" recommendation).
 *   - Only one selection metric (RETURN_OVER_DRAWDOWN) is implemented.
 *
 * This module never bypasses PaperBroker and never reimplements a mini broker: every
 * candidate is evaluated through the real runBacktest() function.
 */
const path = require("node:path");
const { canonicalHash } = require("./canonical-hash.js");
const { buildCandidateOosReturnMatrix, buildSearchAdjustment } = require("./alpha-gauntlet-search-adjustment.js");
const { getVerifiedFamilywiseLookCounts } = require("./alpha-gauntlet-verified-look-counts.js");

const MIN_CANDIDATES = 4;
const MAX_CANDIDATES = 12;
const GRID_SEARCH_CANDIDATE_MODE = "GRID_SEARCH";
const FIXED_SMA_5_20_CANDIDATE_MODE = "FIXED_SMA_5_20";
const FIXED_CANDIDATE_LOOK_ACCOUNTING_POLICY = "FIXED_SINGLE_CANDIDATE_TRAINING_VALIDATION_AND_OOS_WITHOUT_EXTRA_BENCHMARK_V1";
const GRID_SEARCH_LOOK_ACCOUNTING_POLICY = "ALL_TRAINING_CANDIDATES_TOP3_VALIDATION_ALL_CANDIDATE_OOS_AND_ONE_FIXED_BASELINE_PER_WINDOW_V2";
const VALIDATION_SHORTLIST_SIZE = 3;
const MINIMUM_COST_BPS_PER_SIDE = 15;
const COST_CONTRACT_ID = "ALPHA_GAUNTLET_MIN_15BPS_PER_SIDE_V1";
const EXECUTION_FILL_CONTRACT_ID = "ALPHA_GAUNTLET_DECLARED_FILL_CONSTRAINTS_V1";
const STRATEGY_WARMUP_POLICY = Object.freeze({
  training: "NO_EXTERNAL_WARMUP",
  validation: "TRAINING_SCORED_POINTS",
  test: "TRAINING_AND_VALIDATION_SCORED_POINTS",
  gaps: "PURGE_AND_EMBARGO_EXCLUDED"
});

function loadProductionModules(repositoryRoot, includeRegimeClassifier = false) {
  const distRoot = path.join(repositoryRoot, "dist", "apps", "desktop", "src");
  const modules = {
    researchDataset: require(path.join(distRoot, "cloud", "researchDataset.js")),
    backtestEngine: require(path.join(distRoot, "strategy", "backtestEngine.js")),
    strategyEngine: require(path.join(distRoot, "strategy", "strategyEngine.js")),
    searchAdjustedEvidence: require(path.join(__dirname, "..", "..", "dist", "apps", "desktop", "src", "cloud", "researchSearchAdjustedEvidence.js"))
  };
  if (includeRegimeClassifier) modules.marketRegime = require(path.join(distRoot, "strategy", "marketRegime.js"));
  return modules;
}

function isPositiveInteger(value) { return Number.isInteger(value) && value > 0; }
function isNonNegativeInteger(value) { return Number.isInteger(value) && value >= 0; }

function buildExecutionCostBasis(execution) {
  const spreadBps = execution.executionCosts?.spreadBps ?? 0;
  const condition = {
    name: "BASE",
    feeBps: execution.feeRate * 10_000,
    spreadBps,
    spreadCostBpsPerSide: spreadBps / 2,
    slippageBps: execution.executionCosts?.slippageBps ?? 0
  };
  condition.totalBpsPerSide = condition.feeBps + condition.spreadCostBpsPerSide + condition.slippageBps;
  return {
    contractId: COST_CONTRACT_ID,
    minimumBpsPerSide: MINIMUM_COST_BPS_PER_SIDE,
    spreadConvention: "FULL_QUOTED_SPREAD_HALVED_PER_SIDE",
    conditions: [condition]
  };
}

function buildExecutionFillContract(execution) {
  const minOrderNotional = execution.riskPolicy?.minOrderNotional ?? null;
  const maxFillRatio = execution.fillModel?.maxFillRatio ?? 1;
  return {
    contractId: EXECUTION_FILL_CONTRACT_ID,
    minimumOrderNotional: minOrderNotional,
    minimumOrderPolicy: "CHECK_ACTUAL_FILLED_NOTIONAL_PER_ORDER",
    maxFillRatio,
    capacityEvidence: "DECLARED_DETERMINISTIC_CAP_NOT_OBSERVED_LIQUIDITY",
    unfilledRemainderPolicy: "CANCEL_NO_QUEUE_NO_RETRY",
    spreadSlippageAccounting: "EXECUTION_COSTS_ONLY"
  };
}

function validateRequest(request, modules) {
  const errors = [];
  if (request == null || typeof request !== "object") { errors.push("request must be an object"); return errors; }
  if (request.schemaVersion !== 1) errors.push(`unsupported schemaVersion: ${request.schemaVersion}`);
  if (typeof request.id !== "string" || request.id.length === 0) errors.push("request.id must be a non-empty string");
  if (typeof request.market !== "string" || request.market.length === 0) errors.push("request.market must be a non-empty string");

  if (!Array.isArray(request.candles) || request.candles.length === 0) {
    errors.push("request.candles must be a non-empty array");
  } else {
    try { modules.researchDataset.validateResearchCandles(request.candles, { allowMissing: false }); }
    catch (error) { errors.push(`candles failed validation: ${error instanceof Error ? error.message : String(error)}`); }
  }

  const regimeSplit = request.regimeSplit;
  if (regimeSplit !== undefined) {
    if (regimeSplit == null || typeof regimeSplit !== "object" || Array.isArray(regimeSplit)) {
      errors.push("regimeSplit must be an object when supplied");
    } else {
      if (regimeSplit.required !== undefined && typeof regimeSplit.required !== "boolean") errors.push("regimeSplit.required must be a boolean");
      if (regimeSplit.classifierConfig === undefined) {
        if (regimeSplit.required === true) errors.push("regimeSplit.classifierConfig is required when regimeSplit.required is true");
      } else {
        if (!modules.marketRegime) errors.push("market regime classifier module is unavailable");
        else try { modules.marketRegime.calculateRegimeClassifierId(regimeSplit.classifierConfig); }
        catch (error) { errors.push("regimeSplit.classifierConfig is invalid: " + (error instanceof Error ? error.message : String(error))); }
      }
    }
  }

  const windows = request.windows ?? {};
  if (!isPositiveInteger(windows.trainingCandles)) errors.push("windows.trainingCandles must be a positive integer");
  if (!isNonNegativeInteger(windows.validationCandles)) errors.push("windows.validationCandles must be a non-negative integer");
  if (!isPositiveInteger(windows.testCandles)) errors.push("windows.testCandles must be a positive integer");
  if (!isPositiveInteger(windows.stepCandles)) errors.push("windows.stepCandles must be a positive integer");
  for (const field of ["boundaryGapCandles", "embargoCandles", "labelHorizonCandles"]) {
    if (windows[field] !== undefined && (!Number.isSafeInteger(windows[field]) || windows[field] < 0)) {
      errors.push(`windows.${field} must be a non-negative safe integer`);
    }
  }
  if (windows.boundaryGapCandles !== undefined && windows.embargoCandles !== undefined && windows.boundaryGapCandles !== windows.embargoCandles) {
    errors.push("windows.boundaryGapCandles and windows.embargoCandles are aliases and must match when both are supplied");
  }
  if (windows.requireLabelHorizon !== undefined && typeof windows.requireLabelHorizon !== "boolean") {
    errors.push("windows.requireLabelHorizon must be a boolean");
  }
  if (windows.requireLabelHorizon === true && !isPositiveInteger(windows.labelHorizonCandles)) {
    errors.push("windows.labelHorizonCandles must be a positive integer when requireLabelHorizon is true");
  }
  const purgeCandles = isNonNegativeInteger(windows.labelHorizonCandles) ? windows.labelHorizonCandles : 0;
  const embargoCandles = isNonNegativeInteger(windows.embargoCandles)
    ? windows.embargoCandles
    : isNonNegativeInteger(windows.boundaryGapCandles) ? windows.boundaryGapCandles : 0;
  const declaredUntouchedOosTailCandles = windows.untouchedOosTailCandles;
  const untouchedOosTailCandles = declaredUntouchedOosTailCandles === undefined ? 0 : declaredUntouchedOosTailCandles;
  if (declaredUntouchedOosTailCandles !== undefined && (!Number.isSafeInteger(declaredUntouchedOosTailCandles) || declaredUntouchedOosTailCandles < 0)) {
    errors.push("windows.untouchedOosTailCandles must be a non-negative safe integer");
  }
  if (windows.requireUntouchedOosTail !== undefined && typeof windows.requireUntouchedOosTail !== "boolean") {
    errors.push("windows.requireUntouchedOosTail must be a boolean");
  }
  if (windows.requireUntouchedOosTail === true && (!Number.isSafeInteger(untouchedOosTailCandles) || untouchedOosTailCandles <= 0)) {
    errors.push("windows.untouchedOosTailCandles must be positive when requireUntouchedOosTail is true");
  }
  if (Array.isArray(request.candles) && Number.isSafeInteger(untouchedOosTailCandles)
    && untouchedOosTailCandles >= request.candles.length && untouchedOosTailCandles > 0) {
    errors.push("windows.untouchedOosTailCandles must leave at least one candle available for evaluation");
  }
  const requiredTestStep = windows.testCandles + purgeCandles + embargoCandles;
  if (!Number.isSafeInteger(requiredTestStep)) errors.push("windows.testCandles plus label purge and embargo must be a safe integer");
  const strictLabelSeparation = windows.labelHorizonCandles !== undefined || windows.embargoCandles !== undefined || windows.boundaryGapCandles !== undefined || windows.requireLabelHorizon === true;
  if (strictLabelSeparation && isPositiveInteger(windows.stepCandles) && isPositiveInteger(windows.testCandles) && windows.stepCandles < requiredTestStep) {
    errors.push("windows.stepCandles must be at least testCandles + labelHorizonCandles + embargoCandles so test label intervals cannot overlap");
  }
  if (isPositiveInteger(windows.stepCandles) && isPositiveInteger(windows.testCandles) && windows.stepCandles < windows.testCandles) {
    errors.push("windows.stepCandles must not be smaller than windows.testCandles (it would overlap test windows)");
  }

  const candidateMode = request.candidateMode ?? GRID_SEARCH_CANDIDATE_MODE;
  if (candidateMode !== GRID_SEARCH_CANDIDATE_MODE && candidateMode !== FIXED_SMA_5_20_CANDIDATE_MODE) {
    errors.push(`unsupported candidateMode: ${candidateMode}`);
  }
  const grid = request.parameterGrid;
  if (!Array.isArray(grid)) {
    errors.push("parameterGrid must be an array");
  } else if (candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE) {
    if (grid.length !== 1 || grid[0]?.shortWindow !== 5 || grid[0]?.longWindow !== 20) {
      errors.push("FIXED_SMA_5_20 requires exactly one parameterGrid candidate with shortWindow 5 and longWindow 20");
    }
  } else if (grid.length < MIN_CANDIDATES || grid.length > MAX_CANDIDATES) {
    errors.push(`parameterGrid must contain between ${MIN_CANDIDATES} and ${MAX_CANDIDATES} candidates`);
  }
  if (Array.isArray(grid)) {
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
  if (execution.latencyCandles !== undefined && execution.latencyCandles !== 0) errors.push("execution.latencyCandles must be 0 (the reused BacktestEngine has a fixed one-observation delay; extra delay values are unsupported)");
  const costs = execution.executionCosts ?? {};
  if (costs.spreadBps !== undefined && (!Number.isFinite(costs.spreadBps) || costs.spreadBps < 0)) errors.push("execution.executionCosts.spreadBps must be a non-negative finite number");
  if (costs.slippageBps !== undefined && (!Number.isFinite(costs.slippageBps) || costs.slippageBps < 0)) errors.push("execution.executionCosts.slippageBps must be a non-negative finite number");
  if (Number.isFinite(execution.feeRate) && execution.feeRate >= 0
    && Number.isFinite(costs.spreadBps ?? 0) && (costs.spreadBps ?? 0) >= 0
    && Number.isFinite(costs.slippageBps ?? 0) && (costs.slippageBps ?? 0) >= 0) {
    const costBpsPerSide = execution.feeRate * 10_000 + (costs.spreadBps ?? 0) / 2 + (costs.slippageBps ?? 0);
    if (costBpsPerSide + 1e-9 < MINIMUM_COST_BPS_PER_SIDE) {
      errors.push(`execution cost must be at least ${MINIMUM_COST_BPS_PER_SIDE} bps per side after fees, half-spread, and slippage`);
    }
  }

  const riskPolicy = execution.riskPolicy;
  if (riskPolicy !== undefined && (riskPolicy == null || typeof riskPolicy !== "object" || Array.isArray(riskPolicy))) {
    errors.push("execution.riskPolicy must be an object when supplied");
  } else if (riskPolicy?.minOrderNotional !== undefined
    && (!Number.isFinite(riskPolicy.minOrderNotional) || riskPolicy.minOrderNotional < 0)) {
    errors.push("execution.riskPolicy.minOrderNotional must be a non-negative finite number");
  }
  if (execution.fillModel !== undefined) {
    if (execution.fillModel == null || typeof execution.fillModel !== "object" || Array.isArray(execution.fillModel)) {
      errors.push("execution.fillModel must be an object when supplied");
    } else {
      for (const key of Object.keys(execution.fillModel)) {
        if (key !== "maxFillRatio") errors.push(`execution.fillModel.${key} is unsupported by the close-only backtest contract`);
      }
      const maxFillRatio = execution.fillModel.maxFillRatio;
      if (maxFillRatio !== undefined && (!Number.isFinite(maxFillRatio) || maxFillRatio <= 0 || maxFillRatio > 1)) {
        errors.push("execution.fillModel.maxFillRatio must be in (0, 1]");
      }
    }
  }

  return errors;
}

function sortedGrid(grid) {
  return [...grid].sort((a, b) => a.shortWindow - b.shortWindow || a.longWindow - b.longWindow);
}

function resolveBoundarySeparation(windows) {
  const purgeCandles = windows.labelHorizonCandles ?? 0;
  const embargoCandles = windows.embargoCandles ?? windows.boundaryGapCandles ?? 0;
  return Object.freeze({ purgeCandles, embargoCandles, effectiveGapCandles: purgeCandles + embargoCandles });
}

function buildWindowPlan(candles, windows, evaluationCandleCount = candles.length) {
  const { trainingCandles, validationCandles, testCandles, stepCandles } = windows;
  const { purgeCandles, embargoCandles, effectiveGapCandles } = resolveBoundarySeparation(windows);
  const plan = [];
  for (let index = 0, base = 0; ; index += 1, base += stepCandles) {
    const trainingStartIndex = base;
    const trainingEndIndex = trainingStartIndex + trainingCandles - 1;
    const hasValidation = validationCandles > 0;
    const validationStartIndex = hasValidation ? trainingEndIndex + 1 + effectiveGapCandles : null;
    const validationEndIndex = hasValidation ? validationStartIndex + validationCandles - 1 : null;
    const testStartIndex = (hasValidation ? validationEndIndex : trainingEndIndex) + 1 + effectiveGapCandles;
    const testEndIndex = testStartIndex + testCandles - 1;
    if (testEndIndex >= evaluationCandleCount) break;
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
      testEndTime: candles[testEndIndex].closeTime,
      purgeCandles,
      embargoCandles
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

function runCandidate(modules, points, param, execConfig, warmupPoints = []) {
  const factory = () => new modules.strategyEngine.SmaCrossoverStrategy(param.shortWindow, param.longWindow);
  // Only the trailing lookback needed by this parameter initializes strategy state.
  // BacktestEngine validates that each warm-up point precedes the scored segment and
  // discards its signals before broker, cost, or PnL state exists.
  return modules.backtestEngine.runBacktest(points, factory, {
    ...execConfig,
    warmupPoints: warmupPoints.slice(-param.longWindow)
  });
}

function evaluateCandidates(modules, grid, points, execConfig, minimumTrades, warmupPoints) {
  return grid.map((param) => {
    const result = runCandidate(modules, points, param, execConfig, warmupPoints);
    const eligible = result.performance.trades >= minimumTrades;
    return { param, result, eligible, score: eligible ? computeScore(result) : null };
  });
}

function selectCandidate(evaluatedTraining, validationPoints, modules, execConfig, validationWarmupPoints) {
  const eligible = evaluatedTraining.filter((c) => c.eligible);
  if (eligible.length === 0) return { error: "ALL_CANDIDATES_INVALID" };

  const rankedByTraining = [...eligible].sort((a, b) => (b.score - a.score) || compareTieBreak(a, b));

  if (!validationPoints) {
    const winner = rankedByTraining[0];
    return { selected: winner.param, trainResult: winner.result, validationResult: null, validationCandidateCount: 0, selectionReason: "highest eligible train-only RETURN_OVER_DRAWDOWN score (no validation window configured)" };
  }

  const shortlist = rankedByTraining.slice(0, Math.min(VALIDATION_SHORTLIST_SIZE, rankedByTraining.length));
  const withValidation = shortlist.map((candidate) => {
    const validationResult = runCandidate(modules, validationPoints, candidate.param, execConfig, validationWarmupPoints);
    return { ...candidate, validationResult, validationScore: computeScore(validationResult) };
  });
  withValidation.sort((a, b) => (b.validationScore - a.validationScore) || compareTieBreak(
    { param: a.param, result: a.validationResult },
    { param: b.param, result: b.validationResult }
  ));
  const winner = withValidation[0];
  return { selected: winner.param, trainResult: winner.result, validationResult: winner.validationResult, validationCandidateCount: shortlist.length, selectionReason: `best validation RETURN_OVER_DRAWDOWN score among top ${shortlist.length} training-ranked candidates` };
}

function buildEvaluationLookAccounting(windowResults, gridCount, plannedWindowCount, validationConfigured, candidateMode) {
  const validationLimitPerWindow = validationConfigured ? Math.min(VALIDATION_SHORTLIST_SIZE, gridCount) : 0;
  const fixedParameterBenchmarkEvaluations = candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE ? 0 : plannedWindowCount;
  const declaredLookCount = plannedWindowCount * (gridCount * 2 + validationLimitPerWindow) + fixedParameterBenchmarkEvaluations;
  const trainingCandidateEvaluations = windowResults.reduce((sum, window) => sum + (window.selectionLookCounts?.trainingCandidates ?? 0), 0);
  const validationCandidateEvaluations = windowResults.reduce((sum, window) => sum + (window.selectionLookCounts?.validationCandidates ?? 0), 0);
  const selectedTestCandidateEvaluations = windowResults.reduce((sum, window) => sum + (window.selectionLookCounts?.selectedTestCandidate ?? 0), 0);
  const allCandidateOosEvaluations = windowResults.reduce((sum, window) => sum + (window.selectionLookCounts?.allCandidateOosEvaluations ?? 0), 0);
  const observedLookCount = trainingCandidateEvaluations + validationCandidateEvaluations
    + allCandidateOosEvaluations + fixedParameterBenchmarkEvaluations;
  return {
    contractId: "ALPHA_GAUNTLET_CANDIDATE_EVALUATION_LOOKS_V1",
    basis: "MODEL_BACKTEST_RUNS; CASH_AND_BUY_HOLD_ARE_REFERENCE_BASELINES_NOT_SEARCHED_CANDIDATES",
    declaredLookCount,
    observedLookCount,
    trainingCandidateEvaluations,
    validationCandidateEvaluations,
    selectedTestCandidateEvaluations,
    allCandidateOosEvaluations,
    fixedParameterBenchmarkEvaluations,
    plannedWindowCount,
    candidateCount: gridCount,
    validationLimitPerWindow,
    correctionStatus: "CUMULATIVE_ALPHA_SPENDING_AND_PBO_RECORDED_SEPARATELY"
  };
}

function unavailableNetRMultiple() {
  return { status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED" };
}

function summarize(result) {
  const trades = result.trades ?? [];
  const winningTradeCount = trades.filter((trade) => trade.netPnL > 0).length;
  const losingTradeCount = trades.filter((trade) => trade.netPnL < 0).length;
  return {
    totalReturn: result.metrics.totalReturn,
    maxDrawdown: result.metrics.maxDrawdown,
    profitFactor: result.performance.profitFactor ?? null,
    tradeCount: result.performance.trades,
    fillCount: result.metrics.fillCount,
    partialFillCount: result.metrics.partialFillCount,
    cancelledRemainderQuantity: result.metrics.cancelledRemainderQuantity,
    rejectionCount: result.metrics.rejectionCount,
    turnover: result.metrics.turnover,
    fees: result.metrics.feesPaid,
    spreadCost: result.metrics.spreadCost,
    slippageCost: result.metrics.slippageCost,
    totalTradingCost: result.metrics.totalTradingCost,
    benchmarkReturn: result.benchmark.buyAndHoldReturn,
    benchmarkExcessReturn: result.benchmark.outperformance,
    initialEquity: result.metrics.initialEquity,
    finalEquity: result.metrics.finalEquity,
    tradeMetrics: {
      closedTradeCount: trades.length,
      winningTradeCount,
      losingTradeCount,
      breakEvenTradeCount: trades.length - winningTradeCount - losingTradeCount,
      winRate: trades.length ? winningTradeCount / trades.length : null,
      lossRate: trades.length ? losingTradeCount / trades.length : null,
      expectancyNetPerClosedTrade: result.performance.expectancy ?? null,
      profitFactor: result.performance.profitFactor ?? null,
      closedTradeNetProfit: result.performance.netProfit,
      netRMultiple: unavailableNetRMultiple(),
      netWinningProfit: result.performance.netWinningProfit,
      netLosingLoss: result.performance.netLosingLoss,
      grossProfit: result.performance.grossProfit,
      grossLoss: result.performance.grossLoss,
      averageWinNet: result.performance.averageWin ?? null,
      averageLossNet: result.performance.averageLoss ?? null,
      payoffRatio: result.performance.payoffRatio ?? null,
      exposureFractionOfTestWindow: result.performance.exposure,
      turnoverFractionOfInitialEquity: result.metrics.turnover,
      fillCount: result.metrics.fillCount,
      partialFillCount: result.metrics.partialFillCount,
      cancelledRemainderQuantity: result.metrics.cancelledRemainderQuantity,
      rejectionCount: result.metrics.rejectionCount,
      feesPaid: result.metrics.feesPaid,
      spreadCost: result.metrics.spreadCost,
      slippageCost: result.metrics.slippageCost,
      totalTradingCost: result.metrics.totalTradingCost
    }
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

const OOS_RISK_METRIC_CONTRACT = "ALPHA_GAUNTLET_WINDOW_RISK_METRICS_V1";
const OOS_HAC_MINIMUM_WINDOWS = 8;
const OOS_HAC_Z_95 = 1.959963984540054;

function summarizeHacMeanInterval(values) {
  const sampleCount = values.length;
  const base = {
    method: "NEWEY_WEST_BARTLETT_NORMAL_95",
    confidenceLevel: 0.95,
    minimumTestWindows: OOS_HAC_MINIMUM_WINDOWS,
    zCriticalValue: OOS_HAC_Z_95,
    sampleCount,
    bandwidth: null,
    standardError: null,
    tStatisticMethod: "MEAN_DIVIDED_BY_NEWEY_WEST_BARTLETT_STANDARD_ERROR",
    tStatistic: null,
    tStatisticUse: "DESCRIPTIVE_ONLY; NO_P_VALUE_OR_PROMOTION_GATE",
    lowerBound: null,
    upperBound: null
  };
  if (sampleCount < OOS_HAC_MINIMUM_WINDOWS) return { ...base, status: "INSUFFICIENT_TEST_WINDOWS" };

  const mean = values.reduce((sum, value) => sum + value, 0) / sampleCount;
  const centered = values.map((value) => value - mean);
  const bandwidth = Math.min(sampleCount - 1, Math.floor(4 * (sampleCount / 100) ** (2 / 9)));
  let longRunVariance = centered.reduce((sum, value) => sum + value * value, 0) / sampleCount;
  for (let lag = 1; lag <= bandwidth; lag += 1) {
    let covariance = 0;
    for (let index = lag; index < sampleCount; index += 1) covariance += centered[index] * centered[index - lag];
    covariance /= sampleCount;
    const bartlettWeight = 1 - lag / (bandwidth + 1);
    longRunVariance += 2 * bartlettWeight * covariance;
  }
  if (!(longRunVariance > 0) || !Number.isFinite(longRunVariance)) {
    return { ...base, status: "NON_POSITIVE_LONG_RUN_VARIANCE", bandwidth };
  }
  const standardError = Math.sqrt(longRunVariance / sampleCount);
  const tStatistic = mean / standardError;
  if (!Number.isFinite(tStatistic)) return { ...base, status: "NON_FINITE_T_STATISTIC", bandwidth, standardError };
  const halfWidth = OOS_HAC_Z_95 * standardError;
  return {
    ...base,
    status: "AVAILABLE",
    bandwidth,
    standardError,
    tStatistic,
    lowerBound: mean - halfWidth,
    upperBound: mean + halfWidth
  };
}

function summarizeOosWindowRiskMetrics(passedWindows, testWindowCandles, candleInterval) {
  const returns = passedWindows.map((window) => window.test.summary.totalReturn);
  const sampleCount = returns.length;
  const meanReturn = sampleCount ? returns.reduce((sum, value) => sum + value, 0) / sampleCount : null;
  const sampleStandardDeviation = sampleCount > 1
    ? Math.sqrt(returns.reduce((sum, value) => sum + (value - meanReturn) ** 2, 0) / (sampleCount - 1))
    : null;
  const downsideTarget = 0;
  const downsideDeviation = sampleCount
    ? Math.sqrt(returns.reduce((sum, value) => sum + Math.min(0, value - downsideTarget) ** 2, 0) / sampleCount)
    : null;
  return {
    contractId: OOS_RISK_METRIC_CONTRACT,
    returnBasis: "PASS_TEST_WINDOW_NET_MARK_TO_MARKET_TOTAL_RETURN",
    observationUnit: "FIXED_LENGTH_TEST_WINDOW",
    testWindowCandles,
    candleInterval,
    annualized: false,
    riskFreeReturnPerWindow: 0,
    downsideTargetReturnPerWindow: downsideTarget,
    sampleCount,
    meanReturnPerWindow: meanReturn,
    sampleStandardDeviationPerWindow: sampleStandardDeviation,
    sharpeRatio: sampleStandardDeviation != null && sampleStandardDeviation > 0 ? meanReturn / sampleStandardDeviation : null,
    downsideDeviationPerWindow: downsideDeviation,
    sortinoRatio: downsideDeviation != null && downsideDeviation > 0 ? meanReturn / downsideDeviation : null,
    meanReturnInterval95Hac: summarizeHacMeanInterval(returns)
  };
}

function classifyWindowRegime(modules, candles, boundary, config) {
  const sourceEndIndex = boundary.validationEndIndex ?? boundary.trainingEndIndex;
  const sourceCandles = candles.slice(0, sourceEndIndex + 1);
  const timeline = modules.marketRegime.buildRegimeTimeline(sourceCandles, config);
  const regime = timeline.points[timeline.points.length - 1].regime;
  return {
    contractId: "ALPHA_GAUNTLET_PRETEST_REGIME_SPLIT_V1",
    classifierId: timeline.classifierId,
    classifierVersion: regime.classifierVersion,
    attribution: "LAST_PRE_TEST_SCORED_CLOSE_TRAILING_ONLY",
    sourceEndIndex,
    sourceCloseTime: regime.timestamp,
    testStartTime: candles[boundary.testStartIndex].openTime,
    trend: regime.trend,
    volatility: regime.volatility,
    liquidity: regime.liquidity,
    confidence: regime.confidence,
    evidence: {
      returnLookback: regime.evidence.returnLookback ?? null,
      realizedVolatility: regime.evidence.realizedVolatility ?? null,
      volumeRatio: regime.evidence.volumeRatio ?? null
    }
  };
}

function buildRegimeSplitSummary(windowResults, config, classifierId) {
  const passed = windowResults.filter((window) => window.status === "PASS");
  const contexts = windowResults.map((window) => window.regimeContext).filter(Boolean);
  if (!config) {
    return {
      contractId: "ALPHA_GAUNTLET_PRETEST_REGIME_SPLIT_V1",
      status: "NOT_CONFIGURED",
      classifierId: null,
      classifierConfigSha256: null,
      attribution: "LAST_PRE_TEST_SCORED_CLOSE_TRAILING_ONLY",
      inputBasis: "CLOSED_OHLCV; LIQUIDITY_IS_VOLUME_RATIO_PROXY_NOT_ORDER_BOOK",
      windowCount: windowResults.length,
      passedWindowCount: passed.length,
      classifiedWindowCount: 0,
      unknownWindowCount: 0,
      byRegime: {}
    };
  }

  const groups = new Map();
  for (const window of passed) {
    const context = window.regimeContext;
    if (!context) continue;
    const key = context.trend + "|" + context.volatility + "|" + context.liquidity;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(window);
  }
  const byRegime = {};
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key);
    const returns = group.map((window) => window.test.summary.totalReturn);
    const sorted = [...returns].sort((a, b) => a - b);
    byRegime[key] = {
      windowCount: group.length,
      positiveWindowCount: returns.filter((value) => value > 0).length,
      meanNetReturn: returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length : null,
      compoundedNetReturn: compoundedSequence(returns),
      worstWindowNetReturn: sorted.length ? sorted[0] : null,
      bestWindowNetReturn: sorted.length ? sorted[sorted.length - 1] : null,
      maxWindowDrawdown: Math.max(...group.map((window) => window.test.summary.maxDrawdown)),
      totalTrades: group.reduce((sum, window) => sum + window.test.summary.tradeCount, 0),
      totalFees: group.reduce((sum, window) => sum + window.test.summary.fees, 0),
      totalTradingCost: group.reduce((sum, window) => sum + window.test.summary.totalTradingCost, 0)
    };
  }
  const unknownWindowCount = contexts.filter((context) => context.trend === "UNKNOWN"
    || context.volatility === "UNKNOWN" || context.liquidity === "UNKNOWN").length;
  const missingContext = windowResults.length - contexts.length;
  return {
    contractId: "ALPHA_GAUNTLET_PRETEST_REGIME_SPLIT_V1",
    status: passed.length === 0 ? "NO_PASS_WINDOWS" : (missingContext > 0 || unknownWindowCount > 0 ? "PARTIAL_UNKNOWN" : "REPORTED"),
    classifierId,
    classifierConfigSha256: canonicalHash(config),
    attribution: "LAST_PRE_TEST_SCORED_CLOSE_TRAILING_ONLY",
    inputBasis: "CLOSED_OHLCV; LIQUIDITY_IS_VOLUME_RATIO_PROXY_NOT_ORDER_BOOK",
    windowCount: windowResults.length,
    passedWindowCount: passed.length,
    classifiedWindowCount: contexts.length,
    unknownWindowCount,
    byRegime
  };
}

function buildAggregate(windowResults, initialCash, testWindowCandles, candleInterval, regimeConfig, regimeClassifierId, lookAccounting) {
  const passed = windowResults.filter((w) => w.status === "PASS");
  const testReturns = passed.map((w) => w.test.summary.totalReturn);
  const profitable = testReturns.filter((r) => r > 0).length;
  const losing = testReturns.filter((r) => r < 0).length;
  const noTrade = passed.filter((w) => w.test.summary.tradeCount === 0).length;
  const windowTradeMetrics = passed.map((window) => window.test.summary.tradeMetrics);
  const sumTradeMetric = (key) => windowTradeMetrics.reduce((sum, metrics) => sum + (metrics?.[key] ?? 0), 0);
  const closedTradeCount = sumTradeMetric("closedTradeCount");
  const winningTradeCount = sumTradeMetric("winningTradeCount");
  const losingTradeCount = sumTradeMetric("losingTradeCount");
  const netWinningProfit = sumTradeMetric("netWinningProfit");
  const netLosingLoss = sumTradeMetric("netLosingLoss");
  const averageWinNet = winningTradeCount ? netWinningProfit / winningTradeCount : null;
  const averageLossNet = losingTradeCount ? netLosingLoss / losingTradeCount : null;
  const closedTradeNetProfit = sumTradeMetric("closedTradeNetProfit");
  const totalTurnoverFraction = sumTradeMetric("turnoverFractionOfInitialEquity");
  const pooledTradeMetrics = {
    closedTradeCount,
    winningTradeCount,
    losingTradeCount,
    breakEvenTradeCount: sumTradeMetric("breakEvenTradeCount"),
    winRate: closedTradeCount ? winningTradeCount / closedTradeCount : null,
    lossRate: closedTradeCount ? losingTradeCount / closedTradeCount : null,
    expectancyNetPerClosedTrade: closedTradeCount ? closedTradeNetProfit / closedTradeCount : null,
    closedTradeNetProfit,
    netRMultiple: unavailableNetRMultiple(),
    netWinningProfit,
    netLosingLoss,
    profitFactor: netLosingLoss > 0 ? netWinningProfit / netLosingLoss : null,
    averageWinNet,
    averageLossNet,
    payoffRatio: averageWinNet != null && averageLossNet != null && averageLossNet > 0 ? averageWinNet / averageLossNet : null,
    grossProfit: sumTradeMetric("grossProfit"),
    grossLoss: sumTradeMetric("grossLoss"),
    fillCount: sumTradeMetric("fillCount"),
    partialFillCount: sumTradeMetric("partialFillCount"),
    cancelledRemainderQuantity: sumTradeMetric("cancelledRemainderQuantity"),
    rejectionCount: sumTradeMetric("rejectionCount"),
    feesPaid: sumTradeMetric("feesPaid"),
    spreadCost: sumTradeMetric("spreadCost"),
    slippageCost: sumTradeMetric("slippageCost"),
    totalTradingCost: sumTradeMetric("totalTradingCost"),
    turnoverFractionOfInitialEquityAcrossWindows: totalTurnoverFraction,
    meanTurnoverFractionOfInitialEquityPerWindow: passed.length ? totalTurnoverFraction / passed.length : 0,
    meanExposureFractionPerTestWindow: passed.length
      ? sumTradeMetric("exposureFractionOfTestWindow") / passed.length
      : 0
  };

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
    maxDrawdownConvention: "PEAK_TO_TROUGH_FRACTION_OF_SEQUENTIALLY_COMPOUNDED_PASS_TEST_MARK_TO_MARKET_EQUITY",
    riskMetrics: summarizeOosWindowRiskMetrics(passed, testWindowCandles, candleInterval),
    regimeSplit: buildRegimeSplitSummary(windowResults, regimeConfig, regimeClassifierId),
    lookAccounting,
    averageTestReturn: average,
    medianTestReturn: median,
    worstTestReturn: sorted.length ? sorted[0] : 0,
    bestTestReturn: sorted.length ? sorted[sorted.length - 1] : 0,
    totalTrades: passed.reduce((sum, w) => sum + w.test.summary.tradeCount, 0),
    totalFees: passed.reduce((sum, w) => sum + w.test.summary.fees, 0),
    tradeMetrics: pooledTradeMetrics,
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

function runWalkForwardRequest(request, options = {}) {
  if (request?.schemaVersion === 2) {
    const { runMultiMarketWalkForwardRequest } = require("./walk-forward-multi-market-runner.js");
    const multiMarketOptions = { ...options };
    const verifiedFamilywiseLookCounts = getVerifiedFamilywiseLookCounts(options);
    if (verifiedFamilywiseLookCounts) multiMarketOptions.verifiedFamilywiseLookCounts = verifiedFamilywiseLookCounts;
    if (typeof options.onSearchStart === "function") {
      const repositoryRoot = options.repositoryRoot || path.resolve(__dirname, "..", "..");
      const modules = loadProductionModules(repositoryRoot, request.regimeSplit?.classifierConfig != null);
      multiMarketOptions.validateSingleMarketRequest = (childRequest) => validateRequest(childRequest, modules);
    }
    return runMultiMarketWalkForwardRequest(request, {
      ...multiMarketOptions
    }, runWalkForwardRequest);
  }
  const repositoryRoot = options.repositoryRoot || path.resolve(__dirname, "..", "..");
  const modules = loadProductionModules(repositoryRoot, request?.regimeSplit?.classifierConfig != null);

  const requestErrors = validateRequest(request, modules);
  if (requestErrors.length > 0) {
    return { schemaVersion: 1, requestId: request && request.id, ...(request?.candidateMode === undefined ? {} : { candidateMode: request.candidateMode }), status: "FAIL", researchConclusion: "EXPLORATION_ONLY", promotionEligible: false, windows: [], aggregate: null, benchmarks: null, warnings: [], failures: requestErrors, hashes: null };
  }

  const candles = request.candles;
  const grid = sortedGrid(request.parameterGrid);
  const untouchedOosTailCandles = request.windows.untouchedOosTailCandles ?? 0;
  const evaluationCandleCount = candles.length - untouchedOosTailCandles;
  const plan = buildWindowPlan(candles, request.windows, evaluationCandleCount);
  if (plan.length === 0) {
    return { schemaVersion: 1, requestId: request.id, ...(request.candidateMode === undefined ? {} : { candidateMode: request.candidateMode }), status: "FAIL", researchConclusion: "EXPLORATION_ONLY", promotionEligible: false, windows: [], aggregate: null, benchmarks: null, warnings: [], failures: ["no complete window can be built from the supplied candles and window plan"], hashes: null };
  }

  // Reserved final candles remain in the dataset provenance hash, but are excluded
  // from every train/validation/test backtest and from the point array used by the
  // evaluator. Their outcomes cannot affect candidate selection or reported metrics.
  const evaluationCandles = candles.slice(0, evaluationCandleCount);
  const points = modules.researchDataset.candlesToBacktestPoints(evaluationCandles);
  const execConfig = {
    market: request.market,
    initialCash: request.execution.initialCash,
    feeRate: request.execution.feeRate,
    orderQuantity: request.execution.orderQuantity,
    riskPolicy: request.execution.riskPolicy,
    fillModel: request.execution.fillModel,
    executionCosts: { spreadBps: request.execution.executionCosts?.spreadBps ?? 0, slippageBps: request.execution.executionCosts?.slippageBps ?? 0 }
  };
  const executionCostBasis = buildExecutionCostBasis(request.execution);
  const executionFillContract = buildExecutionFillContract(request.execution);

  // Persist the declared search before the first candidate backtest. If the
  // process exits while evaluating a window, the family-wise look stays spent.
  options.onSearchStart?.();

  const failures = [];
  const windowResults = [];

  for (const boundary of plan) {
    const trainPoints = points.slice(boundary.trainingStartIndex, boundary.trainingEndIndex + 1);
    const validationPoints = boundary.validationStartIndex == null ? null : points.slice(boundary.validationStartIndex, boundary.validationEndIndex + 1);
    const testPoints = points.slice(boundary.testStartIndex, boundary.testEndIndex + 1);
    // Training initializes within its own scored interval. Later segments use only
    // earlier scored windows, never candles inside a purged/embargo gap.
    const trainWarmupPoints = [];
    const validationWarmupPoints = validationPoints == null ? [] : trainPoints;
    const testWarmupPoints = validationPoints == null ? trainPoints : [...trainPoints, ...validationPoints];
    const regimeContext = request.regimeSplit?.classifierConfig
      ? classifyWindowRegime(modules, candles, boundary, request.regimeSplit.classifierConfig)
      : null;

    const evaluatedTraining = evaluateCandidates(modules, grid, trainPoints, execConfig, request.minimumTrades, trainWarmupPoints);
    const selection = selectCandidate(evaluatedTraining, validationPoints, modules, execConfig, validationWarmupPoints);
    if (!selection.error && (request.candidateMode ?? GRID_SEARCH_CANDIDATE_MODE) === FIXED_SMA_5_20_CANDIDATE_MODE) {
      selection.selectionReason = "fixed SMA 5/20 candidate; no parameter search or selection";
    }

    if (selection.error) {
      failures.push(`window ${boundary.index}: ${selection.error}`);
      windowResults.push({ index: boundary.index, boundaries: boundary, regimeContext, status: "FAIL", failureReason: selection.error, candidateEvaluations: evaluatedTraining.map((c) => ({ shortWindow: c.param.shortWindow, longWindow: c.param.longWindow, eligible: c.eligible, score: c.score, trades: c.result.performance.trades })), oosCandidateEvaluations: [], selectionLookCounts: { trainingCandidates: evaluatedTraining.length, validationCandidates: 0, selectedTestCandidate: 0, allCandidateOosEvaluations: 0 } });
      continue;
    }

    const oosCandidateResults = grid.map((candidate) => ({
      candidateId: `${candidate.shortWindow}/${candidate.longWindow}`,
      shortWindow: candidate.shortWindow,
      longWindow: candidate.longWindow,
      result: runCandidate(modules, testPoints, candidate, execConfig, testWarmupPoints)
    }));
    const selectedOos = oosCandidateResults.find((entry) => entry.shortWindow === selection.selected.shortWindow
      && entry.longWindow === selection.selected.longWindow);
    if (!selectedOos) throw new Error("WALK_FORWARD_SELECTED_OOS_CANDIDATE_MISSING");
    const testResult = selectedOos.result;
    const oosCandidateEvaluations = oosCandidateResults.map((entry) => ({
      candidateId: entry.candidateId,
      shortWindow: entry.shortWindow,
      longWindow: entry.longWindow,
      netReturn: entry.result.metrics.totalReturn
    }));
    const windowResult = {
      index: boundary.index,
      boundaries: boundary,
      regimeContext,
      candidateEvaluations: evaluatedTraining.map((c) => ({ shortWindow: c.param.shortWindow, longWindow: c.param.longWindow, eligible: c.eligible, score: c.score, trades: c.result.performance.trades })),
      selectedParameter: selection.selected,
      selectionReason: selection.selectionReason,
      training: { summary: summarize(selection.trainResult) },
      validation: selection.validationResult ? { summary: summarize(selection.validationResult) } : null,
      test: { summary: summarize(testResult), equityCurve: testResult.equityCurve },
      oosCandidateEvaluations,
      status: "PASS",
      selectionLookCounts: { trainingCandidates: evaluatedTraining.length, validationCandidates: selection.validationCandidateCount ?? 0, selectedTestCandidate: 1, allCandidateOosEvaluations: oosCandidateEvaluations.length }
    };
    windowResult.hashes = {
      trainingResultSha256: canonicalHash(windowResult.training.summary),
      validationResultSha256: windowResult.validation ? canonicalHash(windowResult.validation.summary) : null,
      testResultSha256: canonicalHash(windowResult.test.summary)
    };
    windowResults.push(windowResult);
  }

  const overallStatus = failures.length === 0 ? "PASS" : "FAIL";
  const regimeConfig = request.regimeSplit?.classifierConfig ?? null;
  const regimeClassifierId = regimeConfig ? modules.marketRegime.calculateRegimeClassifierId(regimeConfig) : null;
  const candidateMode = request.candidateMode ?? GRID_SEARCH_CANDIDATE_MODE;
  const lookAccounting = buildEvaluationLookAccounting(windowResults, grid.length, plan.length, request.windows.validationCandles > 0, candidateMode);
  const aggregate = buildAggregate(windowResults, request.execution.initialCash, request.windows.testCandles, candles[0]?.interval ?? null, regimeConfig, regimeClassifierId, lookAccounting);
  const warnings = buildWarnings(aggregate, windowResults);

  // Benchmarks: CASH is trivially flat; BUY_AND_HOLD is compounded from each PASSed
  // test window's own benchmark field (already computed by the real BacktestEngine
  // under identical dataset/cost/window boundaries). Grid search re-runs fixed 5/20
  // as its reference; fixed-SMA mode reuses its only candidate result, so it adds no
  // duplicate backtest or extra look.
  const passedWindows = windowResults.filter((w) => w.status === "PASS");
  const buyAndHoldCompounded = compoundedSequence(passedWindows.map((w) => w.test.summary.benchmarkReturn));
  const fixedCompounded = candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE
    ? compoundedSequence(passedWindows.map((window) => window.test.summary.totalReturn))
    : compoundedSequence(plan.map((boundary) => {
      const trainingPoints = points.slice(boundary.trainingStartIndex, boundary.trainingEndIndex + 1);
      const validationPoints = boundary.validationStartIndex == null ? null : points.slice(boundary.validationStartIndex, boundary.validationEndIndex + 1);
      const warmupPoints = validationPoints == null ? trainingPoints : [...trainingPoints, ...validationPoints];
      return runCandidate(
        modules,
        points.slice(boundary.testStartIndex, boundary.testEndIndex + 1),
        { shortWindow: 5, longWindow: 20 },
        execConfig,
        warmupPoints
      ).metrics.totalReturn;
    }));

  const windowsForHash = windowResults.map((w) => ({ index: w.index, boundaries: w.boundaries }));
  const separation = resolveBoundarySeparation(request.windows);
  const completeOosMatrix = windowResults.length === plan.length && windowResults.every((window) => window.status === "PASS");
  const matrix = completeOosMatrix
    ? buildCandidateOosReturnMatrix(grid.map((candidate) => ({
      candidateId: `${candidate.shortWindow}/${candidate.longWindow}`,
      returns: windowResults.map((window) => window.oosCandidateEvaluations.find((entry) => entry.candidateId === `${candidate.shortWindow}/${candidate.longWindow}`)?.netReturn)
    })), windowResults.map((window) => window.index), grid.length)
    : null;
  const priorDeclaredLookCount = options.priorDeclaredLookCount ?? 0;
  const priorLookCountFallbackRows = options.priorLookCountFallbackRows ?? 0;
  const verifiedFamilywiseLookCounts = getVerifiedFamilywiseLookCounts(options);
  const searchAdjustment = buildSearchAdjustment({
    matrix,
    priorDeclaredLookCount,
    currentDeclaredLookCount: grid.length,
    runStatus: overallStatus,
    pboModule: modules.searchAdjustedEvidence,
    priorLookCountFallbackRows,
    verifiedFamilywiseLookCounts
  });
  const result = {
    schemaVersion: 1,
    requestId: request.id,
    ...(request.candidateMode === undefined ? {} : { candidateMode }),
    status: overallStatus,
    researchConclusion: "EXPLORATION_ONLY",
    promotionEligible: false,
    dataset: { market: request.market, candleCount: candles.length, datasetContentSha256: modules.researchDataset.calculateCandleSha256(candles) },
    executionCostBasis,
    executionFillContract,
    windowPlan: {
      trainingCandles: request.windows.trainingCandles,
      validationCandles: request.windows.validationCandles,
      testCandles: request.windows.testCandles,
      stepCandles: request.windows.stepCandles,
      labelHorizonCandles: request.windows.labelHorizonCandles ?? null,
      requireLabelHorizon: request.windows.requireLabelHorizon ?? false,
      purgeCandles: separation.purgeCandles,
      embargoCandles: separation.embargoCandles,
      effectiveGapCandles: separation.effectiveGapCandles,
      untouchedOosTailCandles,
      evaluationCandleCount,
      requireUntouchedOosTail: request.windows.requireUntouchedOosTail ?? false,
      strategyWarmupPolicy: STRATEGY_WARMUP_POLICY,
      regimeSplitPolicy: "PRE_TEST_LAST_SCORED_CLOSE_TRAILING_OHLCV_V1",
      regimeClassifierSha256: regimeConfig ? canonicalHash(regimeConfig) : null,
      lookAccountingPolicy: candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE ? FIXED_CANDIDATE_LOOK_ACCOUNTING_POLICY : GRID_SEARCH_LOOK_ACCOUNTING_POLICY,
      declaredLookCount: lookAccounting.declaredLookCount,
      ...(request.windows.boundaryGapCandles === undefined ? {} : { boundaryGapCandles: request.windows.boundaryGapCandles }),
      totalWindows: plan.length,
      incompleteFinalWindowPolicy: "EXCLUDED"
    },
    untouchedOosTail: {
      status: untouchedOosTailCandles > 0 ? "UNTOUCHED" : "NOT_CONFIGURED",
      candleCount: untouchedOosTailCandles
    },
    parameterGrid: grid,
    selectionMetric: request.selectionMetric,
    minimumTrades: request.minimumTrades,
    windows: windowResults,
    aggregate,
    benchmarks: {
      cash: { compoundedReturn: 0 },
      buyAndHold: { compoundedReturn: buyAndHoldCompounded },
      fixedParameter5x20: { compoundedReturn: fixedCompounded, vsSelected: aggregate.compoundedOosReturn - fixedCompounded }
    },
    warnings,
    failures,
    searchAdjustment
  };
  result.hashes = {
    requestSha256: canonicalHash(request),
    datasetContentSha256: result.dataset.datasetContentSha256,
    windowPlanSha256: canonicalHash({
      windows: windowsForHash,
      evaluationCandleCount,
      untouchedOosTailCandles,
      requireUntouchedOosTail: request.windows.requireUntouchedOosTail ?? false,
      strategyWarmupPolicy: STRATEGY_WARMUP_POLICY,
      regimeSplitPolicy: "PRE_TEST_LAST_SCORED_CLOSE_TRAILING_OHLCV_V1",
      regimeClassifierSha256: regimeConfig ? canonicalHash(regimeConfig) : null,
      lookAccountingPolicy: candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE ? FIXED_CANDIDATE_LOOK_ACCOUNTING_POLICY : GRID_SEARCH_LOOK_ACCOUNTING_POLICY,
      declaredLookCount: lookAccounting.declaredLookCount
    }),
    candidateGridSha256: canonicalHash(grid),
    executionCostBasisSha256: canonicalHash(executionCostBasis),
    executionFillContractSha256: canonicalHash(executionFillContract),
    aggregateResultSha256: canonicalHash(aggregate),
    searchAdjustmentSha256: canonicalHash(searchAdjustment)
  };
  return result;
}

module.exports = { runWalkForwardRequest, validateRequest, buildWindowPlan, sortedGrid, resolveBoundarySeparation, computeScore, compareTieBreak, compoundedSequence, computeMaxDrawdownFromCurve, summarizeOosWindowRiskMetrics };
