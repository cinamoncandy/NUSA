"use strict";

// Independent checks for the multi-market adapter. Per-market backtests are
// verified by the existing single-market verifier; portfolio math and the
// equal-weight baseline are recomputed here from those recorded results.
const path = require("node:path");
const { canonicalHash } = require("./canonical-hash.js");
const { makeMatrix, compareExpectedAdjustment } = require("./alpha-gauntlet-search-adjustment-verifier.js");
const { getVerifiedFamilywiseLookCounts } = require("./alpha-gauntlet-verified-look-counts.js");

const EQUAL_WEIGHT_BENCHMARK_CONTRACT = "EQUAL_WEIGHT_BUY_AND_HOLD_WINDOW_V2";
const ACCOUNT_RETURN_CONTRACT = Object.freeze({
  contractId: "ALIGNED_RESEARCH_NAV_RETURN_V1",
  equityBasis: "TIME_ALIGNED_SUM_OF_MARKED_TO_MARKET_NET_EQUITY",
  terminalLiquidation: "UNMODELED_NO_TERMINAL_SELL_COST",
  windowReturn: "WINDOW_END_NAV_DIVIDED_BY_EQUAL_INITIAL_WINDOW_CAPITAL_MINUS_ONE",
  aggregation: "GEOMETRIC_COMPOUND_OF_DISJOINT_COVERED_OOS_WINDOWS",
  externalCashFlows: "REJECTED_UNSUPPORTED_BY_SCHEMA_V2",
  observationPolicy: "VALID_CANDLE_CLOSES_ONLY; NO_TRADE_IS_VALID; MISSING_OR_DUPLICATE_FAIL_CLOSED",
  inferenceUse: "DESCRIPTIVE_ONLY; HAC_STATISTICS_ARE_NOT_PROMOTION_OR_SIGNIFICANCE_GATES",
  mdePowerFutility: "UNAVAILABLE_UNLESS_TIME_AND_MARKET_DEPENDENCE_ARE_JUSTIFIED",
  scope: "SIMULATED_RESEARCH_ACCOUNT; NOT_ACTUAL_ACCOUNT_PERFORMANCE"
});
const LOOK_POLICY = "PER_MARKET_ALL_TRAINING_CANDIDATES_TOP3_VALIDATION_ALL_CANDIDATE_OOS_AND_ONE_FIXED_BASELINE_V1";
const FIXED_SMA_5_20_CANDIDATE_MODE = "FIXED_SMA_5_20";
const FIXED_CANDIDATE_LOOK_POLICY = "PER_MARKET_FIXED_SINGLE_CANDIDATE_TRAINING_VALIDATION_AND_OOS_WITHOUT_EXTRA_BENCHMARK_V1";
const SEARCH_SCOPE = "RECORDED_SUMMARIES_ONLY; DOES_NOT_RERUN_BACKTEST";
const RISK_CONTRACT = "ALPHA_GAUNTLET_WINDOW_RISK_METRICS_V1";
const QUOTE_CURRENCY_POLICY = "SAME_CALLER_DECLARED_QUOTE_CURRENCY; NO_FX_CONVERSION";
const POSITION_SIZING_POLICY = "EQUAL_INITIAL_CAPITAL; STRATEGY_ORDER_QUANTITY_NOT_NORMALIZED_BY_MARKET";

