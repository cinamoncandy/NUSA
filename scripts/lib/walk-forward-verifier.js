"use strict";
/**
 * Independent verification of a Walk-Forward result (WO-0027). Deliberately does NOT
 * call scripts/lib/walk-forward-runner.js's window-plan, aggregate, or hash-input
 * builders -- every check here is re-derived from the raw request and the result's
 * own recorded numbers, using separate arithmetic, so a bug in the runner cannot also
 * be baked into its own verifier.
 */
const { createHash } = require("node:crypto");
const path = require("node:path");
const { canonicalHash } = require("./canonical-hash.js");
const { makeMatrix, compareExpectedAdjustment } = require("./alpha-gauntlet-search-adjustment-verifier.js");
const { getVerifiedFamilywiseLookCounts } = require("./alpha-gauntlet-verified-look-counts.js");
const MINIMUM_COST_BPS_PER_SIDE = 15;
const COST_CONTRACT_ID = "ALPHA_GAUNTLET_MIN_15BPS_PER_SIDE_V1";
const EXECUTION_FILL_CONTRACT_ID = "ALPHA_GAUNTLET_DECLARED_FILL_CONSTRAINTS_V1";
const EXPECTED_STRATEGY_WARMUP_POLICY = {
  training: "NO_EXTERNAL_WARMUP",
  validation: "TRAINING_SCORED_POINTS",
  test: "TRAINING_AND_VALIDATION_SCORED_POINTS",
  gaps: "PURGE_AND_EMBARGO_EXCLUDED"
};
const EXPECTED_REGIME_SPLIT_POLICY = "PRE_TEST_LAST_SCORED_CLOSE_TRAILING_OHLCV_V1";
const REGIME_SPLIT_CONTRACT_ID = "ALPHA_GAUNTLET_PRETEST_REGIME_SPLIT_V1";
const GRID_SEARCH_CANDIDATE_MODE = "GRID_SEARCH";
const FIXED_SMA_5_20_CANDIDATE_MODE = "FIXED_SMA_5_20";
const EXPECTED_GRID_SEARCH_LOOK_ACCOUNTING_POLICY = "ALL_TRAINING_CANDIDATES_TOP3_VALIDATION_ALL_CANDIDATE_OOS_AND_ONE_FIXED_BASELINE_PER_WINDOW_V2";
const EXPECTED_FIXED_CANDIDATE_LOOK_ACCOUNTING_POLICY = "FIXED_SINGLE_CANDIDATE_TRAINING_VALIDATION_AND_OOS_WITHOUT_EXTRA_BENCHMARK_V1";
const LOOK_ACCOUNTING_CONTRACT_ID = "ALPHA_GAUNTLET_CANDIDATE_EVALUATION_LOOKS_V1";
const VERIFICATION_SCOPE = "RECORDED_SUMMARIES_ONLY; DOES_NOT_RERUN_BACKTEST";

function verificationResult(errors, extra = {}) {
  return { ...extra, status: errors.length === 0 ? "PASS" : "FAIL", errors, verificationScope: VERIFICATION_SCOPE };
}

function isUnavailableNetRMultiple(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && value.status === "UNAVAILABLE"
    && value.value === null
    && value.reason === "INITIAL_RISK_UNIT_NOT_DECLARED"
    && Object.keys(value).length === 3;
}

function loadSearchAdjustedEvidence(repositoryRoot = path.resolve(__dirname, "..", "..")) {
  return require(path.join(repositoryRoot, "dist", "apps", "desktop", "src", "cloud", "researchSearchAdjustedEvidence.js"));
}

function expectedExecutionCostBasis(request) {
  const execution = request?.execution;
  const feeRate = execution?.feeRate;
  const spreadBps = execution?.executionCosts?.spreadBps ?? 0;
  const slippageBps = execution?.executionCosts?.slippageBps ?? 0;
  if (![feeRate, spreadBps, slippageBps].every((value) => Number.isFinite(value) && value >= 0)) return null;
  const feeBps = feeRate * 10_000;
  const condition = {
    name: "BASE",
    feeBps,
    spreadBps,
    spreadCostBpsPerSide: spreadBps / 2,
    slippageBps,
    totalBpsPerSide: feeBps + spreadBps / 2 + slippageBps
  };
  return {
    contractId: COST_CONTRACT_ID,
    minimumBpsPerSide: MINIMUM_COST_BPS_PER_SIDE,
    spreadConvention: "FULL_QUOTED_SPREAD_HALVED_PER_SIDE",
    conditions: [condition]
  };
}

function verifyExecutionCostBasis(request, result, errors) {
  const expected = expectedExecutionCostBasis(request);
  if (!expected) return;
  if (expected.conditions.some((condition) => condition.totalBpsPerSide + 1e-9 < MINIMUM_COST_BPS_PER_SIDE)) {
    errors.push(`request execution cost is below ${MINIMUM_COST_BPS_PER_SIDE} bps per side`);
  }
  const hasCalculatedResult = result.status !== "FAIL" || (result.windows?.length ?? 0) > 0;
  if (!hasCalculatedResult) return;
  if (result.executionCostBasis == null || canonicalHash(result.executionCostBasis) !== canonicalHash(expected)) errors.push("executionCostBasis does not match the independently recomputed request costs");
  if (result.hashes?.executionCostBasisSha256 !== canonicalHash(expected)) errors.push("executionCostBasisSha256 mismatch");
}

