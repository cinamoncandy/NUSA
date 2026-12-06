"use strict";
/**
 * Independent verification of a Walk-Forward result (WO-0027). Deliberately does NOT
 * call scripts/lib/walk-forward-runner.js's window-plan, aggregate, or hash-input
 * builders -- every check here is re-derived from the raw request and the result's
 * own recorded numbers, using separate arithmetic, so a bug in the runner cannot also
 * be baked into its own verifier.
 */
const { canonicalHash } = require("./canonical-hash.js");
const MINIMUM_COST_BPS_PER_SIDE = 15;
const COST_CONTRACT_ID = "ALPHA_GAUNTLET_MIN_15BPS_PER_SIDE_V1";
const EXECUTION_FILL_CONTRACT_ID = "ALPHA_GAUNTLET_DECLARED_FILL_CONSTRAINTS_V1";
const EXPECTED_STRATEGY_WARMUP_POLICY = {
  training: "NO_EXTERNAL_WARMUP",
  validation: "TRAINING_SCORED_POINTS",
  test: "TRAINING_AND_VALIDATION_SCORED_POINTS",
  gaps: "PURGE_AND_EMBARGO_EXCLUDED"
};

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
  const margin = EXPECTED_HAC_Z_95 * error;
  return {
    ...interval,
    status: "AVAILABLE",
    bandwidth,
    standardError: error,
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
    for (const key of ["method", "status", "confidenceLevel", "minimumTestWindows", "zCriticalValue", "sampleCount", "bandwidth"]) {
      if (actualInterval[key] !== expectedInterval[key]) errors.push(`aggregate riskMetrics.meanReturnInterval95Hac.${key} mismatch`);
    }
    for (const key of ["standardError", "lowerBound", "upperBound"]) {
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

function verifyWalkForwardResult(request, result) {
  const errors = [];

  if (!result || result.status === undefined) { errors.push("result is missing a status field"); return { status: "FAIL", errors }; }
  if (result.researchConclusion !== "EXPLORATION_ONLY") errors.push("researchConclusion must remain EXPLORATION_ONLY");
  if (result.promotionEligible !== false) errors.push("promotionEligible must remain false");
  verifyExecutionCostBasis(request, result, errors);
  verifyExecutionFillContract(request, result, errors);
  const requestWindows = request?.windows ?? {};
  const requestCandles = Array.isArray(request?.candles) ? request.candles : [];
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
  if (result.status === "FAIL" && (result.windows?.length ?? 0) === 0) return { status: errors.length === 0 ? "PASS" : "FAIL", errors, note: "request-level validation failure; nothing further to verify" };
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
      if (!sameMetric(reportedTradeMetrics[field], expected)) errors.push(`aggregate tradeMetrics.${field} mismatch`);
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
      strategyWarmupPolicy: EXPECTED_STRATEGY_WARMUP_POLICY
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

  return { status: errors.length === 0 ? "PASS" : "FAIL", errors };
}

module.exports = { verifyWalkForwardResult, rebuildBoundaries };