function unavailableNetRMultiple() {
  return { status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED" };
}

function hasUnsupportedCashFlowInput(request) {
  if (Object.hasOwn(request, "externalCashFlows") || Object.hasOwn(request, "cashFlows")) return true;
  return Array.isArray(request.markets) && request.markets.some((market) => market && typeof market === "object"
    && (Object.hasOwn(market, "externalCashFlows") || Object.hasOwn(market, "cashFlows")));
}

function verificationResult(errors, extra = {}) {
  return { ...extra, status: errors.length === 0 ? "PASS" : "FAIL", errors, verificationScope: SEARCH_SCOPE };
}

function sameMetric(actual, expected, tolerance = 1e-9) {
  if (actual === null || expected === null) return actual === expected;
  return Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <= tolerance;
}

function approximatelyEqual(actual, expected) {
  if (typeof actual === "number" || typeof expected === "number") return sameMetric(actual, expected);
  if (actual === null || expected === null || typeof actual !== "object" || typeof expected !== "object") return actual === expected;
  if (Array.isArray(actual) || Array.isArray(expected)) {
    return Array.isArray(actual) && Array.isArray(expected) && actual.length === expected.length
      && actual.every((value, index) => approximatelyEqual(value, expected[index]));
  }
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  return canonicalHash(actualKeys) === canonicalHash(expectedKeys)
    && actualKeys.every((key) => approximatelyEqual(actual[key], expected[key]));
}

function sortedGrid(grid) {
  return [...grid].sort((left, right) => left.shortWindow - right.shortWindow || left.longWindow - right.longWindow);
}

function singleMarketRequest(request, entry, index, initialCash) {
  return {
    schemaVersion: 1,
    id: `${request.id}-MARKET-${index + 1}`,
    market: entry.market,
    candles: entry.candles,
    windows: request.windows,
    parameterGrid: request.parameterGrid,
    ...(request.candidateMode === undefined ? {} : { candidateMode: request.candidateMode }),
    selectionMetric: request.selectionMetric,
    minimumTrades: request.minimumTrades,
    ...(request.regimeSplit === undefined ? {} : { regimeSplit: request.regimeSplit }),
    execution: { ...request.execution, initialCash }
  };
}

function sum(values, selector = (value) => value) {
  return values.reduce((total, value) => total + (selector(value) ?? 0), 0);
}

function recomputePortfolioWindow(request, marketWindows, errors, index) {
  const marketCount = marketWindows.length;
  const totalInitialCash = request.execution.initialCash;
  const tests = marketWindows.map((window) => window.test);
  const summaries = tests.map((test) => test.summary);
  const curves = tests.map((test) => test.equityCurve);
  const firstCurve = curves[0];
  if (!Array.isArray(firstCurve) || firstCurve.length === 0) {
    errors.push(`window ${index}: first market test equity curve is missing`);
    return null;
  }
  if (!Number.isFinite(totalInitialCash) || totalInitialCash <= 0) errors.push("request execution.initialCash must be positive and finite");
  const perMarketCash = totalInitialCash / marketCount;
  for (let marketIndex = 0; marketIndex < summaries.length; marketIndex += 1) {
    if (!sameMetric(summaries[marketIndex]?.initialEquity, perMarketCash)) errors.push(`window ${index}: market ${marketIndex} did not start with equal allocated capital`);
    if (!Array.isArray(curves[marketIndex]) || curves[marketIndex].length !== firstCurve.length) {
      errors.push(`window ${index}: market equity curves have different lengths`);
      continue;
    }
    for (let pointIndex = 0; pointIndex < firstCurve.length; pointIndex += 1) {
      if (curves[marketIndex][pointIndex]?.timestamp !== firstCurve[pointIndex]?.timestamp) {
        errors.push(`window ${index}: market equity curve timestamps are not aligned`);
        break;
      }
    }
  }
  const expectedCurve = firstCurve.map((point, pointIndex) => ({
    timestamp: point.timestamp,
    equity: sum(curves, (curve) => curve?.[pointIndex]?.equity)
  }));
  const finalEquity = sum(summaries, (summary) => summary.finalEquity);
  const totalReturn = finalEquity / totalInitialCash - 1;
  const benchmarkReturn = sum(summaries, (summary) => summary.benchmarkReturn) / marketCount;
  let runningPeak = expectedCurve[0]?.equity ?? 0;
  let maxDrawdown = 0;
  for (const point of expectedCurve) {
    runningPeak = Math.max(runningPeak, point.equity);
    if (runningPeak > 0) maxDrawdown = Math.max(maxDrawdown, (runningPeak - point.equity) / runningPeak);
  }
  const sumTrade = (field) => sum(summaries, (summary) => summary.tradeMetrics?.[field]);
  const closedTradeCount = sumTrade("closedTradeCount");
  const winningTradeCount = sumTrade("winningTradeCount");
  const losingTradeCount = sumTrade("losingTradeCount");
  const netWinningProfit = sumTrade("netWinningProfit");
  const netLosingLoss = sumTrade("netLosingLoss");
  const closedTradeNetProfit = sumTrade("closedTradeNetProfit");
  const averageWinNet = winningTradeCount ? netWinningProfit / winningTradeCount : null;
  const averageLossNet = losingTradeCount ? netLosingLoss / losingTradeCount : null;
  const tradeMetrics = {
    closedTradeCount,
    winningTradeCount,
    losingTradeCount,
    breakEvenTradeCount: sumTrade("breakEvenTradeCount"),
    winRate: closedTradeCount ? winningTradeCount / closedTradeCount : null,
    lossRate: closedTradeCount ? losingTradeCount / closedTradeCount : null,
    expectancyNetPerClosedTrade: closedTradeCount ? closedTradeNetProfit / closedTradeCount : null,
    profitFactor: netLosingLoss > 0 ? netWinningProfit / netLosingLoss : null,
    closedTradeNetProfit,
    netRMultiple: unavailableNetRMultiple(),
    netWinningProfit,
    netLosingLoss,
    averageWinNet,
    averageLossNet,
    payoffRatio: averageWinNet != null && averageLossNet != null && averageLossNet > 0 ? averageWinNet / averageLossNet : null,
    grossProfit: sumTrade("grossProfit"),
    grossLoss: sumTrade("grossLoss"),
    fillCount: sumTrade("fillCount"),
    partialFillCount: sumTrade("partialFillCount"),
    cancelledRemainderQuantity: sumTrade("cancelledRemainderQuantity"),
    rejectionCount: sumTrade("rejectionCount"),
    feesPaid: sumTrade("feesPaid"),
    spreadCost: sumTrade("spreadCost"),
    slippageCost: sumTrade("slippageCost"),
    totalTradingCost: sumTrade("totalTradingCost"),
    turnoverFractionOfInitialEquity: sum(summaries, (summary) => summary.tradeMetrics?.turnoverFractionOfInitialEquity) / marketCount,
    exposureFractionOfTestWindow: sum(summaries, (summary) => summary.tradeMetrics?.exposureFractionOfTestWindow) / marketCount
  };
  const expectedSummary = {
    totalReturn,
    maxDrawdown,
    profitFactor: tradeMetrics.profitFactor,
    tradeCount: sum(summaries, (summary) => summary.tradeCount),
    fillCount: sum(summaries, (summary) => summary.fillCount),
    partialFillCount: sum(summaries, (summary) => summary.partialFillCount),
    cancelledRemainderQuantity: sum(summaries, (summary) => summary.cancelledRemainderQuantity),
    rejectionCount: sum(summaries, (summary) => summary.rejectionCount),
    turnover: sum(summaries, (summary) => summary.turnover) / marketCount,
    fees: sum(summaries, (summary) => summary.fees),
    spreadCost: sum(summaries, (summary) => summary.spreadCost),
    slippageCost: sum(summaries, (summary) => summary.slippageCost),
    totalTradingCost: sum(summaries, (summary) => summary.totalTradingCost),
    benchmarkReturn,
    benchmarkExcessReturn: totalReturn - benchmarkReturn,
    initialEquity: totalInitialCash,
    finalEquity,
    tradeMetrics
  };
  return { summary: expectedSummary, equityCurve: expectedCurve };
}

function meanInterval(values) {
  const count = values.length;
  const base = {
    method: "NEWEY_WEST_BARTLETT_NORMAL_95",
    confidenceLevel: 0.95,
    minimumTestWindows: 8,
    zCriticalValue: 1.959963984540054,
    sampleCount: count,
    bandwidth: null,
    standardError: null,
    tStatisticMethod: "MEAN_DIVIDED_BY_NEWEY_WEST_BARTLETT_STANDARD_ERROR",
    tStatistic: null,
    tStatisticUse: "DESCRIPTIVE_ONLY; NO_P_VALUE_OR_PROMOTION_GATE",
    lowerBound: null,
    upperBound: null
  };
  if (count < 8) return { ...base, status: "INSUFFICIENT_TEST_WINDOWS" };
  const mean = sum(values) / count;
  const centered = values.map((value) => value - mean);
  const bandwidth = Math.min(count - 1, Math.floor(4 * (count / 100) ** (2 / 9)));
  let longRunVariance = sum(centered, (value) => value * value) / count;
  for (let lag = 1; lag <= bandwidth; lag += 1) {
    let covariance = 0;
    for (let index = lag; index < count; index += 1) covariance += centered[index] * centered[index - lag];
    longRunVariance += 2 * (1 - lag / (bandwidth + 1)) * covariance / count;
  }
  if (!(longRunVariance > 0) || !Number.isFinite(longRunVariance)) return { ...base, status: "NON_POSITIVE_LONG_RUN_VARIANCE", bandwidth };
  const standardError = Math.sqrt(longRunVariance / count);
  const tStatistic = mean / standardError;
  if (!Number.isFinite(tStatistic)) return { ...base, status: "NON_FINITE_T_STATISTIC", bandwidth, standardError };
  const margin = base.zCriticalValue * standardError;
  return { ...base, status: "AVAILABLE", bandwidth, standardError, tStatistic, lowerBound: mean - margin, upperBound: mean + margin };
}

function recomputeAggregate(request, windows, marketResults, errors) {
  const passed = windows.filter((window) => window.status === "PASS");
  const returns = passed.map((window) => window.test.summary.totalReturn);
  if (returns.some((value) => !Number.isFinite(value))) errors.push("portfolio test-window returns must be finite");
  let capital = request.execution.initialCash;
  let peak = null;
  let maximumDrawdown = 0;
  for (const window of passed) {
    for (const point of window.test.equityCurve) {
      const scaledEquity = capital * point.equity / request.execution.initialCash;
      peak = peak == null ? scaledEquity : Math.max(peak, scaledEquity);
      if (peak > 0) maximumDrawdown = Math.max(maximumDrawdown, (peak - scaledEquity) / peak);
    }
    capital *= 1 + window.test.summary.totalReturn;
  }
  const count = returns.length;
  const mean = count ? sum(returns) / count : null;
  const sampleDeviation = count > 1 ? Math.sqrt(sum(returns, (value) => (value - mean) ** 2) / (count - 1)) : null;
  const downsideDeviation = count ? Math.sqrt(sum(returns, (value) => Math.min(0, value) ** 2) / count) : null;
  const sorted = [...returns].sort((left, right) => left - right);
  const interval = meanInterval(returns);
  const expected = {
    windowCount: windows.length,
    passedWindowCount: passed.length,
    profitableTestWindows: returns.filter((value) => value > 0).length,
    losingTestWindows: returns.filter((value) => value < 0).length,
    noTradeTestWindows: passed.filter((window) => window.test.summary.tradeCount === 0).length,
    positiveReturnRatio: passed.length ? returns.filter((value) => value > 0).length / passed.length : 0,
    compoundedOosReturn: returns.reduce((multiplier, value) => multiplier * (1 + value), 1) - 1,
    aggregateMaxDrawdown: maximumDrawdown,
    maxDrawdownConvention: "PEAK_TO_TROUGH_FRACTION_OF_SEQUENTIALLY_COMPOUNDED_EQUAL_WEIGHT_MARK_TO_MARKET_EQUITY",
    riskMetrics: {
      contractId: RISK_CONTRACT,
      returnBasis: "PASS_TEST_WINDOW_NET_MARK_TO_MARKET_TOTAL_RETURN",
      observationUnit: "FIXED_LENGTH_TEST_WINDOW",
      testWindowCandles: request.windows.testCandles,
      candleInterval: request.markets[0].candles[0].interval,
      annualized: false,
      riskFreeReturnPerWindow: 0,
      downsideTargetReturnPerWindow: 0,
      sampleCount: count,
      meanReturnPerWindow: mean,
      sampleStandardDeviationPerWindow: sampleDeviation,
      sharpeRatio: sampleDeviation != null && sampleDeviation > 0 ? mean / sampleDeviation : null,
      downsideDeviationPerWindow: downsideDeviation,
      sortinoRatio: downsideDeviation != null && downsideDeviation > 0 ? mean / downsideDeviation : null,
      meanReturnInterval95Hac: interval
    },
    lookAccounting: null,
    averageTestReturn: mean ?? 0,
    medianTestReturn: sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2,
    worstTestReturn: sorted[0] ?? 0,
    bestTestReturn: sorted.at(-1) ?? 0,
    totalTrades: passed.reduce((total, window) => total + window.test.summary.tradeCount, 0),
    totalFees: passed.reduce((total, window) => total + window.test.summary.fees, 0),
    totalTradingCost: passed.reduce((total, window) => total + window.test.summary.totalTradingCost, 0),
    tradeMetrics: (() => {
      const perWindow = passed.map((window) => window.test.summary.tradeMetrics);
      const sumMetric = (key) => sum(perWindow, (metrics) => metrics?.[key]);
      const closedTradeCount = sumMetric("closedTradeCount");
      const winningTradeCount = sumMetric("winningTradeCount");
      const losingTradeCount = sumMetric("losingTradeCount");
      const netWinningProfit = sumMetric("netWinningProfit");
      const netLosingLoss = sumMetric("netLosingLoss");
      const closedTradeNetProfit = sumMetric("closedTradeNetProfit");
      const averageWinNet = winningTradeCount ? netWinningProfit / winningTradeCount : null;
      const averageLossNet = losingTradeCount ? netLosingLoss / losingTradeCount : null;
      const totalTurnover = sumMetric("turnoverFractionOfInitialEquity");
      return {
        closedTradeCount,
        winningTradeCount,
        losingTradeCount,
        breakEvenTradeCount: sumMetric("breakEvenTradeCount"),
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
        grossProfit: sumMetric("grossProfit"),
        grossLoss: sumMetric("grossLoss"),
        fillCount: sumMetric("fillCount"),
        partialFillCount: sumMetric("partialFillCount"),
        cancelledRemainderQuantity: sumMetric("cancelledRemainderQuantity"),
        rejectionCount: sumMetric("rejectionCount"),
        feesPaid: sumMetric("feesPaid"),
        spreadCost: sumMetric("spreadCost"),
        slippageCost: sumMetric("slippageCost"),
        totalTradingCost: sumMetric("totalTradingCost"),
        turnoverFractionOfInitialEquityAcrossWindows: totalTurnover,
        meanTurnoverFractionOfInitialEquityPerWindow: passed.length ? totalTurnover / passed.length : 0,
        meanExposureFractionPerTestWindow: passed.length ? sumMetric("exposureFractionOfTestWindow") / passed.length : 0
      };
    })(),
    averageProfitFactor: (() => {
      const values = passed.map((window) => window.test.summary.profitFactor).filter((value) => value != null);
      return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
    })(),
    marketCount: marketResults.length,
    marketSelectionPolicy: "INDEPENDENT_WALK_FORWARD_SELECTION_PER_MARKET; EQUAL_INITIAL_CAPITAL_PER_MARKET",
    regimeSplitByMarket: marketResults.map((entry) => ({ market: entry.market, regimeSplit: entry.result.aggregate.regimeSplit }))
  };
  return expected;
}

function expectedLookAccounting(marketResults) {
  const keys = ["declaredLookCount", "observedLookCount", "trainingCandidateEvaluations", "validationCandidateEvaluations", "selectedTestCandidateEvaluations", "allCandidateOosEvaluations", "fixedParameterBenchmarkEvaluations"];
  const totals = Object.fromEntries(keys.map((key) => [key, sum(marketResults, (entry) => entry.result.aggregate.lookAccounting?.[key])]));
  const first = marketResults[0].result;
  return {
    contractId: "ALPHA_GAUNTLET_CANDIDATE_EVALUATION_LOOKS_V1",
    basis: "PER_MARKET_MODEL_BACKTEST_RUNS; CASH_AND_EQUAL_WEIGHT_BUY_AND_HOLD_ARE_REFERENCE_BASELINES_NOT_SEARCHED_CANDIDATES",
    ...totals,
    plannedWindowCount: first.windowPlan.totalWindows,
    candidateCount: first.parameterGrid.length * marketResults.length,
    perMarketCandidateCount: first.parameterGrid.length,
    marketCount: marketResults.length,
    validationLimitPerWindow: first.aggregate.lookAccounting.validationLimitPerWindow * marketResults.length,
    correctionStatus: "CUMULATIVE_ALPHA_SPENDING_AND_PBO_RECORDED_SEPARATELY"
  };
}

function verifyMultiMarketWalkForwardResult(request, result, options = {}, verifySingleMarket) {
  const errors = [];
  if (request && typeof request === "object" && hasUnsupportedCashFlowInput(request)) {
    errors.push("external cash flows are unsupported by schemaVersion 2 and must not be ignored or counted as investment return");
  }
  if (request == null || request.schemaVersion !== 2 || !Array.isArray(request.markets) || request.markets.length < 2) {
    errors.push("request must declare schemaVersion 2 and at least two markets");
  }
  if (!result || result.schemaVersion !== 2) errors.push("result schemaVersion must be 2");
  if (result?.researchConclusion !== "EXPLORATION_ONLY") errors.push("researchConclusion must remain EXPLORATION_ONLY");
  if (result?.promotionEligible !== false) errors.push("promotionEligible must remain false");
  const candidateMode = request?.candidateMode ?? "GRID_SEARCH";
  if (candidateMode !== "GRID_SEARCH" && candidateMode !== FIXED_SMA_5_20_CANDIDATE_MODE) errors.push(`request candidateMode is unsupported: ${candidateMode}`);
  if (!Array.isArray(request?.parameterGrid)) errors.push("request parameterGrid must be an array");
  else if (candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE) {
    if (request.parameterGrid.length !== 1 || request.parameterGrid[0]?.shortWindow !== 5 || request.parameterGrid[0]?.longWindow !== 20) {
      errors.push("FIXED_SMA_5_20 requires exactly one parameterGrid candidate with shortWindow 5 and longWindow 20");
    }
  } else if (request.parameterGrid.length < 4 || request.parameterGrid.length > 12) {
    errors.push("GRID_SEARCH parameterGrid must contain between 4 and 12 candidates");
  }
  if (result?.candidateMode !== undefined && result.candidateMode !== candidateMode) errors.push("result candidateMode does not match the request");
  if ((request?.candidateMode !== undefined || candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE)
    && result?.candidateMode !== candidateMode) errors.push("result candidateMode is missing or does not match the request");
  if (typeof verifySingleMarket !== "function") errors.push("single-market verifier is unavailable");
  if (errors.length) return verificationResult(errors);

  const inputMarkets = request.markets;
  const totalCash = request.execution?.initialCash;
  const perMarketCash = totalCash / inputMarkets.length;
  let priorMarket = null;
  let referenceCandles = null;
  let referenceQuoteCurrency = null;
  for (let marketIndex = 0; marketIndex < inputMarkets.length; marketIndex += 1) {
    const entry = inputMarkets[marketIndex];
    if (!entry || typeof entry.market !== "string" || !entry.market.trim() || !Array.isArray(entry.candles) || entry.candles.length === 0) {
      errors.push(`request market ${marketIndex} is invalid`);
      continue;
    }
    if (priorMarket != null && priorMarket >= entry.market) errors.push("request markets must be uniquely sorted by identifier");
    priorMarket = entry.market;
    if (typeof entry.quoteCurrency !== "string" || !/^[A-Z0-9]{2,12}$/.test(entry.quoteCurrency)) {
      errors.push(`request market ${marketIndex} quoteCurrency must be an uppercase currency code`);
    } else if (referenceQuoteCurrency == null) {
      referenceQuoteCurrency = entry.quoteCurrency;
    } else if (entry.quoteCurrency !== referenceQuoteCurrency) {
      errors.push("request markets must use the same quote currency; FX conversion is not performed");
    }
    if (entry.candles.some((candle) => candle?.market !== entry.market)) errors.push(`request market ${entry.market} candle metadata is inconsistent`);
    if (referenceCandles == null) referenceCandles = entry.candles;
    else if (entry.candles.length !== referenceCandles.length) errors.push("request market candle counts are not aligned");
    else for (let index = 0; index < referenceCandles.length; index += 1) {
      if (entry.candles[index]?.openTime !== referenceCandles[index]?.openTime
        || entry.candles[index]?.closeTime !== referenceCandles[index]?.closeTime
        || entry.candles[index]?.interval !== referenceCandles[index]?.interval) {
        errors.push(`request market timestamps are not aligned at candle ${index}`);
        break;
      }
    }
  }

  if (result.status !== "PASS" || result.requestId !== request.id || result.markets?.length !== inputMarkets.length) {
    errors.push("multi-market result must PASS and contain one child result per requested market");
    return verificationResult(errors);
  }
  const repositoryRoot = options.repositoryRoot || path.resolve(__dirname, "..", "..");
  const expectedMarketResults = [];
  for (let index = 0; index < inputMarkets.length; index += 1) {
    const entry = inputMarkets[index];
    const childRequest = singleMarketRequest(request, entry, index, perMarketCash);
    const child = result.markets[index];
    const requestSha256 = canonicalHash(childRequest);
    if (child?.market !== entry.market || child?.requestSha256 !== requestSha256) errors.push(`market result ${index} does not bind the expected request`);
    if (!child?.result || child.result.status !== "PASS" || child.result.dataset?.market !== entry.market) {
      errors.push(`market result ${entry.market} is missing a passing single-market result`);
      continue;
    }
    if (!Array.isArray(child.result.windows) || child.result.windows.length === 0
      || child.result.windows.some((window) => window?.status !== "PASS")) {
      errors.push(`market ${entry.market} child windows must all be PASS`);
      continue;
    }
    const childVerification = verifySingleMarket(childRequest, child.result, { repositoryRoot });
    if (childVerification.status !== "PASS") errors.push(...childVerification.errors.map((message) => `${entry.market}: ${message}`));
    expectedMarketResults.push({ market: entry.market, requestSha256, result: child.result });
  }
  if (expectedMarketResults.length !== inputMarkets.length) return verificationResult(errors);

  const firstChild = expectedMarketResults[0].result;
  if (!(totalCash > 0) || !Number.isFinite(totalCash)) errors.push("request initialCash must be positive and finite");
  const datasetMarkets = expectedMarketResults.map((entry, index) => ({ market: entry.market, quoteCurrency: inputMarkets[index].quoteCurrency, candleCount: entry.result.dataset.candleCount, datasetContentSha256: entry.result.dataset.datasetContentSha256 }));
  const alignment = inputMarkets[0].candles.map(({ openTime, closeTime }) => ({ openTime, closeTime }));
  const expectedDataset = {
    marketCount: datasetMarkets.length,
    quoteCurrency: inputMarkets[0].quoteCurrency,
    currencyPolicy: QUOTE_CURRENCY_POLICY,
    candleCount: datasetMarkets[0].candleCount,
    interval: inputMarkets[0].candles[0].interval,
    markets: datasetMarkets,
    alignmentSha256: canonicalHash(alignment),
    datasetContentSha256: canonicalHash(datasetMarkets)
  };
  if (canonicalHash(result.dataset) !== canonicalHash(expectedDataset)) errors.push("dataset provenance does not match child datasets and aligned timestamps");

  const baseWindows = firstChild.windows;
  for (const entry of expectedMarketResults) {
    if (entry.result.windows.length !== baseWindows.length || entry.result.windows.some((window, index) => canonicalHash(window.boundaries) !== canonicalHash(baseWindows[index]?.boundaries))) {
      errors.push(`market ${entry.market} Walk-Forward windows are not aligned`);
    }
  }
  if (result.windows?.length !== baseWindows.length) errors.push("portfolio window count does not match per-market windows");
  const expectedWindows = [];
  for (let windowIndex = 0; windowIndex < Math.min(baseWindows.length, result.windows?.length ?? 0); windowIndex += 1) {
    const marketWindows = expectedMarketResults.map((entry) => entry.result.windows[windowIndex]);
    const expectedTest = recomputePortfolioWindow(request, marketWindows, errors, windowIndex);
    const actualWindow = result.windows[windowIndex];
    if (!expectedTest || !actualWindow) continue;
    if (actualWindow.index !== windowIndex || actualWindow.status !== "PASS" || canonicalHash(actualWindow.boundaries) !== canonicalHash(baseWindows[windowIndex].boundaries)) {
      errors.push(`portfolio window ${windowIndex} identity or boundaries mismatch`);
    }
    const selectedParametersByMarket = expectedMarketResults.map((entry) => ({ market: entry.market, ...entry.result.windows[windowIndex].selectedParameter }));
    if (canonicalHash(actualWindow.selectedParametersByMarket) !== canonicalHash(selectedParametersByMarket)) errors.push(`portfolio window ${windowIndex} selected parameters do not match market results`);
    if (canonicalHash(actualWindow.test?.summary) !== canonicalHash(expectedTest.summary)) errors.push(`portfolio window ${windowIndex} test summary mismatch`);
    if (canonicalHash(actualWindow.test?.equityCurve) !== canonicalHash(expectedTest.equityCurve)) errors.push(`portfolio window ${windowIndex} equal-weight equity curve mismatch`);
    const expectedOos = expectedMarketResults.flatMap((entry) => entry.result.windows[windowIndex].oosCandidateEvaluations.map((candidate) => ({
      candidateId: `${entry.market}::${candidate.shortWindow}/${candidate.longWindow}`,
      market: entry.market,
      shortWindow: candidate.shortWindow,
      longWindow: candidate.longWindow,
      netReturn: candidate.netReturn
    })));
    if (canonicalHash(actualWindow.oosCandidateEvaluations) !== canonicalHash(expectedOos)) errors.push(`portfolio window ${windowIndex} candidate returns do not match market evaluations`);
    const expectedCounts = {
      trainingCandidates: sum(marketWindows, (window) => window.selectionLookCounts.trainingCandidates),
      validationCandidates: sum(marketWindows, (window) => window.selectionLookCounts.validationCandidates),
      selectedTestCandidate: sum(marketWindows, (window) => window.selectionLookCounts.selectedTestCandidate),
      allCandidateOosEvaluations: sum(marketWindows, (window) => window.selectionLookCounts.allCandidateOosEvaluations)
    };
    if (canonicalHash(actualWindow.selectionLookCounts) !== canonicalHash(expectedCounts)) errors.push(`portfolio window ${windowIndex} selection look counts mismatch`);
    if (actualWindow.hashes?.testSummarySha256 !== canonicalHash(expectedTest.summary)) errors.push(`portfolio window ${windowIndex} test summary hash mismatch`);
    if (actualWindow.hashes?.testEquityCurveSha256 !== canonicalHash(expectedTest.equityCurve)) errors.push(`portfolio window ${windowIndex} equity curve hash mismatch`);
    expectedWindows.push({ ...actualWindow, test: expectedTest });
  }

  const lookAccounting = expectedLookAccounting(expectedMarketResults);
  const aggregate = recomputeAggregate(request, expectedWindows, expectedMarketResults, errors);
  aggregate.lookAccounting = lookAccounting;
  if (!approximatelyEqual(result.aggregate, aggregate)) {
    errors.push("portfolio aggregate metrics do not match independent recomputation");
    for (const [key, value] of Object.entries(aggregate)) {
      if (!approximatelyEqual(result.aggregate?.[key] ?? null, value)) errors.push(`portfolio aggregate.${key} mismatch`);
    }
  }
  const expectedEqualWeightReturn = expectedWindows.reduce((multiplier, window) => multiplier * (1 + window.test.summary.benchmarkReturn), 1) - 1;
  const expectedBenchmarks = {
    cash: { compoundedReturn: 0, vsSelected: aggregate.compoundedOosReturn },
    equalWeightBuyAndHold: {
      contractId: EQUAL_WEIGHT_BENCHMARK_CONTRACT,
      allocationPolicy: "EQUAL_INITIAL_CAPITAL_PER_MARKET_AT_EACH_OOS_WINDOW_START",
      holdingPolicy: "BUY_AT_FIRST_TEST_OBSERVATION_AND_MARK_TO_MARKET_AT_FINAL_TEST_OBSERVATION",
      rebalancing: "REBALANCE_TO_EQUAL_INITIAL_CAPITAL_AT_EACH_NON_OVERLAPPING_OOS_WINDOW_START",
      costPolicy: "BACKTEST_ENGINE_ENTRY_COSTS_ONLY; NO_TERMINAL_SELL_IS_EXECUTED",
      compoundedReturn: expectedEqualWeightReturn,
      vsSelected: aggregate.compoundedOosReturn - expectedEqualWeightReturn
    }
  };
  if (canonicalHash(result.benchmarks) !== canonicalHash(expectedBenchmarks)) errors.push("equal-weight buy-and-hold benchmark does not match per-market costed returns");

  const sorted = sortedGrid(request.parameterGrid ?? []);
  const candidateRows = expectedMarketResults.flatMap((entry) => sorted.map((candidate) => ({
    candidateId: `${entry.market}::${candidate.shortWindow}/${candidate.longWindow}`,
    returns: expectedWindows.map((window) => window.oosCandidateEvaluations.find((row) => row.candidateId === `${entry.market}::${candidate.shortWindow}/${candidate.longWindow}`)?.netReturn)
  })));
  for (const row of candidateRows) {
    if (row.returns.some((value) => !Number.isFinite(value))) errors.push(`missing OOS candidate return for ${row.candidateId}`);
  }
  if (errors.length) return verificationResult(errors);
  const matrix = makeMatrix(candidateRows, expectedWindows.map((window) => window.index), candidateRows.length);
  const verifiedFamilywiseLookCounts = getVerifiedFamilywiseLookCounts(options);
  const priorDeclaredLookCount = verifiedFamilywiseLookCounts?.priorDeclaredLookCount ?? options.priorDeclaredLookCount ?? 0;
  const priorLookCountFallbackRows = verifiedFamilywiseLookCounts?.priorLookCountFallbackRows ?? options.priorLookCountFallbackRows ?? 0;
  const searchAdjustedEvidence = require(path.join(repositoryRoot, "dist", "apps", "desktop", "src", "cloud", "researchSearchAdjustedEvidence.js"));
  errors.push(...compareExpectedAdjustment({
    actual: result.searchAdjustment,
    matrix,
    declaredCount: candidateRows.length,
    runStatus: result.status,
    priorDeclaredLookCount,
    priorLookCountFallbackRows,
    verifiedFamilywiseLookCounts,
    pboModule: searchAdjustedEvidence
  }));
  if (result.searchAdjustment?.familywise?.currentDeclaredLookCount !== candidateRows.length) errors.push("portfolio search-adjustment look count does not include every market/candidate pair");

  const expectedWindowPlan = {
    ...firstChild.windowPlan,
    marketCount: expectedMarketResults.length,
    marketSelectionPolicy: "INDEPENDENT_WALK_FORWARD_SELECTION_PER_MARKET",
    marketSearchAdjustmentScope: "MARKET_SCOPED_CHILD_DIAGNOSTIC; TOP_LEVEL_PORTFOLIO_SEARCH_ADJUSTMENT_IS_AUTHORITATIVE",
    capitalAllocationPolicy: "EQUAL_INITIAL_CAPITAL_PER_MARKET_AT_EACH_OOS_WINDOW_START",
    accountReturnContract: ACCOUNT_RETURN_CONTRACT,
    quoteCurrency: inputMarkets[0].quoteCurrency,
    quoteCurrencyPolicy: QUOTE_CURRENCY_POLICY,
    positionSizingPolicy: POSITION_SIZING_POLICY,
    benchmarkContractId: EQUAL_WEIGHT_BENCHMARK_CONTRACT,
    lookAccountingPolicy: candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE ? FIXED_CANDIDATE_LOOK_POLICY : LOOK_POLICY,
    declaredLookCount: lookAccounting.declaredLookCount
  };
  if (canonicalHash(result.windowPlan) !== canonicalHash(expectedWindowPlan)) errors.push("portfolio window plan does not match the declared equal-weight contract");
  if (canonicalHash(result.executionCostBasis) !== canonicalHash(firstChild.executionCostBasis)) errors.push("portfolio execution cost contract differs from its market runs");
  if (canonicalHash(result.executionFillContract) !== canonicalHash(firstChild.executionFillContract)) errors.push("portfolio fill contract differs from its market runs");
  if (canonicalHash(result.warnings ?? null) !== canonicalHash([]) || canonicalHash(result.failures ?? null) !== canonicalHash([])) errors.push("passing portfolio result must not contain warnings or failures");

  const windowsForHash = result.windows.map(({ index, boundaries }) => ({ index, boundaries }));
  const expectedHashes = {
    requestSha256: canonicalHash(request),
    datasetContentSha256: expectedDataset.datasetContentSha256,
    alignmentSha256: expectedDataset.alignmentSha256,
    windowPlanSha256: canonicalHash({ windows: windowsForHash, evaluationCandleCount: firstChild.windowPlan.evaluationCandleCount, untouchedOosTailCandles: firstChild.windowPlan.untouchedOosTailCandles, marketCount: expectedMarketResults.length, marketSelectionPolicy: expectedWindowPlan.marketSelectionPolicy, marketSearchAdjustmentScope: expectedWindowPlan.marketSearchAdjustmentScope, capitalAllocationPolicy: expectedWindowPlan.capitalAllocationPolicy, accountReturnContract: expectedWindowPlan.accountReturnContract, quoteCurrency: expectedWindowPlan.quoteCurrency, quoteCurrencyPolicy: expectedWindowPlan.quoteCurrencyPolicy, positionSizingPolicy: expectedWindowPlan.positionSizingPolicy, benchmarkContractId: EQUAL_WEIGHT_BENCHMARK_CONTRACT }),
    marketResultsSha256: canonicalHash(expectedMarketResults),
    aggregateResultSha256: canonicalHash(result.aggregate),
    searchAdjustmentSha256: canonicalHash(result.searchAdjustment),
    benchmarksSha256: canonicalHash(expectedBenchmarks)
  };
  if (canonicalHash(result.hashes ?? null) !== canonicalHash(expectedHashes)) {
    errors.push("multi-market result provenance hashes do not match independently recomputed values");
    for (const [key, value] of Object.entries(expectedHashes)) {
      if (result.hashes?.[key] !== value) errors.push(`multi-market ${key} mismatch`);
    }
  }
  return verificationResult(errors);
}

module.exports = { verifyMultiMarketWalkForwardResult };
