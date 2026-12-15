"use strict";

// Portfolio adapter for the existing single-market Alpha Gauntlet runner. Each
// market still uses the production BacktestEngine/PaperBroker path; this module
// only allocates equal initial capital and aggregates aligned market results.
const path = require("node:path");
const { canonicalHash } = require("./canonical-hash.js");
const { buildCandidateOosReturnMatrix, buildSearchAdjustment } = require("./alpha-gauntlet-search-adjustment.js");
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
const MULTI_MARKET_LOOK_POLICY = "PER_MARKET_ALL_TRAINING_CANDIDATES_TOP3_VALIDATION_ALL_CANDIDATE_OOS_AND_ONE_FIXED_BASELINE_V1";
const FIXED_SMA_5_20_CANDIDATE_MODE = "FIXED_SMA_5_20";
const FIXED_CANDIDATE_LOOK_POLICY = "PER_MARKET_FIXED_SINGLE_CANDIDATE_TRAINING_VALIDATION_AND_OOS_WITHOUT_EXTRA_BENCHMARK_V1";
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

function failed(request, failures, marketResults = []) {
  return {
    schemaVersion: 2,
    requestId: request?.id,
    ...(request?.candidateMode === undefined ? {} : { candidateMode: request.candidateMode }),
    status: "FAIL",
    researchConclusion: "EXPLORATION_ONLY",
    promotionEligible: false,
    dataset: null,
    executionCostBasis: null,
    executionFillContract: null,
    windowPlan: null,
    marketResults,
    windows: [],
    aggregate: null,
    benchmarks: null,
    searchAdjustment: null,
    warnings: [],
    failures,
    hashes: null
  };
}

function validateEnvelope(request) {
  const errors = [];
  if (request == null || typeof request !== "object" || Array.isArray(request)) return ["request must be an object"];
  if (request.schemaVersion !== 2) errors.push(`unsupported schemaVersion: ${request.schemaVersion}`);
  if (hasUnsupportedCashFlowInput(request)) errors.push("external cash flows are unsupported by schemaVersion 2 and must not be ignored or counted as investment return");
  const candidateMode = request.candidateMode ?? "GRID_SEARCH";
  if (candidateMode !== "GRID_SEARCH" && candidateMode !== FIXED_SMA_5_20_CANDIDATE_MODE) errors.push(`unsupported candidateMode: ${candidateMode}`);
  if (!Array.isArray(request.parameterGrid)) errors.push("parameterGrid must be an array");
  else if (candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE) {
    if (request.parameterGrid.length !== 1 || request.parameterGrid[0]?.shortWindow !== 5 || request.parameterGrid[0]?.longWindow !== 20) {
      errors.push("FIXED_SMA_5_20 requires exactly one parameterGrid candidate with shortWindow 5 and longWindow 20");
    }
  } else if (request.parameterGrid.length < 4 || request.parameterGrid.length > 12) {
    errors.push("GRID_SEARCH parameterGrid must contain between 4 and 12 candidates");
  }
  if (typeof request.id !== "string" || request.id.length === 0) errors.push("request.id must be a non-empty string");
  if (!Array.isArray(request.markets) || request.markets.length < 2) errors.push("request.markets must contain at least two market datasets");
  if (Array.isArray(request.markets)) {
    let priorMarket = null;
    let referenceCandles = null;
    let referenceQuoteCurrency = null;
    for (let index = 0; index < request.markets.length; index += 1) {
      const entry = request.markets[index];
      if (entry == null || typeof entry !== "object" || Array.isArray(entry)) {
        errors.push(`markets[${index}] must be an object`);
        continue;
      }
      if (typeof entry.market !== "string" || entry.market.trim() === "") errors.push(`markets[${index}].market must be a non-empty string`);
      if (priorMarket != null && typeof entry.market === "string" && priorMarket >= entry.market) {
        errors.push("markets must be uniquely sorted by market identifier");
      }
      if (typeof entry.market === "string") priorMarket = entry.market;
      if (typeof entry.quoteCurrency !== "string" || !/^[A-Z0-9]{2,12}$/.test(entry.quoteCurrency)) {
        errors.push(`markets[${index}].quoteCurrency must be an uppercase currency code`);
      } else if (referenceQuoteCurrency == null) {
        referenceQuoteCurrency = entry.quoteCurrency;
      } else if (entry.quoteCurrency !== referenceQuoteCurrency) {
        errors.push("all markets must declare the same quote currency; FX conversion is not performed");
      }
      if (!Array.isArray(entry.candles) || entry.candles.length === 0) {
        errors.push(`markets[${index}].candles must be a non-empty array`);
        continue;
      }
      if (entry.candles.some((candle) => candle == null || typeof candle !== "object" || candle.market !== entry.market)) {
        errors.push(`markets[${index}].candles must all match the declared market`);
      }
      if (referenceCandles == null) {
        referenceCandles = entry.candles;
      } else if (entry.candles.length !== referenceCandles.length) {
        errors.push("all market datasets must have the same candle count");
      } else {
        for (let candleIndex = 0; candleIndex < referenceCandles.length; candleIndex += 1) {
          const expected = referenceCandles[candleIndex];
          const actual = entry.candles[candleIndex];
          if (expected?.openTime !== actual?.openTime || expected?.closeTime !== actual?.closeTime || expected?.interval !== actual?.interval) {
            errors.push(`market datasets are not timestamp-aligned at candle ${candleIndex}`);
            break;
          }
        }
      }
    }
  }
  return errors;
}