function expectedExecutionFillContract(request) {
  const execution = request?.execution;
  const minOrderNotional = execution?.riskPolicy?.minOrderNotional ?? null;
  const maxFillRatio = execution?.fillModel?.maxFillRatio ?? 1;
  if (minOrderNotional !== null && (!Number.isFinite(minOrderNotional) || minOrderNotional < 0)) return null;
  if (!Number.isFinite(maxFillRatio) || maxFillRatio <= 0 || maxFillRatio > 1) return null;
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

function verifyExecutionFillContract(request, result, errors) {
  const expected = expectedExecutionFillContract(request);
  if (expected == null) return;
  const hasCalculatedResult = result.status !== "FAIL" || (result.windows?.length ?? 0) > 0;
  if (!hasCalculatedResult) return;
  if (result.executionFillContract == null || canonicalHash(result.executionFillContract) !== canonicalHash(expected)) {
    errors.push("executionFillContract does not match the independently recomputed request fill constraints");
  }
  if (result.hashes?.executionFillContractSha256 !== canonicalHash(expected)) errors.push("executionFillContractSha256 mismatch");
}

function verifyFillSummaries(result, errors) {
  for (const window of result.windows ?? []) {
    if (window.status !== "PASS") continue;
    for (const segmentName of ["training", "validation", "test"]) {
      const summary = window[segmentName]?.summary;
      if (summary == null) continue;
      if (!Number.isSafeInteger(summary.fillCount) || summary.fillCount < 0) errors.push(`window ${window.index} ${segmentName} fillCount must be a non-negative integer`);
      if (!Number.isSafeInteger(summary.rejectionCount) || summary.rejectionCount < 0) errors.push(`window ${window.index} ${segmentName} rejectionCount must be a non-negative integer`);
      if (!Number.isSafeInteger(summary.partialFillCount) || summary.partialFillCount < 0 || summary.partialFillCount > summary.fillCount) {
        errors.push(`window ${window.index} ${segmentName} partialFillCount must be between zero and fillCount`);
      }
      if (!Number.isFinite(summary.cancelledRemainderQuantity) || summary.cancelledRemainderQuantity < 0) {
        errors.push(`window ${window.index} ${segmentName} cancelledRemainderQuantity must be finite and non-negative`);
      }
      if (![summary.fees, summary.spreadCost, summary.slippageCost, summary.totalTradingCost].every((value) => Number.isFinite(value) && value >= 0)) {
        errors.push(`window ${window.index} ${segmentName} execution costs must be finite and non-negative`);
      } else if (Math.abs(summary.totalTradingCost - summary.fees - summary.spreadCost - summary.slippageCost) > 1e-6) {
        errors.push(`window ${window.index} ${segmentName} totalTradingCost does not equal its fee, spread, and slippage components`);
      }
    }
  }
}

function sameMetric(actual, expected) {
  if (actual === null || expected === null) return actual === expected;
  return Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <= 1e-9;
}

function verifyTradeMetrics(summary, errors, label) {
  const metrics = summary?.tradeMetrics;
  if (metrics == null) { errors.push(`${label}: tradeMetrics is missing`); return; }
  if (!isUnavailableNetRMultiple(metrics.netRMultiple)) {
    errors.push(`${label}: tradeMetrics.netRMultiple must be UNAVAILABLE because no initial risk unit is declared`);
  }

  const countFields = ["closedTradeCount", "winningTradeCount", "losingTradeCount", "breakEvenTradeCount", "fillCount", "partialFillCount", "rejectionCount"];
  for (const field of countFields) {
    if (!Number.isSafeInteger(metrics[field]) || metrics[field] < 0) errors.push(`${label}: tradeMetrics.${field} must be a non-negative integer`);
  }
  if (metrics.closedTradeCount !== summary.tradeCount) errors.push(`${label}: closedTradeCount does not match tradeCount`);
  if (metrics.partialFillCount > metrics.fillCount) errors.push(`${label}: partialFillCount cannot exceed fillCount`);
  if (!Number.isFinite(metrics.cancelledRemainderQuantity) || metrics.cancelledRemainderQuantity < 0
    || !sameMetric(summary.cancelledRemainderQuantity, metrics.cancelledRemainderQuantity)
    || summary.partialFillCount !== metrics.partialFillCount) {
    errors.push(`${label}: partial-fill summaries do not match top-level fill outcomes`);
  }
  if (metrics.winningTradeCount + metrics.losingTradeCount + metrics.breakEvenTradeCount !== metrics.closedTradeCount) {
    errors.push(`${label}: closed trade outcomes do not partition closedTradeCount`);
  }

  const expectedWinRate = metrics.closedTradeCount > 0 ? metrics.winningTradeCount / metrics.closedTradeCount : null;
  const expectedLossRate = metrics.closedTradeCount > 0 ? metrics.losingTradeCount / metrics.closedTradeCount : null;
  if (!sameMetric(metrics.winRate, expectedWinRate)) errors.push(`${label}: tradeMetrics.winRate mismatch`);
  if (!sameMetric(metrics.lossRate, expectedLossRate)) errors.push(`${label}: tradeMetrics.lossRate mismatch`);

  const expectedNetProfit = metrics.netWinningProfit - metrics.netLosingLoss;
  if (!sameMetric(metrics.closedTradeNetProfit, expectedNetProfit)) errors.push(`${label}: closedTradeNetProfit mismatch`);
  const expectedExpectancy = metrics.closedTradeCount > 0 ? expectedNetProfit / metrics.closedTradeCount : null;
  if (!sameMetric(metrics.expectancyNetPerClosedTrade, expectedExpectancy)) errors.push(`${label}: expectancyNetPerClosedTrade mismatch`);
  const expectedProfitFactor = metrics.netLosingLoss > 0 ? metrics.netWinningProfit / metrics.netLosingLoss : null;
  if (!sameMetric(metrics.profitFactor, expectedProfitFactor) || !sameMetric(summary.profitFactor, expectedProfitFactor)) errors.push(`${label}: tradeMetrics.profitFactor mismatch`);
  const expectedAverageWin = metrics.winningTradeCount > 0 ? metrics.netWinningProfit / metrics.winningTradeCount : null;
  const expectedAverageLoss = metrics.losingTradeCount > 0 ? metrics.netLosingLoss / metrics.losingTradeCount : null;
  const expectedPayoffRatio = expectedAverageWin != null && expectedAverageLoss != null && expectedAverageLoss > 0
    ? expectedAverageWin / expectedAverageLoss
    : null;
  if (!sameMetric(metrics.averageWinNet, expectedAverageWin)) errors.push(`${label}: tradeMetrics.averageWinNet mismatch`);
  if (!sameMetric(metrics.averageLossNet, expectedAverageLoss)) errors.push(`${label}: tradeMetrics.averageLossNet mismatch`);
  if (!sameMetric(metrics.payoffRatio, expectedPayoffRatio)) errors.push(`${label}: tradeMetrics.payoffRatio mismatch`);

  const costParts = [metrics.feesPaid, metrics.spreadCost, metrics.slippageCost, metrics.totalTradingCost];
  if (!costParts.every((value) => Number.isFinite(value) && value >= 0)
    || !sameMetric(metrics.feesPaid, summary.fees)
    || !sameMetric(metrics.totalTradingCost, metrics.feesPaid + metrics.spreadCost + metrics.slippageCost)) {
    errors.push(`${label}: totalTradingCost does not match its fee, spread, and slippage components`);
  }
  const duplicatedSummaryFields = [
    ["fillCount", "fillCount"],
    ["rejectionCount", "rejectionCount"],
    ["spreadCost", "spreadCost"],
    ["slippageCost", "slippageCost"],
    ["totalTradingCost", "totalTradingCost"],
    ["turnoverFractionOfInitialEquity", "turnover"]
  ];
  for (const [metricField, summaryField] of duplicatedSummaryFields) {
    if (!sameMetric(metrics[metricField], summary[summaryField])) {
      errors.push(`${label}: tradeMetrics.${metricField} does not match summary.${summaryField}`);
    }
  }
  if (!Number.isFinite(metrics.exposureFractionOfTestWindow) || metrics.exposureFractionOfTestWindow < 0 || metrics.exposureFractionOfTestWindow > 1) {
    errors.push(`${label}: exposureFractionOfTestWindow must be between 0 and 1`);
  }
  if (!Number.isFinite(metrics.turnoverFractionOfInitialEquity) || metrics.turnoverFractionOfInitialEquity < 0) {
    errors.push(`${label}: turnoverFractionOfInitialEquity must be finite and non-negative`);
  }
  for (const field of ["netWinningProfit", "netLosingLoss", "grossProfit", "grossLoss"]) {
    if (!Number.isFinite(metrics[field]) || metrics[field] < 0) errors.push(`${label}: tradeMetrics.${field} must be finite and non-negative`);
  }
}

function recomputePooledTradeMetrics(passedWindows) {
  const rows = passedWindows.map((window) => window.test.summary.tradeMetrics);
  const sum = (field) => rows.reduce((total, row) => total + row[field], 0);
  const closedTradeCount = sum("closedTradeCount");
  const winningTradeCount = sum("winningTradeCount");
  const losingTradeCount = sum("losingTradeCount");
  const netWinningProfit = sum("netWinningProfit");
  const netLosingLoss = sum("netLosingLoss");
  const averageWinNet = winningTradeCount ? netWinningProfit / winningTradeCount : null;
  const averageLossNet = losingTradeCount ? netLosingLoss / losingTradeCount : null;
  const closedTradeNetProfit = sum("closedTradeNetProfit");
  const turnover = sum("turnoverFractionOfInitialEquity");
  return {
    closedTradeCount,
    winningTradeCount,
    losingTradeCount,
    breakEvenTradeCount: sum("breakEvenTradeCount"),
    winRate: closedTradeCount ? winningTradeCount / closedTradeCount : null,
    lossRate: closedTradeCount ? losingTradeCount / closedTradeCount : null,
    expectancyNetPerClosedTrade: closedTradeCount ? closedTradeNetProfit / closedTradeCount : null,
    closedTradeNetProfit,
    netRMultiple: { status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED" },
    netWinningProfit,
    netLosingLoss,
    profitFactor: netLosingLoss > 0 ? netWinningProfit / netLosingLoss : null,
    averageWinNet,
    averageLossNet,
    payoffRatio: averageWinNet != null && averageLossNet != null && averageLossNet > 0 ? averageWinNet / averageLossNet : null,
    grossProfit: sum("grossProfit"),
    grossLoss: sum("grossLoss"),
    fillCount: sum("fillCount"),
    partialFillCount: sum("partialFillCount"),
    cancelledRemainderQuantity: sum("cancelledRemainderQuantity"),
    rejectionCount: sum("rejectionCount"),
    feesPaid: sum("feesPaid"),
    spreadCost: sum("spreadCost"),
    slippageCost: sum("slippageCost"),
    totalTradingCost: sum("totalTradingCost"),
    turnoverFractionOfInitialEquityAcrossWindows: turnover,
    meanTurnoverFractionOfInitialEquityPerWindow: passedWindows.length ? turnover / passedWindows.length : 0,
    meanExposureFractionPerTestWindow: passedWindows.length ? sum("exposureFractionOfTestWindow") / passedWindows.length : 0
  };
}

function rebuildBoundaries(candles, windows, evaluationCandleCount = candles.length) {
  const { trainingCandles, validationCandles, testCandles, stepCandles } = windows;
  const purgeCandles = windows.labelHorizonCandles ?? 0;
  const embargoCandles = windows.embargoCandles ?? windows.boundaryGapCandles ?? 0;
  const gap = purgeCandles + embargoCandles;
  const boundaries = [];
  let base = 0;
  while (true) {
    const trainingStartIndex = base;
    const trainingEndIndex = trainingStartIndex + trainingCandles - 1;
    const hasValidation = validationCandles > 0;
    const validationStartIndex = hasValidation ? trainingEndIndex + 1 + gap : null;
    const validationEndIndex = hasValidation ? validationStartIndex + validationCandles - 1 : null;
    const testStartIndex = (hasValidation ? validationEndIndex : trainingEndIndex) + 1 + gap;
    const testEndIndex = testStartIndex + testCandles - 1;
    if (testEndIndex >= evaluationCandleCount) break;
    boundaries.push({ trainingStartIndex, trainingEndIndex, validationStartIndex, validationEndIndex, testStartIndex, testEndIndex });
    base += stepCandles;
  }
  return boundaries;
}

const EXPECTED_RISK_METRIC_CONTRACT = "ALPHA_GAUNTLET_WINDOW_RISK_METRICS_V1";
const EXPECTED_HAC_MINIMUM_WINDOWS = 8;
const EXPECTED_HAC_Z_95 = 1.959963984540054;
const EXPECTED_DRAWDOWN_CONVENTION = "PEAK_TO_TROUGH_FRACTION_OF_SEQUENTIALLY_COMPOUNDED_PASS_TEST_MARK_TO_MARKET_EQUITY";

function deriveMeanReturnInterval(values) {
  const count = values.length;
  const interval = {
    method: "NEWEY_WEST_BARTLETT_NORMAL_95",
    confidenceLevel: 0.95,
    minimumTestWindows: EXPECTED_HAC_MINIMUM_WINDOWS,
    zCriticalValue: EXPECTED_HAC_Z_95,
    sampleCount: count,
    bandwidth: null,
    standardError: null,
    tStatisticMethod: "MEAN_DIVIDED_BY_NEWEY_WEST_BARTLETT_STANDARD_ERROR",
    tStatistic: null,
    tStatisticUse: "DESCRIPTIVE_ONLY; NO_P_VALUE_OR_PROMOTION_GATE",
    lowerBound: null,
    upperBound: null
  };
  if (count < EXPECTED_HAC_MINIMUM_WINDOWS) return { ...interval, status: "INSUFFICIENT_TEST_WINDOWS" };
  const average = values.reduce((total, value) => total + value, 0) / count;
  const residuals = values.map((value) => value - average);
  const bandwidth = Math.min(count - 1, Math.floor(4 * (count / 100) ** (2 / 9)));
  let covarianceSum = 0;
  for (let lag = 0; lag <= bandwidth; lag += 1) {
    let covariance = 0;
    const firstIndex = lag;
    for (let index = firstIndex; index < count; index += 1) covariance += residuals[index] * residuals[index - lag];
    covariance /= count;
    const weight = lag === 0 ? 1 : 1 - lag / (bandwidth + 1);
    covarianceSum += (lag === 0 ? 1 : 2) * weight * covariance;
  }
  if (!(covarianceSum > 0) || !Number.isFinite(covarianceSum)) {
    return { ...interval, status: "NON_POSITIVE_LONG_RUN_VARIANCE", bandwidth };
  }
  const error = Math.sqrt(covarianceSum / count);
  const tStatistic = average / error;
  if (!Number.isFinite(tStatistic)) return { ...interval, status: "NON_FINITE_T_STATISTIC", bandwidth, standardError: error };
  const margin = EXPECTED_HAC_Z_95 * error;
  return {
    ...interval,
    status: "AVAILABLE",
    bandwidth,
    standardError: error,
    tStatistic,
    lowerBound: average - margin,
    upperBound: average + margin
  };
}

function verifyAggregateRiskMetrics(request, result, passedWindows, errors) {
  const reported = result.aggregate?.riskMetrics;
  if (reported == null) {
    errors.push("aggregate riskMetrics is missing");
    return;
  }
  const returns = passedWindows.map((window) => window.test?.summary?.totalReturn);
  if (returns.some((value) => !Number.isFinite(value))) {
    errors.push("PASS test-window total returns must be finite for risk metrics");
    return;
  }
  const count = returns.length;
  const mean = count ? returns.reduce((total, value) => total + value, 0) / count : null;
  const sampleDeviation = count > 1
    ? Math.sqrt(returns.reduce((total, value) => total + (value - mean) ** 2, 0) / (count - 1))
    : null;
  let downsideSquares = 0;
  for (const value of returns) downsideSquares += Math.min(0, value) ** 2;
  const downsideDeviation = count ? Math.sqrt(downsideSquares / count) : null;
  const expectedInterval = deriveMeanReturnInterval(returns);
  const expected = {
    contractId: EXPECTED_RISK_METRIC_CONTRACT,
    returnBasis: "PASS_TEST_WINDOW_NET_MARK_TO_MARKET_TOTAL_RETURN",
    observationUnit: "FIXED_LENGTH_TEST_WINDOW",
    testWindowCandles: request?.windows?.testCandles,
    candleInterval: request?.candles?.[0]?.interval ?? null,
    annualized: false,
    riskFreeReturnPerWindow: 0,
    downsideTargetReturnPerWindow: 0,
    sampleCount: count,
    meanReturnPerWindow: mean,
    sampleStandardDeviationPerWindow: sampleDeviation,
    sharpeRatio: sampleDeviation != null && sampleDeviation > 0 ? mean / sampleDeviation : null,
    downsideDeviationPerWindow: downsideDeviation,
    sortinoRatio: downsideDeviation != null && downsideDeviation > 0 ? mean / downsideDeviation : null,
    meanReturnInterval95Hac: expectedInterval
  };
  for (const key of ["contractId", "returnBasis", "observationUnit", "testWindowCandles", "candleInterval", "annualized", "riskFreeReturnPerWindow", "downsideTargetReturnPerWindow", "sampleCount"]) {
    if (reported[key] !== expected[key]) errors.push(`aggregate riskMetrics.${key} does not match its declared return basis`);
  }
  for (const key of ["meanReturnPerWindow", "sampleStandardDeviationPerWindow", "sharpeRatio", "downsideDeviationPerWindow", "sortinoRatio"]) {
    if (!sameMetric(reported[key], expected[key])) errors.push(`aggregate riskMetrics.${key} mismatch`);
  }
  const actualInterval = reported.meanReturnInterval95Hac;
  if (actualInterval == null) {
    errors.push("aggregate riskMetrics.meanReturnInterval95Hac is missing");
  } else {
    for (const key of ["method", "status", "confidenceLevel", "minimumTestWindows", "zCriticalValue", "sampleCount", "bandwidth", "tStatisticMethod", "tStatisticUse"]) {
      if (actualInterval[key] !== expectedInterval[key]) errors.push(`aggregate riskMetrics.meanReturnInterval95Hac.${key} mismatch`);
    }
    for (const key of ["standardError", "tStatistic", "lowerBound", "upperBound"]) {
      if (!sameMetric(actualInterval[key], expectedInterval[key])) errors.push(`aggregate riskMetrics.meanReturnInterval95Hac.${key} mismatch`);
    }
  }
  if (reported.sampleCount !== count) errors.push(`aggregate riskMetrics.sampleCount mismatch: recomputed ${count}, result reports ${reported.sampleCount}`);
  if (!sameMetric(result.aggregate?.averageTestReturn, mean ?? 0)) errors.push("aggregate averageTestReturn mismatch");
}

function verifyAggregateDrawdown(request, result, passedWindows, errors) {
  if (result.aggregate?.maxDrawdownConvention !== EXPECTED_DRAWDOWN_CONVENTION) {
    errors.push("aggregate maxDrawdownConvention is missing or unsupported");
  }
  let sequentialCapital = request?.execution?.initialCash;
  let runningPeak = null;
  let largestDrawdown = 0;
  for (const window of passedWindows) {
    const summary = window.test?.summary;
    const curve = window.test?.equityCurve;
    if (!Number.isFinite(sequentialCapital) || sequentialCapital <= 0
      || !Number.isFinite(summary?.initialEquity) || summary.initialEquity <= 0
      || !Number.isFinite(summary?.finalEquity) || summary.finalEquity < 0
      || !Array.isArray(curve) || curve.length === 0) {
      errors.push(`window ${window.index} test equity curve is unavailable for aggregate drawdown`);
      continue;
    }
    const impliedReturn = summary.finalEquity / summary.initialEquity - 1;
    if (!sameMetric(summary.totalReturn, impliedReturn)) errors.push(`window ${window.index} totalReturn does not match its start and end equity`);
    let previousTimestamp = -Infinity;
    for (const point of curve) {
      if (!Number.isFinite(point.timestamp) || point.timestamp <= previousTimestamp || !Number.isFinite(point.equity) || point.equity < 0) {
        errors.push(`window ${window.index} test equity curve is not finite, non-negative, and strictly ordered`);
        break;
      }
      previousTimestamp = point.timestamp;
      const chainedEquity = sequentialCapital * (point.equity / summary.initialEquity);
      runningPeak = runningPeak == null ? chainedEquity : Math.max(runningPeak, chainedEquity);
      if (runningPeak > 0) largestDrawdown = Math.max(largestDrawdown, (runningPeak - chainedEquity) / runningPeak);
    }
    sequentialCapital *= summary.finalEquity / summary.initialEquity;
  }
  if (!sameMetric(result.aggregate?.aggregateMaxDrawdown, largestDrawdown)) {
    errors.push(`aggregate aggregateMaxDrawdown mismatch: recomputed ${largestDrawdown}, result reports ${result.aggregate?.aggregateMaxDrawdown}`);
  }
}

function validRegimeConfig(config) {
  if (config == null || typeof config !== "object" || Array.isArray(config)) return false;
  const integerFields = ["trendLookback", "volatilityLookback", "liquidityLookback", "minimumSamples"];
  if (!integerFields.every((field) => Number.isSafeInteger(config[field]) && config[field] > 0)) return false;
  const thresholdFields = ["trendThreshold", "lowVolatilityThreshold", "highVolatilityThreshold", "lowLiquidityThreshold", "highLiquidityThreshold"];
  if (!thresholdFields.every((field) => Number.isFinite(config[field]) && config[field] >= 0)) return false;
  return config.lowVolatilityThreshold <= config.highVolatilityThreshold
    && config.lowLiquidityThreshold <= config.highLiquidityThreshold
    && typeof config.classifierVersion === "string"
    && config.classifierVersion.trim().length > 0;
}

function deriveRegimeClassifierId(config) {
  // Keep the upstream marketRegime canonical field order, but derive this hash here
  // instead of loading the production classifier into the independent verifier.
  const canonicalConfig = JSON.stringify({
    trendLookback: config.trendLookback,
    volatilityLookback: config.volatilityLookback,
    liquidityLookback: config.liquidityLookback,
    trendThreshold: config.trendThreshold,
    lowVolatilityThreshold: config.lowVolatilityThreshold,
    highVolatilityThreshold: config.highVolatilityThreshold,
    lowLiquidityThreshold: config.lowLiquidityThreshold,
    highLiquidityThreshold: config.highLiquidityThreshold,
    minimumSamples: config.minimumSamples,
    classifierVersion: config.classifierVersion
  });
  return createHash("sha256").update(canonicalConfig, "utf8").digest("hex");
}

function independentlyDeriveRegimeContext(candles, boundaries, config, classifierId) {
  const sourceEndIndex = boundaries.validationEndIndex ?? boundaries.trainingEndIndex;
  const testCandle = candles[boundaries.testStartIndex];
  const sourceCandle = candles[sourceEndIndex];
  if (!testCandle || !sourceCandle) return null;
  const returnsStart = sourceEndIndex - config.trendLookback;
  const volatilityStart = sourceEndIndex - config.volatilityLookback;
  const liquidityStart = sourceEndIndex - config.liquidityLookback;

  const returnLookback = returnsStart >= 0 && sourceEndIndex >= config.minimumSamples
    ? Math.log(sourceCandle.close / candles[returnsStart].close)
    : null;
  let realizedVolatility = null;
  if (volatilityStart >= 0 && sourceEndIndex >= config.minimumSamples) {
    const returns = [];
    for (let index = volatilityStart + 1; index <= sourceEndIndex; index += 1) {
      returns.push(Math.log(candles[index].close / candles[index - 1].close));
    }
    const average = returns.reduce((sum, value) => sum + value, 0) / returns.length;
    realizedVolatility = Math.sqrt(returns.reduce((sum, value) => sum + (value - average) ** 2, 0) / returns.length);
  }
  let volumeRatio = null;
  if (liquidityStart >= 0 && sourceEndIndex >= config.minimumSamples) {
    const priorVolumes = candles.slice(liquidityStart, sourceEndIndex).map((candle) => candle.volume);
    if (priorVolumes.length > 0 && priorVolumes.every((value) => Number.isFinite(value) && value >= 0)) {
      const averageVolume = priorVolumes.reduce((sum, value) => sum + value, 0) / priorVolumes.length;
      if (averageVolume > 0) volumeRatio = sourceCandle.volume / averageVolume;
    }
  }

  const trend = returnLookback == null ? "UNKNOWN"
    : returnLookback > config.trendThreshold ? "UP_TREND"
      : returnLookback < -config.trendThreshold ? "DOWN_TREND" : "RANGE";
  const volatility = realizedVolatility == null ? "UNKNOWN"
    : realizedVolatility < config.lowVolatilityThreshold ? "LOW_VOLATILITY"
      : realizedVolatility > config.highVolatilityThreshold ? "HIGH_VOLATILITY" : "NORMAL_VOLATILITY";
  const liquidity = volumeRatio == null ? "UNKNOWN"
    : volumeRatio < config.lowLiquidityThreshold ? "LOW_LIQUIDITY"
      : volumeRatio > config.highLiquidityThreshold ? "HIGH_LIQUIDITY" : "NORMAL_LIQUIDITY";

  return {
    contractId: REGIME_SPLIT_CONTRACT_ID,
    classifierId,
    classifierVersion: config.classifierVersion,
    attribution: "LAST_PRE_TEST_SCORED_CLOSE_TRAILING_ONLY",
    sourceEndIndex,
    sourceCloseTime: sourceCandle.closeTime,
    testStartTime: testCandle.openTime,
    trend,
    volatility,
    liquidity,
    confidence: [trend, volatility, liquidity].filter((value) => value !== "UNKNOWN").length / 3,
    evidence: { returnLookback, realizedVolatility, volumeRatio }
  };
}

function verifyRegimeSplit(request, result, boundaries, errors) {
  const declaration = request?.regimeSplit;
  const config = declaration?.classifierConfig;
  if (config !== undefined && !validRegimeConfig(config)) return;

  const classifierId = config ? deriveRegimeClassifierId(config) : null;
  const expectedContexts = [];
  for (let index = 0; index < result.windows.length; index += 1) {
    const window = result.windows[index];
    const boundary = boundaries[index];
    const expected = config && boundary ? independentlyDeriveRegimeContext(request.candles, boundary, config, classifierId) : null;
    expectedContexts.push(expected);
    const actual = window.regimeContext ?? null;
    if (canonicalHash(actual) !== canonicalHash(expected)) errors.push(`window ${window.index}: regimeContext does not match independently derived pre-test state`);
    if (expected && Number.isFinite(expected.sourceCloseTime) && Number.isFinite(expected.testStartTime)
      && expected.sourceCloseTime > expected.testStartTime) {
      errors.push(`window ${window.index}: regime source close occurs after test start`);
    }
  }

  const passed = result.windows.filter((window) => window.status === "PASS");
  let expectedSummary;
  if (!config) {
    expectedSummary = {
      contractId: REGIME_SPLIT_CONTRACT_ID,
      status: "NOT_CONFIGURED",
      classifierId: null,
      classifierConfigSha256: null,
      attribution: "LAST_PRE_TEST_SCORED_CLOSE_TRAILING_ONLY",
      inputBasis: "CLOSED_OHLCV; LIQUIDITY_IS_VOLUME_RATIO_PROXY_NOT_ORDER_BOOK",
      windowCount: result.windows.length,
      passedWindowCount: passed.length,
      classifiedWindowCount: 0,
      unknownWindowCount: 0,
      byRegime: {}
    };
  } else {
    const groups = new Map();
    let unknownWindowCount = 0;
    let classifiedWindowCount = 0;
    for (let index = 0; index < result.windows.length; index += 1) {
      const context = expectedContexts[index];
      if (!context) continue;
      classifiedWindowCount += 1;
      if (context.trend === "UNKNOWN" || context.volatility === "UNKNOWN" || context.liquidity === "UNKNOWN") unknownWindowCount += 1;
      const window = result.windows[index];
      if (window.status !== "PASS") continue;
      const key = `${context.trend}|${context.volatility}|${context.liquidity}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(window);
    }
    const byRegime = {};
    for (const [key, group] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      const returns = group.map((window) => window.test.summary.totalReturn);
      const sorted = [...returns].sort((left, right) => left - right);
      let multiplier = 1;
      for (const value of returns) multiplier *= 1 + value;
      byRegime[key] = {
        windowCount: group.length,
        positiveWindowCount: returns.filter((value) => value > 0).length,
        meanNetReturn: returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length : null,
        compoundedNetReturn: multiplier - 1,
        worstWindowNetReturn: sorted.length ? sorted[0] : null,
        bestWindowNetReturn: sorted.length ? sorted[sorted.length - 1] : null,
        maxWindowDrawdown: Math.max(...group.map((window) => window.test.summary.maxDrawdown)),
        totalTrades: group.reduce((sum, window) => sum + window.test.summary.tradeCount, 0),
        totalFees: group.reduce((sum, window) => sum + window.test.summary.fees, 0),
        totalTradingCost: group.reduce((sum, window) => sum + window.test.summary.totalTradingCost, 0)
      };
    }
    const missingContext = result.windows.length - classifiedWindowCount;
    expectedSummary = {
      contractId: REGIME_SPLIT_CONTRACT_ID,
      status: passed.length === 0 ? "NO_PASS_WINDOWS" : (missingContext > 0 || unknownWindowCount > 0 ? "PARTIAL_UNKNOWN" : "REPORTED"),
      classifierId,
      classifierConfigSha256: canonicalHash(config),
      attribution: "LAST_PRE_TEST_SCORED_CLOSE_TRAILING_ONLY",
      inputBasis: "CLOSED_OHLCV; LIQUIDITY_IS_VOLUME_RATIO_PROXY_NOT_ORDER_BOOK",
      windowCount: result.windows.length,
      passedWindowCount: passed.length,
      classifiedWindowCount,
      unknownWindowCount,
      byRegime
    };
  }
  if (result.aggregate?.regimeSplit == null
    || canonicalHash(result.aggregate.regimeSplit) !== canonicalHash(expectedSummary)) {
    errors.push("aggregate regimeSplit does not match the independently recomputed pre-test groups");
  }
}

function verifyCandidateMode(request, result, errors) {
  const candidateMode = request?.candidateMode ?? GRID_SEARCH_CANDIDATE_MODE;
  if (candidateMode !== GRID_SEARCH_CANDIDATE_MODE && candidateMode !== FIXED_SMA_5_20_CANDIDATE_MODE) {
    errors.push(`request candidateMode is unsupported: ${candidateMode}`);
  }
  const grid = request?.parameterGrid;
  if (!Array.isArray(grid)) {
    errors.push("request parameterGrid must be an array");
  } else if (candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE) {
    if (grid.length !== 1 || grid[0]?.shortWindow !== 5 || grid[0]?.longWindow !== 20) {
      errors.push("FIXED_SMA_5_20 requires exactly one parameterGrid candidate with shortWindow 5 and longWindow 20");
    }
  } else if (grid.length < 4 || grid.length > 12) {
    errors.push("GRID_SEARCH parameterGrid must contain between 4 and 12 candidates");
  }
  if (result?.candidateMode !== undefined && result.candidateMode !== candidateMode) errors.push("result candidateMode does not match the request");
  if ((request?.candidateMode !== undefined || candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE)
    && result?.candidateMode !== candidateMode) errors.push("result candidateMode is missing or does not match the request");
  return candidateMode;
}

function verifyLookAccounting(request, result, boundaries, errors, candidateMode) {
  const candidateCount = Array.isArray(request?.parameterGrid) ? request.parameterGrid.length : 0;
  const validationLimitPerWindow = (request?.windows?.validationCandles ?? 0) > 0 ? Math.min(3, candidateCount) : 0;
  const fixedParameterBenchmarkEvaluations = candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE ? 0 : boundaries.length;
  const declaredLookCount = boundaries.length * (candidateCount * 2 + validationLimitPerWindow) + fixedParameterBenchmarkEvaluations;
  let trainingCandidateEvaluations = 0;
  let validationCandidateEvaluations = 0;
  let selectedTestCandidateEvaluations = 0;
  let allCandidateOosEvaluations = 0;
  for (const window of result.windows) {
    const evaluations = Array.isArray(window.candidateEvaluations) ? window.candidateEvaluations : [];
    const candidateKeys = evaluations.map((candidate) => `${candidate.shortWindow}/${candidate.longWindow}`);
    const expectedKeys = (request.parameterGrid ?? []).map((candidate) => `${candidate.shortWindow}/${candidate.longWindow}`);
    if (candidateKeys.length !== expectedKeys.length || new Set(candidateKeys).size !== expectedKeys.length
      || expectedKeys.some((key) => !candidateKeys.includes(key))) {
      errors.push(`window ${window.index}: candidateEvaluations do not account for the declared parameter grid`);
    }
    const validationCount = validationLimitPerWindow > 0
      ? Math.min(3, evaluations.filter((candidate) => candidate.eligible).length)
      : 0;
    const selectedTestCount = window.status === "PASS" ? 1 : 0;
    const expectedCounts = {
      trainingCandidates: candidateCount,
      validationCandidates: validationCount,
      selectedTestCandidate: selectedTestCount,
      allCandidateOosEvaluations: window.status === "PASS" ? candidateCount : 0
    };
    if (canonicalHash(window.selectionLookCounts ?? null) !== canonicalHash(expectedCounts)) {
      errors.push(`window ${window.index}: selectionLookCounts mismatch`);
    }
    const expectedOosCount = window.status === "PASS" ? candidateCount : 0;
    if ((window.oosCandidateEvaluations?.length ?? 0) !== expectedOosCount) {
      errors.push(`window ${window.index}: oosCandidateEvaluations do not match the declared candidate grid`);
    }
    if (window.status === "PASS") {
      const oosKeys = (window.oosCandidateEvaluations ?? []).map((candidate) => `${candidate.shortWindow}/${candidate.longWindow}`);
      const sortedExpectedKeys = [...expectedKeys].sort((left, right) => {
        const [leftShort, leftLong] = left.split("/").map(Number);
        const [rightShort, rightLong] = right.split("/").map(Number);
        return leftShort - rightShort || leftLong - rightLong;
      });
      if (new Set(oosKeys).size !== oosKeys.length || canonicalHash(oosKeys) !== canonicalHash(sortedExpectedKeys)) {
        errors.push(`window ${window.index}: oosCandidateEvaluations do not match the canonical parameter-grid order`);
      }
    }
    trainingCandidateEvaluations += evaluations.length;
    validationCandidateEvaluations += validationCount;
    selectedTestCandidateEvaluations += selectedTestCount;
    allCandidateOosEvaluations += window.oosCandidateEvaluations?.length ?? 0;
  }
  const observedLookCount = trainingCandidateEvaluations + validationCandidateEvaluations
    + allCandidateOosEvaluations + fixedParameterBenchmarkEvaluations;
  const expected = {
    contractId: LOOK_ACCOUNTING_CONTRACT_ID,
    basis: "MODEL_BACKTEST_RUNS; CASH_AND_BUY_HOLD_ARE_REFERENCE_BASELINES_NOT_SEARCHED_CANDIDATES",
    declaredLookCount,
    observedLookCount,
    trainingCandidateEvaluations,
    validationCandidateEvaluations,
    selectedTestCandidateEvaluations,
    allCandidateOosEvaluations,
    fixedParameterBenchmarkEvaluations,
    plannedWindowCount: boundaries.length,
    candidateCount,
    validationLimitPerWindow,
    correctionStatus: "CUMULATIVE_ALPHA_SPENDING_AND_PBO_RECORDED_SEPARATELY"
  };
  if (canonicalHash(result.aggregate?.lookAccounting ?? null) !== canonicalHash(expected)) {
    errors.push("aggregate lookAccounting does not match the independently recomputed evaluation counts");
  }
  const expectedLookAccountingPolicy = candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE
    ? EXPECTED_FIXED_CANDIDATE_LOOK_ACCOUNTING_POLICY
    : EXPECTED_GRID_SEARCH_LOOK_ACCOUNTING_POLICY;
  if (result.windowPlan?.lookAccountingPolicy !== expectedLookAccountingPolicy
    || result.windowPlan?.declaredLookCount !== declaredLookCount) {
    errors.push("windowPlan does not match the predeclared evaluation-look schedule");
  }
}

function verifySearchAdjustment(request, result, options, errors) {
  const candidateCount = Array.isArray(request?.parameterGrid) ? request.parameterGrid.length : 0;
  const sortedGrid = [...(request?.parameterGrid ?? [])].sort((left, right) => left.shortWindow - right.shortWindow || left.longWindow - right.longWindow);
  let matrix = null;
  const allWindowsPassed = Array.isArray(result.windows) && result.windows.length > 0
    && result.windows.every((window) => window.status === "PASS");
  for (let index = 0; index < (result.windows?.length ?? 0); index += 1) {
    if (result.windows[index]?.index !== index) errors.push(`window ${index}: result window index is not canonical`);
  }
  if (allWindowsPassed) {
    const windowRows = sortedGrid.map((candidate) => {
      const candidateId = `${candidate.shortWindow}/${candidate.longWindow}`;
      const returns = [];
      for (const window of result.windows) {
        const rows = window.oosCandidateEvaluations;
        const row = Array.isArray(rows) ? rows.find((entry) => entry.candidateId === candidateId) : null;
        if (!row || row.shortWindow !== candidate.shortWindow || row.longWindow !== candidate.longWindow
          || !Number.isFinite(row.netReturn)) {
          errors.push(`window ${window.index}: OOS matrix is missing candidate ${candidateId}`);
          return { candidateId, returns: [] };
        }
        if (candidate.shortWindow === window.selectedParameter?.shortWindow
          && candidate.longWindow === window.selectedParameter?.longWindow
          && Math.abs(row.netReturn - window.test?.summary?.totalReturn) > 1e-9) {
          errors.push(`window ${window.index}: selected candidate OOS return does not match the selected test summary`);
        }
        returns.push(row.netReturn);
      }
      return { candidateId, returns };
    });
    if (!errors.some((message) => message.includes("OOS matrix is missing candidate"))) {
      matrix = makeMatrix(windowRows, result.windows.map((_, index) => index), candidateCount);
    }
  }
  const verifiedFamilywiseLookCounts = getVerifiedFamilywiseLookCounts(options);
  const priorDeclaredLookCount = verifiedFamilywiseLookCounts?.priorDeclaredLookCount ?? options.priorDeclaredLookCount ?? 0;
  const priorLookCountFallbackRows = verifiedFamilywiseLookCounts?.priorLookCountFallbackRows ?? options.priorLookCountFallbackRows ?? 0;
  if (result.searchAdjustment?.familywise?.currentDeclaredLookCount !== candidateCount) {
    errors.push("searchAdjustment currentDeclaredLookCount does not match the declared parameter grid");
  }
  errors.push(...compareExpectedAdjustment({
    actual: result.searchAdjustment,
    matrix,
    declaredCount: candidateCount,
    runStatus: result.status,
    priorDeclaredLookCount,
    priorLookCountFallbackRows,
    verifiedFamilywiseLookCounts,
    pboModule: loadSearchAdjustedEvidence(options.repositoryRoot)
  }));
  if (result.searchAdjustment == null || result.hashes?.searchAdjustmentSha256 !== canonicalHash(result.searchAdjustment)) {
    errors.push("searchAdjustmentSha256 mismatch");
  }
}

function verifyWalkForwardResult(request, result, options = {}) {
  if (request?.schemaVersion === 2) {
    const { verifyMultiMarketWalkForwardResult } = require("./walk-forward-multi-market-verifier.js");
    return verifyMultiMarketWalkForwardResult(request, result, options, verifyWalkForwardResult);
  }
  const errors = [];

  if (!result || result.status === undefined) { errors.push("result is missing a status field"); return verificationResult(errors); }
  const candidateMode = verifyCandidateMode(request, result, errors);
  if (result.researchConclusion !== "EXPLORATION_ONLY") errors.push("researchConclusion must remain EXPLORATION_ONLY");
  if (result.promotionEligible !== false) errors.push("promotionEligible must remain false");
  verifyExecutionCostBasis(request, result, errors);
  verifyExecutionFillContract(request, result, errors);
  const requestWindows = request?.windows ?? {};
  const requestCandles = Array.isArray(request?.candles) ? request.candles : [];
  const regimeDeclaration = request?.regimeSplit;
  if (regimeDeclaration !== undefined && (regimeDeclaration == null || typeof regimeDeclaration !== "object" || Array.isArray(regimeDeclaration))) {
    errors.push("request regimeSplit must be an object when supplied");
  } else if (regimeDeclaration) {
    if (regimeDeclaration.required !== undefined && typeof regimeDeclaration.required !== "boolean") errors.push("request regimeSplit.required must be a boolean");
    if (regimeDeclaration.required === true && regimeDeclaration.classifierConfig === undefined) errors.push("request regimeSplit.classifierConfig is required when regimeSplit.required is true");
    if (regimeDeclaration.classifierConfig !== undefined && !validRegimeConfig(regimeDeclaration.classifierConfig)) errors.push("request regimeSplit.classifierConfig is invalid");
  }
  const declaredUntouchedOosTailCandles = requestWindows.untouchedOosTailCandles;
  const untouchedOosTailCandles = declaredUntouchedOosTailCandles === undefined ? 0 : declaredUntouchedOosTailCandles;
  if (!Number.isSafeInteger(untouchedOosTailCandles) || untouchedOosTailCandles < 0) {
    errors.push("request untouchedOosTailCandles must be a non-negative safe integer");
  }
  if (requestWindows.requireUntouchedOosTail !== undefined && typeof requestWindows.requireUntouchedOosTail !== "boolean") {
    errors.push("request requireUntouchedOosTail must be a boolean");
  }
  if (requestWindows.requireLabelHorizon !== undefined && typeof requestWindows.requireLabelHorizon !== "boolean") {
    errors.push("request requireLabelHorizon must be a boolean");
  }
  if (requestWindows.requireLabelHorizon === true
    && (!Number.isSafeInteger(requestWindows.labelHorizonCandles) || requestWindows.labelHorizonCandles <= 0)) {
    errors.push("request requires a positive label horizon when requireLabelHorizon is true");
  }
  if (requestWindows.requireUntouchedOosTail === true && untouchedOosTailCandles <= 0) {
    errors.push("request requires a positive untouched OOS tail reserve");
  }
  if (untouchedOosTailCandles > 0 && untouchedOosTailCandles >= requestCandles.length) {
    errors.push("request untouched OOS tail must leave at least one evaluation candle");
  }
  if (result.status === "FAIL" && (result.windows?.length ?? 0) === 0) return verificationResult(errors, { note: "request-level validation failure; nothing further to verify" });
  verifyFillSummaries(result, errors);

  const candles = request.candles;
  const evaluationCandleCount = candles.length - untouchedOosTailCandles;
  const boundaries = rebuildBoundaries(candles, request.windows, evaluationCandleCount);
  const expectedPurge = request.windows.labelHorizonCandles ?? 0;
  const expectedEmbargo = request.windows.embargoCandles ?? request.windows.boundaryGapCandles ?? 0;
  const expectedGap = expectedPurge + expectedEmbargo;
  const enforceTestWindowSeparation = request.windows.labelHorizonCandles !== undefined || request.windows.embargoCandles !== undefined || request.windows.boundaryGapCandles !== undefined || request.windows.requireLabelHorizon === true;
  if (result.windowPlan.labelHorizonCandles !== (request.windows.labelHorizonCandles ?? null)) errors.push("windowPlan labelHorizonCandles does not match the request");
  if (result.windowPlan.requireLabelHorizon !== (request.windows.requireLabelHorizon ?? false)) errors.push("windowPlan requireLabelHorizon does not match the request");
  if (result.windowPlan.purgeCandles !== expectedPurge) errors.push("windowPlan purgeCandles does not match the declared label horizon");
  if (result.windowPlan.embargoCandles !== expectedEmbargo) errors.push("windowPlan embargoCandles does not match the request");
  if (result.windowPlan.effectiveGapCandles !== expectedGap) errors.push("windowPlan effectiveGapCandles does not match purge plus embargo");
  if (result.windowPlan.boundaryGapCandles !== request.windows.boundaryGapCandles) {
    errors.push("windowPlan boundaryGapCandles does not match the request");
  }
  if (result.windowPlan.untouchedOosTailCandles !== untouchedOosTailCandles) errors.push("windowPlan untouchedOosTailCandles does not match the request");
  if (result.windowPlan.evaluationCandleCount !== evaluationCandleCount) errors.push("windowPlan evaluationCandleCount does not exclude the reserved OOS tail");
  if (result.windowPlan.requireUntouchedOosTail !== (request.windows.requireUntouchedOosTail ?? false)) errors.push("windowPlan requireUntouchedOosTail does not match the request");
  if (result.windowPlan.strategyWarmupPolicy == null || canonicalHash(result.windowPlan.strategyWarmupPolicy) !== canonicalHash(EXPECTED_STRATEGY_WARMUP_POLICY)) errors.push("windowPlan strategyWarmupPolicy does not match the fixed prior-scored-segment policy");
  const expectedTailReserve = {
    status: untouchedOosTailCandles > 0 ? "UNTOUCHED" : "NOT_CONFIGURED",
    candleCount: untouchedOosTailCandles
  };
  if (result.untouchedOosTail == null || canonicalHash(result.untouchedOosTail) !== canonicalHash(expectedTailReserve)) errors.push("untouchedOosTail does not match the declared reserve");
  if (boundaries.length !== result.windowPlan.totalWindows) errors.push(`window count mismatch: independently derived ${boundaries.length}, result reports ${result.windowPlan.totalWindows}`);

  for (let index = 0; index < boundaries.length; index += 1) {
    const expected = boundaries[index];
    const actual = result.windows[index]?.boundaries;
    if (!actual) { errors.push(`missing window at index ${index}`); continue; }
    if (actual.testEndIndex >= evaluationCandleCount) errors.push(`window ${index}: test outcome overlaps the reserved untouched OOS tail`);
    for (const key of ["trainingStartIndex", "trainingEndIndex", "validationStartIndex", "validationEndIndex", "testStartIndex", "testEndIndex"]) {
      if (expected[key] !== actual[key]) errors.push(`window ${index} boundary ${key} mismatch: expected ${expected[key]}, got ${actual[key]}`);
    }
    if (actual.purgeCandles !== expectedPurge) errors.push(`window ${index}: recorded purgeCandles does not match the label horizon`);
    if (actual.embargoCandles !== expectedEmbargo) errors.push(`window ${index}: recorded embargoCandles does not match the request`);
    // No-overlap invariant, checked independently of how the runner derived indices.
    if (actual.validationStartIndex != null && actual.validationStartIndex <= actual.trainingEndIndex) errors.push(`window ${index}: validation overlaps training`);
    if (actual.testStartIndex <= actual.trainingEndIndex) errors.push(`window ${index}: test overlaps training`);
    if (actual.validationEndIndex != null && actual.testStartIndex <= actual.validationEndIndex) errors.push(`window ${index}: test overlaps validation`);
    if (actual.validationStartIndex != null && actual.trainingEndIndex + expectedPurge >= actual.validationStartIndex) errors.push(`window ${index}: training label horizon reaches validation`);
    if (actual.validationEndIndex != null && actual.validationEndIndex + expectedPurge >= actual.testStartIndex) errors.push(`window ${index}: validation label horizon reaches test`);
    if (actual.validationStartIndex == null && actual.trainingEndIndex + expectedPurge >= actual.testStartIndex) errors.push(`window ${index}: training label horizon reaches test`);
  }
  verifyRegimeSplit(request, result, boundaries, errors);
  verifyLookAccounting(request, result, boundaries, errors, candidateMode);
  verifySearchAdjustment(request, result, options, errors);
  for (let index = 1; index < result.windows.length; index += 1) {
    const prior = result.windows[index - 1]?.boundaries;
    const current = result.windows[index]?.boundaries;
    if (enforceTestWindowSeparation && prior && current && prior.testEndIndex + expectedPurge + expectedEmbargo >= current.testStartIndex) {
      errors.push(`window ${index}: prior test label horizon or embargo reaches the next test window`);
    }
  }

  // Parameter grid completeness: every selected parameter must actually be a member of
  // the declared, canonically-sorted parameter grid (guards against a corrupted result
  // claiming a selection that was never a candidate).
  const gridKeys = new Set(request.parameterGrid.map((p) => `${p.shortWindow}/${p.longWindow}`));
  for (const window of result.windows) {
    if (window.status !== "PASS") continue;
    verifyTradeMetrics(window.training?.summary, errors, `window ${window.index} training`);
    if (window.validation != null) verifyTradeMetrics(window.validation.summary, errors, `window ${window.index} validation`);
    verifyTradeMetrics(window.test?.summary, errors, `window ${window.index} test`);
    const key = `${window.selectedParameter.shortWindow}/${window.selectedParameter.longWindow}`;
    if (!gridKeys.has(key)) errors.push(`window ${window.index}: selected parameter ${key} is not in the declared parameterGrid`);
    // Re-derive the tie-break winner independently from the window's own recorded
    // candidateEvaluations and confirm no eligible candidate scores strictly higher.
    const eligible = window.candidateEvaluations.filter((c) => c.eligible);
    const bestScore = Math.max(...eligible.map((c) => c.score));
    const selectedScore = eligible.find((c) => c.shortWindow === window.selectedParameter.shortWindow && c.longWindow === window.selectedParameter.longWindow)?.score;
    if (window.validation == null && selectedScore != null && selectedScore < bestScore - 1e-9) {
      errors.push(`window ${window.index}: a higher-scoring eligible candidate (${bestScore}) was not selected (selected score ${selectedScore}) though no validation window was configured`);
    }
  }

  // Independent aggregate compounding recomputation (separate loop, separate formula
  // construction from the runner's compoundedSequence, though the underlying math is
  // necessarily the same product-of-(1+r) definition -- what matters is that it is
  // recomputed from the per-window recorded returns, not copied from result.aggregate).
  const passed = result.windows.filter((w) => w.status === "PASS");
  verifyAggregateRiskMetrics(request, result, passed, errors);
  verifyAggregateDrawdown(request, result, passed, errors);
  let multiplier = 1;
  for (const window of passed) multiplier *= (1 + window.test.summary.totalReturn);
  const recomputedCompoundedReturn = multiplier - 1;
  if (Math.abs(recomputedCompoundedReturn - result.aggregate.compoundedOosReturn) > 1e-9) {
    errors.push(`aggregate compoundedOosReturn mismatch: recomputed ${recomputedCompoundedReturn}, result reports ${result.aggregate.compoundedOosReturn}`);
  }

  const profitable = passed.filter((w) => w.test.summary.totalReturn > 0).length;
  if (profitable !== result.aggregate.profitableTestWindows) errors.push(`profitableTestWindows mismatch: recomputed ${profitable}, result reports ${result.aggregate.profitableTestWindows}`);

  const totalFees = passed.reduce((sum, w) => sum + w.test.summary.fees, 0);
  if (Math.abs(totalFees - result.aggregate.totalFees) > 1e-6) errors.push(`totalFees mismatch: recomputed ${totalFees}, result reports ${result.aggregate.totalFees}`);

  const totalTrades = passed.reduce((sum, w) => sum + w.test.summary.tradeCount, 0);
  if (totalTrades !== result.aggregate.totalTrades) errors.push(`totalTrades mismatch: recomputed ${totalTrades}, result reports ${result.aggregate.totalTrades}`);

  const recomputedTradeMetrics = recomputePooledTradeMetrics(passed);
  const reportedTradeMetrics = result.aggregate.tradeMetrics;
  if (reportedTradeMetrics == null) {
    errors.push("aggregate tradeMetrics is missing");
  } else {
    for (const [field, expected] of Object.entries(recomputedTradeMetrics)) {
      const actual = reportedTradeMetrics[field];
      const matches = field === "netRMultiple"
        ? isUnavailableNetRMultiple(actual)
        : sameMetric(actual, expected);
      if (!matches) errors.push(`aggregate tradeMetrics.${field} mismatch`);
    }
  }

  // Benchmark parity: buy-and-hold must be the same compounding formula applied to
  // each window's own benchmarkReturn field.
  let benchmarkMultiplier = 1;
  for (const window of passed) benchmarkMultiplier *= (1 + window.test.summary.benchmarkReturn);
  const recomputedBenchmark = benchmarkMultiplier - 1;
  if (Math.abs(recomputedBenchmark - result.benchmarks.buyAndHold.compoundedReturn) > 1e-9) errors.push(`buyAndHold benchmark mismatch: recomputed ${recomputedBenchmark}, result reports ${result.benchmarks.buyAndHold.compoundedReturn}`);

  // Hash re-verification.
  if (result.hashes) {
    const recomputedRequestHash = canonicalHash(request);
    if (recomputedRequestHash !== result.hashes.requestSha256) errors.push(`requestSha256 mismatch: recomputed ${recomputedRequestHash}, result reports ${result.hashes.requestSha256}`);
    const recomputedGridHash = canonicalHash(result.parameterGrid);
    if (recomputedGridHash !== result.hashes.candidateGridSha256) errors.push(`candidateGridSha256 mismatch`);
    const recomputedWindowPlanHash = canonicalHash({
      windows: result.windows.map((window) => ({ index: window.index, boundaries: window.boundaries })),
      evaluationCandleCount,
      untouchedOosTailCandles,
      requireUntouchedOosTail: request.windows.requireUntouchedOosTail ?? false,
      strategyWarmupPolicy: EXPECTED_STRATEGY_WARMUP_POLICY,
      regimeSplitPolicy: EXPECTED_REGIME_SPLIT_POLICY,
      regimeClassifierSha256: request.regimeSplit?.classifierConfig ? canonicalHash(request.regimeSplit.classifierConfig) : null,
      lookAccountingPolicy: candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE
        ? EXPECTED_FIXED_CANDIDATE_LOOK_ACCOUNTING_POLICY
        : EXPECTED_GRID_SEARCH_LOOK_ACCOUNTING_POLICY,
      declaredLookCount: result.windowPlan.declaredLookCount
    });
    if (recomputedWindowPlanHash !== result.hashes.windowPlanSha256) errors.push("windowPlanSha256 mismatch");
    const recomputedAggregateHash = canonicalHash(result.aggregate);
    if (recomputedAggregateHash !== result.hashes.aggregateResultSha256) errors.push(`aggregateResultSha256 mismatch (result.aggregate may have been altered after hashing)`);
    for (const window of result.windows) {
      if (window.status !== "PASS") continue;
      if (canonicalHash(window.training.summary) !== window.hashes.trainingResultSha256) errors.push(`window ${window.index}: trainingResultSha256 mismatch (altered training summary)`);
      if (window.validation != null && canonicalHash(window.validation.summary) !== window.hashes.validationResultSha256) errors.push(`window ${window.index}: validationResultSha256 mismatch (altered validation summary)`);
      if (window.validation == null && window.hashes.validationResultSha256 !== null) errors.push(`window ${window.index}: validationResultSha256 must be null without validation`);
      if (canonicalHash(window.test.summary) !== window.hashes.testResultSha256) errors.push(`window ${window.index}: testResultSha256 mismatch (altered test summary)`);
    }
  } else {
    errors.push("result.hashes is missing");
  }

  return verificationResult(errors);
}

module.exports = { verifyWalkForwardResult, rebuildBoundaries };