function makeSingleMarketRequest(request, entry, index, initialCash) {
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

function sumMetric(summaries, key) {
  return summaries.reduce((sum, summary) => sum + (summary?.tradeMetrics?.[key] ?? 0), 0);
}

function combineTradeMetrics(summaries, marketCount) {
  const closedTradeCount = sumMetric(summaries, "closedTradeCount");
  const winningTradeCount = sumMetric(summaries, "winningTradeCount");
  const losingTradeCount = sumMetric(summaries, "losingTradeCount");
  const netWinningProfit = sumMetric(summaries, "netWinningProfit");
  const netLosingLoss = sumMetric(summaries, "netLosingLoss");
  const closedTradeNetProfit = sumMetric(summaries, "closedTradeNetProfit");
  const averageWinNet = winningTradeCount ? netWinningProfit / winningTradeCount : null;
  const averageLossNet = losingTradeCount ? netLosingLoss / losingTradeCount : null;
  return {
    closedTradeCount,
    winningTradeCount,
    losingTradeCount,
    breakEvenTradeCount: sumMetric(summaries, "breakEvenTradeCount"),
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
    grossProfit: sumMetric(summaries, "grossProfit"),
    grossLoss: sumMetric(summaries, "grossLoss"),
    fillCount: sumMetric(summaries, "fillCount"),
    partialFillCount: sumMetric(summaries, "partialFillCount"),
    cancelledRemainderQuantity: sumMetric(summaries, "cancelledRemainderQuantity"),
    rejectionCount: sumMetric(summaries, "rejectionCount"),
    feesPaid: sumMetric(summaries, "feesPaid"),
    spreadCost: sumMetric(summaries, "spreadCost"),
    slippageCost: sumMetric(summaries, "slippageCost"),
    totalTradingCost: sumMetric(summaries, "totalTradingCost"),
    turnoverFractionOfInitialEquity: summaries.reduce((sum, summary) => sum + (summary?.tradeMetrics?.turnoverFractionOfInitialEquity ?? 0), 0) / marketCount,
    exposureFractionOfTestWindow: summaries.reduce((sum, summary) => sum + (summary?.tradeMetrics?.exposureFractionOfTestWindow ?? 0), 0) / marketCount
  };
}

function combineMarketWindow(marketTests, initialCash, marketCount) {
  const summaries = marketTests.map((marketTest) => marketTest.summary);
  const firstCurve = marketTests[0]?.equityCurve;
  if (!Array.isArray(firstCurve) || firstCurve.length === 0) throw new Error("MULTI_MARKET_EQUITY_CURVE_MISSING");
  const equityCurve = firstCurve.map((point, pointIndex) => {
    let equity = 0;
    for (const marketTest of marketTests) {
      const curvePoint = marketTest.equityCurve?.[pointIndex];
      if (curvePoint == null || curvePoint.timestamp !== point.timestamp || !Number.isFinite(curvePoint.equity)) {
        throw new Error("MULTI_MARKET_EQUITY_CURVES_NOT_ALIGNED");
      }
      equity += curvePoint.equity;
    }
    return { timestamp: point.timestamp, equity };
  });
  if (marketTests.some((marketTest) => marketTest.equityCurve.length !== firstCurve.length)) throw new Error("MULTI_MARKET_EQUITY_CURVES_NOT_ALIGNED");
  const finalEquity = summaries.reduce((sum, market) => sum + market.finalEquity, 0);
  const totalReturn = finalEquity / initialCash - 1;
  const tradeMetrics = combineTradeMetrics(summaries, marketCount);
  const sum = (key) => summaries.reduce((total, market) => total + (market[key] ?? 0), 0);
  const benchmarkReturn = summaries.reduce((total, market) => total + market.benchmarkReturn, 0) / marketCount;
  const maxDrawdown = require("./walk-forward-runner.js").computeMaxDrawdownFromCurve(equityCurve);
  return {
    summary: {
      totalReturn,
      maxDrawdown,
      profitFactor: tradeMetrics.profitFactor,
      tradeCount: sum("tradeCount"),
      fillCount: sum("fillCount"),
      partialFillCount: sum("partialFillCount"),
      cancelledRemainderQuantity: sum("cancelledRemainderQuantity"),
      rejectionCount: sum("rejectionCount"),
      turnover: summaries.reduce((total, market) => total + market.turnover, 0) / marketCount,
      fees: sum("fees"),
      spreadCost: sum("spreadCost"),
      slippageCost: sum("slippageCost"),
      totalTradingCost: sum("totalTradingCost"),
      benchmarkReturn,
      benchmarkExcessReturn: totalReturn - benchmarkReturn,
      initialEquity: initialCash,
      finalEquity,
      tradeMetrics
    },
    equityCurve
  };
}

function aggregateLookAccounting(marketResults) {
  const keys = ["declaredLookCount", "observedLookCount", "trainingCandidateEvaluations", "validationCandidateEvaluations", "selectedTestCandidateEvaluations", "allCandidateOosEvaluations", "fixedParameterBenchmarkEvaluations"];
  const totals = Object.fromEntries(keys.map((key) => [key, marketResults.reduce((sum, entry) => sum + (entry.result.aggregate.lookAccounting?.[key] ?? 0), 0)]));
  return {
    contractId: "ALPHA_GAUNTLET_CANDIDATE_EVALUATION_LOOKS_V1",
    basis: "PER_MARKET_MODEL_BACKTEST_RUNS; CASH_AND_EQUAL_WEIGHT_BUY_AND_HOLD_ARE_REFERENCE_BASELINES_NOT_SEARCHED_CANDIDATES",
    ...totals,
    plannedWindowCount: marketResults[0].result.windowPlan.totalWindows,
    candidateCount: marketResults[0].result.parameterGrid.length * marketResults.length,
    perMarketCandidateCount: marketResults[0].result.parameterGrid.length,
    marketCount: marketResults.length,
    validationLimitPerWindow: marketResults[0].result.aggregate.lookAccounting.validationLimitPerWindow * marketResults.length,
    correctionStatus: "CUMULATIVE_ALPHA_SPENDING_AND_PBO_RECORDED_SEPARATELY"
  };
}

function buildPortfolioAggregate(windows, initialCash, testWindowCandles, candleInterval, lookAccounting, marketResults) {
  const passed = windows.filter((window) => window.status === "PASS");
  const returns = passed.map((window) => window.test.summary.totalReturn);
  const windowTradeMetrics = passed.map((window) => window.test.summary.tradeMetrics);
  const sumTradeMetric = (key) => windowTradeMetrics.reduce((total, metrics) => total + (metrics?.[key] ?? 0), 0);
  const closedTradeCount = sumTradeMetric("closedTradeCount");
  const winningTradeCount = sumTradeMetric("winningTradeCount");
  const losingTradeCount = sumTradeMetric("losingTradeCount");
  const netWinningProfit = sumTradeMetric("netWinningProfit");
  const netLosingLoss = sumTradeMetric("netLosingLoss");
  const closedTradeNetProfit = sumTradeMetric("closedTradeNetProfit");
  const averageWinNet = winningTradeCount ? netWinningProfit / winningTradeCount : null;
  const averageLossNet = losingTradeCount ? netLosingLoss / losingTradeCount : null;
  const totalTurnover = sumTradeMetric("turnoverFractionOfInitialEquity");
  const tradeMetrics = {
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
    turnoverFractionOfInitialEquityAcrossWindows: totalTurnover,
    meanTurnoverFractionOfInitialEquityPerWindow: passed.length ? totalTurnover / passed.length : 0,
    meanExposureFractionPerTestWindow: passed.length
      ? sumTradeMetric("exposureFractionOfTestWindow") / passed.length
      : 0
  };
  const sorted = [...returns].sort((left, right) => left - right);
  let sequentialCapital = initialCash;
  let peak = null;
  let maxDrawdown = 0;
  for (const window of passed) {
    for (const point of window.test.equityCurve) {
      const equity = sequentialCapital * (point.equity / initialCash);
      peak = peak == null ? equity : Math.max(peak, equity);
      if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - equity) / peak);
    }
    sequentialCapital *= 1 + window.test.summary.totalReturn;
  }
  const riskMetrics = require("./walk-forward-runner.js").summarizeOosWindowRiskMetrics(passed, testWindowCandles, candleInterval);
  return {
    windowCount: windows.length,
    passedWindowCount: passed.length,
    profitableTestWindows: returns.filter((value) => value > 0).length,
    losingTestWindows: returns.filter((value) => value < 0).length,
    noTradeTestWindows: passed.filter((window) => window.test.summary.tradeCount === 0).length,
    positiveReturnRatio: passed.length ? returns.filter((value) => value > 0).length / passed.length : 0,
    compoundedOosReturn: returns.reduce((multiplier, value) => multiplier * (1 + value), 1) - 1,
    aggregateMaxDrawdown: maxDrawdown,
    maxDrawdownConvention: "PEAK_TO_TROUGH_FRACTION_OF_SEQUENTIALLY_COMPOUNDED_EQUAL_WEIGHT_MARK_TO_MARKET_EQUITY",
    riskMetrics,
    lookAccounting,
    averageTestReturn: returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length : 0,
    medianTestReturn: sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2,
    worstTestReturn: sorted[0] ?? 0,
    bestTestReturn: sorted.at(-1) ?? 0,
    totalTrades: passed.reduce((sum, window) => sum + window.test.summary.tradeCount, 0),
    totalFees: passed.reduce((sum, window) => sum + window.test.summary.fees, 0),
    totalTradingCost: passed.reduce((sum, window) => sum + window.test.summary.totalTradingCost, 0),
    tradeMetrics,
    averageProfitFactor: (() => {
      const values = passed.map((window) => window.test.summary.profitFactor).filter((value) => value != null);
      return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
    })(),
    marketCount: marketResults.length,
    marketSelectionPolicy: "INDEPENDENT_WALK_FORWARD_SELECTION_PER_MARKET; EQUAL_INITIAL_CAPITAL_PER_MARKET",
    regimeSplitByMarket: marketResults.map((entry) => ({ market: entry.market, regimeSplit: entry.result.aggregate.regimeSplit }))
  };
}

function runMultiMarketWalkForwardRequest(request, options = {}, runSingleMarket) {
  const envelopeErrors = validateEnvelope(request);
  if (envelopeErrors.length) return failed(request, envelopeErrors);
  if (typeof runSingleMarket !== "function") return failed(request, ["single-market Alpha Gauntlet runner is unavailable"]);
  const repositoryRoot = options.repositoryRoot || path.resolve(__dirname, "..", "..");
  const totalInitialCash = request.execution?.initialCash;
  const perMarketCash = totalInitialCash / request.markets.length;
  if (!Number.isFinite(perMarketCash) || perMarketCash <= 0) return failed(request, ["execution.initialCash must allocate positive equal capital to every market"]);

  const childRequests = request.markets.map((entry, index) => makeSingleMarketRequest(request, entry, index, perMarketCash));
  if (typeof options.onSearchStart === "function") {
    if (typeof options.validateSingleMarketRequest !== "function") {
      return failed(request, ["single-market request validator is unavailable before look reservation"]);
    }
    const childValidationErrors = childRequests.flatMap((childRequest) =>
      options.validateSingleMarketRequest(childRequest).map((error) => `${childRequest.market}: ${error}`));
    if (childValidationErrors.length) return failed(request, childValidationErrors);
  }

  const marketResults = childRequests.map((childRequest, index) => {
    // The authoritative familywise adjustment is built once over all market/candidate
    // pairs below. Child adjustments remain market-scoped diagnostics.
    const result = runSingleMarket(childRequest, {
      repositoryRoot,
      ...(index === 0 && typeof options.onSearchStart === "function" ? { onSearchStart: options.onSearchStart } : {})
    });
    return { market: childRequest.market, requestSha256: canonicalHash(childRequest), result };
  });
  const childFailures = marketResults.flatMap((entry) => {
    if (entry.result?.status !== "PASS") {
      return (entry.result?.failures ?? [`${entry.market}: single-market run failed`]).map((failure) => `${entry.market}: ${failure}`);
    }
    if (!Array.isArray(entry.result.windows) || entry.result.windows.length === 0) {
      return [`${entry.market}: single-market result must contain at least one window`];
    }
    return entry.result.windows.flatMap((window, windowIndex) => window?.status === "PASS"
      ? []
      : [`${entry.market} child window ${windowIndex} status is not PASS`]);
  });
  if (childFailures.length) return failed(request, childFailures, marketResults);

  const firstChild = marketResults[0].result;
  const grid = firstChild.parameterGrid;
  if (marketResults.some((entry) => entry.result.windows.length !== firstChild.windows.length
    || entry.result.windows.some((window, index) => canonicalHash(window.boundaries) !== canonicalHash(firstChild.windows[index]?.boundaries)))) {
    return failed(request, ["market Walk-Forward windows are not aligned"], marketResults);
  }
  const initialCash = request.execution.initialCash;
  const windows = firstChild.windows.map((firstWindow, windowIndex) => {
    const perMarketWindows = marketResults.map((entry) => entry.result.windows[windowIndex]);
    const test = combineMarketWindow(perMarketWindows.map((window) => window.test), initialCash, marketResults.length);
    const oosCandidateEvaluations = marketResults.flatMap((entry) => {
      const marketWindow = entry.result.windows[windowIndex];
      return marketWindow.oosCandidateEvaluations.map((candidate) => ({
        candidateId: `${entry.market}::${candidate.candidateId}`,
        market: entry.market,
        shortWindow: candidate.shortWindow,
        longWindow: candidate.longWindow,
        netReturn: candidate.netReturn
      }));
    });
    const selectedParametersByMarket = marketResults.map((entry, index) => ({ market: entry.market, ...perMarketWindows[index].selectedParameter }));
    const combined = {
      index: windowIndex,
      boundaries: firstWindow.boundaries,
      status: "PASS",
      selectedParametersByMarket,
      test,
      oosCandidateEvaluations,
      selectionLookCounts: {
        trainingCandidates: perMarketWindows.reduce((sum, window) => sum + window.selectionLookCounts.trainingCandidates, 0),
        validationCandidates: perMarketWindows.reduce((sum, window) => sum + window.selectionLookCounts.validationCandidates, 0),
        selectedTestCandidate: perMarketWindows.reduce((sum, window) => sum + window.selectionLookCounts.selectedTestCandidate, 0),
        allCandidateOosEvaluations: perMarketWindows.reduce((sum, window) => sum + window.selectionLookCounts.allCandidateOosEvaluations, 0)
      }
    };
    combined.hashes = {
      testSummarySha256: canonicalHash(combined.test.summary),
      testEquityCurveSha256: canonicalHash(combined.test.equityCurve)
    };
    return combined;
  });

  const lookAccounting = aggregateLookAccounting(marketResults);
  const aggregate = buildPortfolioAggregate(windows, initialCash, request.windows.testCandles, request.markets[0].candles[0].interval, lookAccounting, marketResults);
  const equalWeightReturns = windows.map((window) => window.test.summary.benchmarkReturn);
  const equalWeightCompounded = equalWeightReturns.reduce((multiplier, value) => multiplier * (1 + value), 1) - 1;
  const fixedMarketCandidateRows = marketResults.flatMap((entry) => grid.map((candidate) => ({
    candidateId: `${entry.market}::${candidate.shortWindow}/${candidate.longWindow}`,
    returns: windows.map((window) => window.oosCandidateEvaluations.find((row) => row.candidateId === `${entry.market}::${candidate.shortWindow}/${candidate.longWindow}`)?.netReturn)
  })));
  for (const row of fixedMarketCandidateRows) {
    if (row.returns.some((value) => !Number.isFinite(value))) {
      return failed(request, [`missing OOS candidate return for ${row.candidateId}`], marketResults);
    }
  }
  const matrix = buildCandidateOosReturnMatrix(fixedMarketCandidateRows, windows.map((window) => window.index), fixedMarketCandidateRows.length);
  const searchAdjustedEvidence = require(path.join(repositoryRoot, "dist", "apps", "desktop", "src", "cloud", "researchSearchAdjustedEvidence.js"));
  const verifiedFamilywiseLookCounts = getVerifiedFamilywiseLookCounts(options);
  const searchAdjustment = buildSearchAdjustment({
    matrix,
    priorDeclaredLookCount: options.priorDeclaredLookCount ?? 0,
    priorLookCountFallbackRows: options.priorLookCountFallbackRows ?? 0,
    currentDeclaredLookCount: grid.length * marketResults.length,
    runStatus: "PASS",
    pboModule: searchAdjustedEvidence,
    verifiedFamilywiseLookCounts
  });
  const candleAlignment = request.markets[0].candles.map(({ openTime, closeTime }) => ({ openTime, closeTime }));
  const datasetMarkets = marketResults.map((entry) => ({
    market: entry.market,
    quoteCurrency: request.markets.find((market) => market.market === entry.market).quoteCurrency,
    candleCount: entry.result.dataset.candleCount,
    datasetContentSha256: entry.result.dataset.datasetContentSha256
  }));
  const windowsForHash = windows.map(({ index, boundaries }) => ({ index, boundaries }));
  const result = {
    schemaVersion: 2,
    requestId: request.id,
    ...(request.candidateMode === undefined ? {} : { candidateMode: request.candidateMode }),
    status: "PASS",
    researchConclusion: "EXPLORATION_ONLY",
    promotionEligible: false,
    dataset: {
      marketCount: datasetMarkets.length,
      quoteCurrency: request.markets[0].quoteCurrency,
      currencyPolicy: QUOTE_CURRENCY_POLICY,
      candleCount: datasetMarkets[0].candleCount,
      interval: request.markets[0].candles[0].interval,
      markets: datasetMarkets,
      alignmentSha256: canonicalHash(candleAlignment),
      datasetContentSha256: canonicalHash(datasetMarkets)
    },
    executionCostBasis: firstChild.executionCostBasis,
    executionFillContract: firstChild.executionFillContract,
    windowPlan: {
      ...firstChild.windowPlan,
      marketCount: marketResults.length,
      marketSelectionPolicy: "INDEPENDENT_WALK_FORWARD_SELECTION_PER_MARKET",
      marketSearchAdjustmentScope: "MARKET_SCOPED_CHILD_DIAGNOSTIC; TOP_LEVEL_PORTFOLIO_SEARCH_ADJUSTMENT_IS_AUTHORITATIVE",
      capitalAllocationPolicy: "EQUAL_INITIAL_CAPITAL_PER_MARKET_AT_EACH_OOS_WINDOW_START",
      accountReturnContract: ACCOUNT_RETURN_CONTRACT,
      quoteCurrency: request.markets[0].quoteCurrency,
      quoteCurrencyPolicy: QUOTE_CURRENCY_POLICY,
      positionSizingPolicy: POSITION_SIZING_POLICY,
      benchmarkContractId: EQUAL_WEIGHT_BENCHMARK_CONTRACT,
      lookAccountingPolicy: request.candidateMode === FIXED_SMA_5_20_CANDIDATE_MODE ? FIXED_CANDIDATE_LOOK_POLICY : MULTI_MARKET_LOOK_POLICY,
      declaredLookCount: lookAccounting.declaredLookCount
    },
    markets: marketResults,
    windows,
    aggregate,
    benchmarks: {
      cash: { compoundedReturn: 0, vsSelected: aggregate.compoundedOosReturn },
      equalWeightBuyAndHold: {
        contractId: EQUAL_WEIGHT_BENCHMARK_CONTRACT,
        allocationPolicy: "EQUAL_INITIAL_CAPITAL_PER_MARKET_AT_EACH_OOS_WINDOW_START",
        holdingPolicy: "BUY_AT_FIRST_TEST_OBSERVATION_AND_MARK_TO_MARKET_AT_FINAL_TEST_OBSERVATION",
        rebalancing: "REBALANCE_TO_EQUAL_INITIAL_CAPITAL_AT_EACH_NON_OVERLAPPING_OOS_WINDOW_START",
        costPolicy: "BACKTEST_ENGINE_ENTRY_COSTS_ONLY; NO_TERMINAL_SELL_IS_EXECUTED",
        compoundedReturn: equalWeightCompounded,
        vsSelected: aggregate.compoundedOosReturn - equalWeightCompounded
      }
    },
    searchAdjustment,
    warnings: [],
    failures: []
  };
  result.hashes = {
    requestSha256: canonicalHash(request),
    datasetContentSha256: result.dataset.datasetContentSha256,
    alignmentSha256: result.dataset.alignmentSha256,
    windowPlanSha256: canonicalHash({ windows: windowsForHash, evaluationCandleCount: firstChild.windowPlan.evaluationCandleCount, untouchedOosTailCandles: firstChild.windowPlan.untouchedOosTailCandles, marketCount: marketResults.length, marketSelectionPolicy: result.windowPlan.marketSelectionPolicy, marketSearchAdjustmentScope: result.windowPlan.marketSearchAdjustmentScope, capitalAllocationPolicy: result.windowPlan.capitalAllocationPolicy, accountReturnContract: result.windowPlan.accountReturnContract, quoteCurrency: result.windowPlan.quoteCurrency, quoteCurrencyPolicy: result.windowPlan.quoteCurrencyPolicy, positionSizingPolicy: result.windowPlan.positionSizingPolicy, benchmarkContractId: EQUAL_WEIGHT_BENCHMARK_CONTRACT }),
    marketResultsSha256: canonicalHash(marketResults),
    aggregateResultSha256: canonicalHash(aggregate),
    searchAdjustmentSha256: canonicalHash(searchAdjustment),
    benchmarksSha256: canonicalHash(result.benchmarks)
  };
  return result;
}

module.exports = { EQUAL_WEIGHT_BENCHMARK_CONTRACT, MULTI_MARKET_LOOK_POLICY, POSITION_SIZING_POLICY, QUOTE_CURRENCY_POLICY, runMultiMarketWalkForwardRequest };
