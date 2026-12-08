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
const { isMainThread } = require("node:worker_threads");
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
const { GAUNTLET_RESOURCE_LIMITS } = require("./walk-forward-resource-budget.js");

const MIN_CANDIDATES = 4;
const MAX_CANDIDATES = 12;
const MAX_GAUNTLET_MARKETS = 12;
const VALIDATION_SHORTLIST_SIZE = 3;
const MIN_COMPLETED_ENTRY_LOTS_PER_FOLD = 30;
const SERIALIZED_GAUNTLET_RISK_PROVIDER = "NONE";
const SERIALIZED_GAUNTLET_NET_R_UNAVAILABLE_REASON = "the serialized Gauntlet request has no approved risk-layer initial-risk provider; per-trade net R remains unavailable";

function estimateGauntletWorkUnits(request) {
  if (request?.gauntlet == null || !Array.isArray(request.candles) || !Array.isArray(request.parameterGrid)) return null;
  const policy = request.gauntlet;
  const windows = request.windows ?? {};
  if (![policy.untouchedOosCandles, policy.purgeCandles, policy.embargoCandles, windows.trainingCandles, windows.validationCandles, windows.testCandles, windows.stepCandles, policy.bootstrap?.replicates].every(Number.isSafeInteger) ||
      policy.untouchedOosCandles < 1 || policy.purgeCandles < 0 || policy.embargoCandles < 0 || windows.trainingCandles < 1 || windows.validationCandles < 0 || windows.testCandles < 1 || windows.stepCandles < 1 || policy.bootstrap.replicates < 1) return null;
  const evaluatedCandlesPerMarket = Math.max(0, request.candles.length - policy.untouchedOosCandles);
  const minimumSpan = windows.trainingCandles + windows.validationCandles + policy.purgeCandles + policy.embargoCandles + windows.testCandles;
  const plannedWindowCount = evaluatedCandlesPerMarket < minimumSpan
    ? 0
    : Math.floor((evaluatedCandlesPerMarket - minimumSpan) / windows.stepCandles) + 1;
  const weights = request.parameterGrid.map((candidate) => candidate?.shortWindow + candidate?.longWindow);
  if (weights.some((weight) => !Number.isSafeInteger(weight) || weight <= 0)) return null;
  const sortedWeights = [...weights].sort((a, b) => b - a);
  const sumWeights = (values) => values.reduce((sum, value) => sum + BigInt(value), 0n);
  const trainWork = BigInt(windows.trainingCandles) * sumWeights(weights);
  const validationWork = BigInt(windows.validationCandles) * sumWeights(sortedWeights.slice(0, VALIDATION_SHORTLIST_SIZE));
  // Every declared candidate is executed on each outer test fold. Counting only
  // the heaviest candidate understates the deterministic preflight workload.
  const testWork = BigInt(windows.testCandles) * sumWeights(weights);
  const marketCount = 1 + (Array.isArray(request.marketPanels) ? request.marketPanels.length : 0);
  const backtestUnits = BigInt(plannedWindowCount) * BigInt(marketCount) * (trainWork + validationWork + testWork);
  // The reality-check, candidate confidence intervals, and per-candidate baseline
  // tests perform at most seven bootstrap passes per candidate/fold/replicate.
  const bootstrapUnits = BigInt(plannedWindowCount) * BigInt(request.parameterGrid.length) * BigInt(policy.bootstrap.replicates) * 7n;
  const total = backtestUnits + bootstrapUnits;
  return {
    evaluatedCandlesPerMarket,
    marketCount,
    plannedWindowCount,
    estimatedWorkUnits: total > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(total)
  };
}

function validateGauntletResourceBudget(request) {
  const estimate = estimateGauntletWorkUnits(request);
  if (estimate == null) return ["Gauntlet resource work cannot be safely estimated; refusing request"];
  const errors = [];
  if (estimate.evaluatedCandlesPerMarket > GAUNTLET_RESOURCE_LIMITS.evaluatedCandlesPerMarket) {
    errors.push(`Gauntlet evaluated candles per market exceed the fixed cap (${GAUNTLET_RESOURCE_LIMITS.evaluatedCandlesPerMarket})`);
  }
  if (estimate.estimatedWorkUnits > GAUNTLET_RESOURCE_LIMITS.estimatedWorkUnits) {
    errors.push(`Gauntlet estimated work exceeds the fixed budget (${GAUNTLET_RESOURCE_LIMITS.estimatedWorkUnits})`);
  }
  return errors;
}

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

  // Validate only array metadata before touching candle fields. A malformed
  // reserve must never turn the protected OOS suffix into the evaluation prefix.
  let reservedOosCount = 0;
  if (request.gauntlet !== undefined) {
    const reserve = request.gauntlet?.untouchedOosCandles;
    if (!Number.isSafeInteger(reserve) || reserve < 1) {
      errors.push("gauntlet.untouchedOosCandles must reserve at least one final candle");
      return errors;
    }
    if (!Array.isArray(request.candles) || request.candles.length === 0) {
      errors.push("request.candles must be a non-empty array");
      return errors;
    }
    if (reserve > request.candles.length) {
      errors.push("gauntlet.untouchedOosCandles cannot exceed the primary candle count");
      return errors;
    }
    reservedOosCount = reserve;
    if (request.marketPanels !== undefined) {
      if (!Array.isArray(request.marketPanels) || request.marketPanels.length < 1 || request.marketPanels.length >= MAX_GAUNTLET_MARKETS) {
        errors.push(`marketPanels must contain between 1 and ${MAX_GAUNTLET_MARKETS - 1} additional markets`);
        return errors;
      }
      const seenMarkets = new Set([request.market]);
      let previousMarket = "";
      for (const panel of request.marketPanels) {
        if (panel == null || typeof panel !== "object" || typeof panel.market !== "string" || panel.market.length === 0) {
          errors.push("each marketPanels entry needs a non-empty market");
          return errors;
        }
        if (seenMarkets.has(panel.market)) {
          errors.push(`duplicate market panel: ${panel.market}`);
          return errors;
        }
        if (previousMarket && panel.market <= previousMarket) {
          errors.push("marketPanels must be sorted by market in ascending lexical order");
          return errors;
        }
        previousMarket = panel.market;
        seenMarkets.add(panel.market);
      }
      for (const panel of request.marketPanels) {
        if (!Array.isArray(panel?.candles) || panel.candles.length !== request.candles.length) {
          errors.push("every market panel candle count must match the primary market before candle validation");
          return errors;
        }
      }
    }
  }

  if (!Array.isArray(request.candles) || request.candles.length === 0) {
    errors.push("request.candles must be a non-empty array");
  } else {
    const evaluationCandles = request.candles.slice(0, request.candles.length - reservedOosCount);
    try {
      modules.researchDataset.validateResearchCandles(evaluationCandles, { allowMissing: false });
      if (evaluationCandles[0]?.market !== request.market) errors.push("request.candles market must match request.market");
    }
    catch (error) { errors.push(`candles failed validation: ${error instanceof Error ? error.message : String(error)}`); }
  }

  if (request.marketPanels !== undefined && request.gauntlet === undefined) errors.push("marketPanels are supported only for the exploration Gauntlet request");
  if (request.marketPanels !== undefined) {
    if (!Array.isArray(request.marketPanels) || request.marketPanels.length < 1 || request.marketPanels.length >= MAX_GAUNTLET_MARKETS) {
      errors.push(`marketPanels must contain between 1 and ${MAX_GAUNTLET_MARKETS - 1} additional markets`);
    } else if (Array.isArray(request.candles) && request.candles.length > 0) {
      const evaluationCount = request.candles.length - reservedOosCount;
      const primary = request.candles.slice(0, evaluationCount);
      const seenMarkets = new Set([request.market]);
      let previousMarket = "";
      for (const panel of request.marketPanels) {
        if (panel == null || typeof panel !== "object" || typeof panel.market !== "string" || panel.market.length === 0) {
          errors.push("each marketPanels entry needs a non-empty market");
          continue;
        }
        if (seenMarkets.has(panel.market)) errors.push(`duplicate market panel: ${panel.market}`);
        if (previousMarket && panel.market <= previousMarket) errors.push("marketPanels must be sorted by market in ascending lexical order");
        previousMarket = panel.market;
        seenMarkets.add(panel.market);
        if (!Array.isArray(panel.candles) || panel.candles.length !== request.candles.length) {
          errors.push(`market panel ${panel.market} candle count must match the primary market`);
          continue;
        }
        const evaluationCandles = panel.candles.slice(0, evaluationCount);
        try { modules.researchDataset.validateResearchCandles(evaluationCandles, { allowMissing: false }); }
        catch (error) { errors.push(`market panel ${panel.market} failed validation: ${error instanceof Error ? error.message : String(error)}`); continue; }
        if (evaluationCandles[0]?.market !== panel.market) errors.push(`market panel ${panel.market} must match its candle market`);
        if (evaluationCandles.length !== primary.length) errors.push(`market panel ${panel.market} evaluation count differs from the primary market`);
        for (let index = 0; index < Math.min(primary.length, evaluationCandles.length); index += 1) {
          const left = primary[index]; const right = evaluationCandles[index];
          if (left.interval !== right.interval || left.openTime !== right.openTime || left.closeTime !== right.closeTime) {
            errors.push(`market panel ${panel.market} timestamps must exactly align with the primary market`);
            break;
          }
        }
      }
    }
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
  if (request.gauntlet !== undefined && Array.isArray(grid) && Number.isSafeInteger(request.gauntlet?.featureLookbackCandles)) {
    const maximumCandidateLookback = grid.reduce((maximum, candidate) =>
      isPositiveInteger(candidate?.longWindow) ? Math.max(maximum, candidate.longWindow) : maximum, 0);
    if (maximumCandidateLookback > request.gauntlet.featureLookbackCandles) {
      errors.push("gauntlet.featureLookbackCandles is smaller than the maximum candidate longWindow");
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
  if (request.gauntlet !== undefined) errors.push(...validateGauntletResourceBudget(request));

  return errors;
}

function sortedGrid(grid) {
  return [...grid].sort((a, b) => a.shortWindow - b.shortWindow || a.longWindow - b.longWindow);
}

function resolveMarketPanels(request, evaluationCandles) {
  const panels = [{ market: request.market, candles: evaluationCandles }];
  for (const panel of request.marketPanels ?? []) {
    panels.push({ market: panel.market, candles: panel.candles.slice(0, evaluationCandles.length) });
  }
  return panels;
}

function computeMarketDatasetHashes(modules, panels) {
  return panels.map(({ market, candles }) => ({
    market,
    candleCount: candles.length,
    contentSha256: modules.researchDataset.calculateCandleSha256(candles)
  }));
}

function createGauntletRequestHash(request, primaryCandleCount, marketHashes, reservedOosCount) {
  const { contentSha256: primaryHash } = marketHashes[0];
  const hashInput = {
    ...request,
    candles: { evaluatedCount: primaryCandleCount, evaluatedSha256: primaryHash, reservedOosCount }
  };
  if (request.marketPanels !== undefined) {
    hashInput.marketPanels = marketHashes.slice(1).map(({ market, candleCount, contentSha256 }) => ({ market, evaluatedCount: candleCount, evaluatedSha256: contentSha256 }));
  }
  return canonicalHash(hashInput);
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

function runCandidate(modules, points, param, execConfig, marketPointPanels = null) {
  const factory = () => new modules.strategyEngine.SmaCrossoverStrategy(param.shortWindow, param.longWindow);
  if (marketPointPanels && marketPointPanels.length > 1) {
    const allocation = execConfig.initialCash / marketPointPanels.length;
    const riskPolicy = { ...(execConfig.riskPolicy ?? {}) };
    // maxRealizedLoss is a quote-currency portfolio ceiling. Split it across
    // the independently managed, equally funded market subaccounts.
    if (Number.isFinite(riskPolicy.maxRealizedLoss)) riskPolicy.maxRealizedLoss /= marketPointPanels.length;
    const results = marketPointPanels.map(({ market, points: panelPoints }) => modules.backtestEngine.runBacktest(panelPoints, factory, {
      ...execConfig,
      market,
      initialCash: allocation,
      riskPolicy
    }));
    return aggregateMarketResults(results, marketPointPanels, execConfig.initialCash, execConfig.market);
  }
  return modules.backtestEngine.runBacktest(points, factory, execConfig);
}

function aggregateMarketResults(results, marketPointPanels, initialCash, primaryMarket) {
  if (results.length === 0 || results.length !== marketPointPanels.length) throw new Error("EQUAL_WEIGHT_MARKET_RESULT_COUNT_MISMATCH");
  const referenceCurve = results[0].equityCurve;
  if (!Array.isArray(referenceCurve) || referenceCurve.length === 0) throw new Error("EQUAL_WEIGHT_EQUITY_CURVE_MISSING");
  for (const result of results) {
    if (!Array.isArray(result.equityCurve) || result.equityCurve.length !== referenceCurve.length) throw new Error("EQUAL_WEIGHT_EQUITY_CURVE_LENGTH_MISMATCH");
    for (let index = 0; index < referenceCurve.length; index += 1) {
      if (result.equityCurve[index].timestamp !== referenceCurve[index].timestamp) throw new Error("EQUAL_WEIGHT_EQUITY_CURVE_TIMESTAMP_MISMATCH");
    }
  }
  const equityCurve = referenceCurve.map((point, index) => ({
    timestamp: point.timestamp,
    equity: results.reduce((sum, result) => sum + result.equityCurve[index].equity, 0)
  }));
  const finalEquity = equityCurve.at(-1).equity;
  const totalReturn = finalEquity / initialCash - 1;
  const maxDrawdown = computeMaxDrawdownFromCurve(equityCurve);
  const primaryIndex = marketPointPanels.findIndex(({ market }) => market === primaryMarket);
  if (primaryIndex < 0) throw new Error("EQUAL_WEIGHT_PRIMARY_MARKET_MISSING");
  const primaryMarketBuyAndHoldReturn = results[primaryIndex].benchmark.buyAndHoldReturn;
  const equalWeightBasketReturn = results.reduce((sum, result) => sum + result.benchmark.buyAndHoldReturn, 0) / results.length;
  // The multi-market portfolio comparator uses the same declared market set as
  // the strategy. Keep the primary-market-only number as diagnostic metadata.
  const buyAndHoldReturn = equalWeightBasketReturn;
  const trades = results.flatMap((result, index) => result.trades.map((trade) => ({ ...trade, market: marketPointPanels[index].market })));
  const tradeCount = results.reduce((sum, result) => sum + result.performance.trades, 0);
  const grossProfit = results.reduce((sum, result) => sum + (result.performance.grossProfit ?? 0), 0);
  const grossLoss = results.reduce((sum, result) => sum + (result.performance.grossLoss ?? 0), 0);
  const netWinningProfit = results.reduce((sum, result) => sum + (result.performance.netWinningProfit ?? 0), 0);
  const netLosingLoss = results.reduce((sum, result) => sum + (result.performance.netLosingLoss ?? 0), 0);
  const netProfit = results.reduce((sum, result) => sum + (result.performance.netProfit ?? 0), 0);
  const winCount = results.reduce((sum, result) => sum + result.performance.winRate * result.performance.trades, 0);
  const lossCount = results.reduce((sum, result) => sum + result.performance.lossRate * result.performance.trades, 0);
  const performance = {
    profitFactor: netLosingLoss > 0 ? netWinningProfit / netLosingLoss : netWinningProfit > 0 ? undefined : 0,
    expectancy: tradeCount > 0 ? netProfit / tradeCount : undefined,
    averageWin: winCount > 0 ? netWinningProfit / winCount : undefined,
    averageLoss: lossCount > 0 ? netLosingLoss / lossCount : undefined,
    winRate: tradeCount > 0 ? winCount / tradeCount : 0,
    lossRate: tradeCount > 0 ? lossCount / tradeCount : 0,
    exposure: results.reduce((sum, result) => sum + result.performance.exposure, 0) / results.length,
    trades: tradeCount,
    grossProfit,
    grossLoss,
    netWinningProfit,
    netLosingLoss,
    netProfit
  };
  const sumMetric = (key) => results.reduce((sum, result) => sum + (result.metrics[key] ?? 0), 0);
  const metrics = {
    initialEquity: initialCash,
    finalEquity,
    totalReturn,
    benchmarkReturn: buyAndHoldReturn,
    excessReturn: totalReturn - buyAndHoldReturn,
    outperformance: totalReturn - buyAndHoldReturn,
    maxDrawdown,
    turnover: results.reduce((sum, result) => sum + result.metrics.turnover * result.metrics.initialEquity, 0) / initialCash,
    fillCount: sumMetric("fillCount"),
    rejectionCount: sumMetric("rejectionCount"),
    feesPaid: sumMetric("feesPaid"),
    spreadCost: sumMetric("spreadCost"),
    slippageCost: sumMetric("slippageCost"),
    totalTradingCost: sumMetric("totalTradingCost")
  };
  return {
    metrics,
    decisions: results.flatMap((result) => result.decisions),
    equityCurve,
    trades,
    performance,
    equityAnalytics: { maximumDrawdown: maxDrawdown },
    benchmark: { strategyReturn: totalReturn, buyAndHoldReturn, primaryMarketBuyAndHoldReturn, equalWeightBasketReturn, outperformance: totalReturn - buyAndHoldReturn },
    openPosition: { status: results.some((result) => result.openPosition.status === "OPEN_POSITION") ? "OPEN_POSITION" : "FLAT", markets: results.map((result, index) => ({ market: marketPointPanels[index].market, ...result.openPosition })) },
    finalPaperState: Object.fromEntries(results.map((result, index) => [marketPointPanels[index].market, result.finalPaperState]))
  };
}

class CandidateTrialExecutionError extends Error {
  constructor(context, records) {
    super("CANDIDATE_EXECUTION_FAILED");
    this.name = "CandidateTrialExecutionError";
    this.context = context;
    this.trialRecords = records;
  }
}

function runCandidateAttempt(modules, points, param, execConfig, attemptContext, marketPointPanels = null) {
  if (!attemptContext) return runCandidate(modules, points, param, execConfig, marketPointPanels);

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
    result = runCandidate(modules, points, param, execConfig, marketPointPanels);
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

function evaluateCandidates(modules, grid, points, execConfig, minimumTrades, attemptContextFor = null, marketPointPanels = null) {
  return grid.map((param) => {
    const attemptContext = attemptContextFor?.("TRAIN", param) ?? null;
    const result = runCandidateAttempt(modules, points, param, execConfig, attemptContext, marketPointPanels);
    const eligible = result.performance.trades >= minimumTrades;
    return { param, result, eligible, score: eligible ? computeScore(result) : null };
  });
}

function selectCandidate(evaluatedTraining, validationPoints, modules, execConfig, attemptContextFor = null, validationMarketPointPanels = null) {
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
    const validationResult = runCandidateAttempt(modules, validationPoints, candidate.param, execConfig, attemptContext, validationMarketPointPanels);
    return { ...candidate, validationResult, validationScore: computeScore(validationResult) };
  });
  withValidation.sort((a, b) => (b.validationScore - a.validationScore) || compareTieBreak(
    { param: a.param, result: a.validationResult },
    { param: b.param, result: b.validationResult }
  ));
  const winner = withValidation[0];
  return { selected: winner.param, trainResult: winner.result, validationResult: winner.validationResult, selectionReason: `best validation RETURN_OVER_DRAWDOWN score among top ${shortlist.length} training-ranked candidates` };
}

function closeEnough(left, right) {
  return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= Math.max(1e-9, Math.abs(right) * 1e-9);
}

function normalizeFoldMarkets(result, declaredMarkets) {
  const declared = [...new Set(declaredMarkets.filter((market) => typeof market === "string" && market.length > 0))];
  if (declared.length > 0) return declared;
  const fromResult = Array.isArray(result?.openPosition?.markets)
    ? result.openPosition.markets.map((entry) => entry?.market)
    : [];
  const fromTrades = Array.isArray(result?.trades) ? result.trades.map((trade) => trade?.market) : [];
  return [...new Set([...fromResult, ...fromTrades].filter((market) => typeof market === "string" && market.length > 0))];
}

function foldOpenPositionSummary(result, markets) {
  const openPosition = result?.openPosition;
  if (Array.isArray(openPosition?.markets)) {
    const positions = openPosition.markets.map((entry) => ({ market: entry?.market, status: entry?.status }));
    const positionMarkets = positions.map((entry) => entry.market);
    const uniqueMarkets = new Set(positionMarkets);
    const declaredMatches = markets.length === 0 || (uniqueMarkets.size === markets.length && markets.every((market) => uniqueMarkets.has(market)));
    const valid = positions.length > 0 && uniqueMarkets.size === positions.length && declaredMatches &&
      positions.every((entry) => typeof entry.market === "string" && ["FLAT", "OPEN_POSITION"].includes(entry.status));
    const hasOpen = positions.some((entry) => entry.status === "OPEN_POSITION");
    const overallStatus = valid ? (hasOpen ? "OPEN_POSITION" : "FLAT") : "UNKNOWN";
    return openPosition.status === overallStatus ? { status: overallStatus, positions } : { status: "UNKNOWN", positions };
  }
  if (!["FLAT", "OPEN_POSITION"].includes(openPosition?.status)) {
    return { status: "UNKNOWN", positions: markets.map((market) => ({ market, status: "UNKNOWN" })) };
  }
  const positions = markets.map((market) => ({ market, status: openPosition.status }));
  if (positions.length === 0 && openPosition.status === "OPEN_POSITION") positions.push({ market: "UNSPECIFIED", status: "OPEN_POSITION" });
  return { status: openPosition.status, positions };
}

function groupEntryLotRows(trades, markets) {
  if (!Array.isArray(trades)) return { groups: new Map(), error: "TRADE_ROWS_MISSING" };
  const groups = new Map();
  let error = null;
  for (const trade of trades) {
    const market = typeof trade?.market === "string" && trade.market.length > 0
      ? trade.market
      : markets.length === 1 ? markets[0] : null;
    if (!market) { error ??= "MARKET_ID_MISSING"; continue; }
    if (markets.length > 0 && !markets.includes(market)) { error ??= "MARKET_ID_UNDECLARED"; continue; }
    if (typeof trade?.entryLotId !== "string" || trade.entryLotId.length === 0) { error ??= "ENTRY_LOT_ID_MISSING"; continue; }
    const key = `${market}\u0000${trade.entryLotId}`;
    const group = groups.get(key) ?? { entryLotId: trade.entryLotId, market, rows: [] };
    group.rows.push(trade);
    groups.set(key, group);
  }
  return { groups, error };
}

function summarizeCandidateNetRFold(result, foldIndex, { providerStatus = SERIALIZED_GAUNTLET_RISK_PROVIDER, markets = [], minimumLots = MIN_COMPLETED_ENTRY_LOTS_PER_FOLD } = {}) {
  const normalizedMarkets = normalizeFoldMarkets(result, markets);
  const positionSummary = foldOpenPositionSummary(result, normalizedMarkets);
  const grouped = groupEntryLotRows(result?.trades, normalizedMarkets);
  const marketGroups = new Map(normalizedMarkets.map((market) => [market, 0]));
  for (const group of grouped.groups.values()) marketGroups.set(group.market, (marketGroups.get(group.market) ?? 0) + 1);
  const completedEntryLotCount = positionSummary.status === "FLAT" && grouped.error == null
    ? grouped.groups.size
    : positionSummary.status === "OPEN_POSITION" || positionSummary.status === "UNKNOWN" || grouped.error != null
      ? null
      : grouped.groups.size;
  const byMarket = positionSummary.positions.map(({ market, status }) => ({
    market,
    openPositionStatus: status,
    completedEntryLotCount: status === "FLAT" && grouped.error == null ? (marketGroups.get(market) ?? 0) : null,
    netRMultiple: null
  }));
  let unavailableReason = null;
  const lotNetR = [];

  if (positionSummary.status === "UNKNOWN") unavailableReason = "OPEN_POSITION_STATUS_UNKNOWN";
  else if (positionSummary.status === "OPEN_POSITION") unavailableReason = "OPEN_POSITION_AT_FOLD_END";
  else if (grouped.error) unavailableReason = grouped.error;
  else if (providerStatus === "NONE") unavailableReason = "RISK_LAYER_NOT_CONFIGURED";
  else if (providerStatus !== "AVAILABLE") unavailableReason = "RISK_PROVIDER_STATUS_INVALID";
  else if (grouped.groups.size === 0) unavailableReason = "NO_COMPLETED_ENTRY_LOTS";
  else {
    const netRByMarket = new Map();
    for (const group of grouped.groups.values()) {
      let initialRiskAmount = null;
      let allocatedRiskAmount = 0;
      let netPnL = 0;
      for (const trade of group.rows) {
        if (!Number.isFinite(trade.netPnL)) { unavailableReason = "TRADE_PNL_INVALID"; break; }
        const risk = trade.risk;
        if (risk?.status === "UNAVAILABLE") { unavailableReason = "RISK_METADATA_UNAVAILABLE"; break; }
        if (risk?.status !== "AVAILABLE" || !Number.isFinite(risk.initialRiskAmount) || risk.initialRiskAmount <= 0 ||
            !Number.isFinite(risk.allocatedRiskAmount) || risk.allocatedRiskAmount <= 0 || !Number.isFinite(risk.netRMultiple)) {
          unavailableReason = "RISK_METADATA_INVALID";
          break;
        }
        if (initialRiskAmount == null) initialRiskAmount = risk.initialRiskAmount;
        else if (!closeEnough(risk.initialRiskAmount, initialRiskAmount)) { unavailableReason = "ENTRY_LOT_INITIAL_RISK_INCONSISTENT"; break; }
        if (!closeEnough(risk.netRMultiple, trade.netPnL / risk.allocatedRiskAmount)) { unavailableReason = "TRADE_NET_R_INCONSISTENT"; break; }
        allocatedRiskAmount += risk.allocatedRiskAmount;
        netPnL += trade.netPnL;
      }
      if (unavailableReason) break;
      if (!Number.isFinite(initialRiskAmount) || initialRiskAmount <= 0 || !closeEnough(allocatedRiskAmount, initialRiskAmount)) {
        unavailableReason = "ENTRY_LOT_RISK_ALLOCATION_INCOMPLETE";
        break;
      }
      const netRMultiple = netPnL / initialRiskAmount;
      if (!Number.isFinite(netRMultiple)) { unavailableReason = "ENTRY_LOT_NET_R_INVALID"; break; }
      lotNetR.push({ market: group.market, netRMultiple });
      const marketValues = netRByMarket.get(group.market) ?? [];
      marketValues.push(netRMultiple);
      netRByMarket.set(group.market, marketValues);
    }
    if (!unavailableReason) {
      for (const entry of byMarket) {
        const values = netRByMarket.get(entry.market) ?? [];
        entry.netRMultiple = values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
      }
    }
  }

  if (unavailableReason) {
    return {
      foldIndex,
      providerStatus,
      status: "UNAVAILABLE",
      netRMultiple: null,
      unavailableReason,
      completedEntryLotCount,
      minimumCompletedEntryLots: minimumLots,
      sampleFloorSatisfied: Number.isSafeInteger(completedEntryLotCount) && completedEntryLotCount >= minimumLots,
      openPositionStatus: positionSummary.status,
      byMarket
    };
  }

  const netRMultiple = lotNetR.reduce((sum, entry) => sum + entry.netRMultiple, 0) / lotNetR.length;
  const sampleFloorSatisfied = completedEntryLotCount >= minimumLots;
  return {
    foldIndex,
    providerStatus,
    status: sampleFloorSatisfied ? "AVAILABLE" : "INSUFFICIENT_SAMPLE",
    netRMultiple,
    unavailableReason: null,
    completedEntryLotCount,
    minimumCompletedEntryLots: minimumLots,
    sampleFloorSatisfied,
    openPositionStatus: positionSummary.status,
    byMarket
  };
}

function aggregateCandidateNetR(windowResults, options = {}) {
  const providerStatus = options.providerStatus ?? SERIALIZED_GAUNTLET_RISK_PROVIDER;
  const markets = Array.isArray(options.markets) ? options.markets : [];
  const minimumLots = options.minimumLots ?? MIN_COMPLETED_ENTRY_LOTS_PER_FOLD;
  const folds = Array.isArray(windowResults)
    ? windowResults.map((result, index) => summarizeCandidateNetRFold(result, index, { providerStatus, markets, minimumLots }))
    : [];
  const countKnown = folds.every((fold) => Number.isSafeInteger(fold.completedEntryLotCount));
  const completedEntryLotCount = countKnown ? folds.reduce((sum, fold) => sum + fold.completedEntryLotCount, 0) : null;
  const sampleFloorSatisfied = folds.length > 0 && folds.every((fold) => fold.sampleFloorSatisfied);
  const firstUnavailableFold = folds.find((fold) => fold.status === "UNAVAILABLE");
  const byMarketNames = [...new Set(folds.flatMap((fold) => fold.byMarket.map((entry) => entry.market)))].sort();
  const byMarket = byMarketNames.map((market) => {
    const entries = folds.map((fold) => fold.byMarket.find((entry) => entry.market === market));
    const known = entries.length > 0 && entries.every((entry) => Number.isSafeInteger(entry?.completedEntryLotCount));
    const count = known ? entries.reduce((sum, entry) => sum + entry.completedEntryLotCount, 0) : null;
    const canAggregate = !firstUnavailableFold && known && count > 0 && entries.every((entry) =>
      entry.completedEntryLotCount === 0 || Number.isFinite(entry.netRMultiple));
    const netRMultiple = canAggregate
      ? entries.reduce((sum, entry) => sum + (entry.completedEntryLotCount === 0 ? 0 : entry.netRMultiple * entry.completedEntryLotCount), 0) / count
      : null;
    return { market, completedEntryLotCount: count, netRMultiple };
  });
  if (folds.length === 0) {
    return { providerStatus, status: "UNAVAILABLE", netRMultiple: null, unavailableReason: "NO_OUTER_TEST_FOLDS", completedEntryLotCount: 0, minimumCompletedEntryLotsPerFold: minimumLots, sampleFloorSatisfied: false, byFold: folds, byMarket };
  }
  if (firstUnavailableFold) {
    const unavailableReason = firstUnavailableFold.unavailableReason === "RISK_LAYER_NOT_CONFIGURED"
      ? SERIALIZED_GAUNTLET_NET_R_UNAVAILABLE_REASON
      : firstUnavailableFold.unavailableReason;
    return { providerStatus, status: "UNAVAILABLE", netRMultiple: null, unavailableReason, completedEntryLotCount, minimumCompletedEntryLotsPerFold: minimumLots, sampleFloorSatisfied, byFold: folds, byMarket };
  }
  if (!countKnown || completedEntryLotCount === 0) {
    return { providerStatus, status: "UNAVAILABLE", netRMultiple: null, unavailableReason: "COMPLETED_ENTRY_LOT_COUNT_UNAVAILABLE", completedEntryLotCount, minimumCompletedEntryLotsPerFold: minimumLots, sampleFloorSatisfied: false, byFold: folds, byMarket };
  }
  const weightedNetR = folds.reduce((sum, fold) => sum + fold.netRMultiple * fold.completedEntryLotCount, 0) / completedEntryLotCount;
  if (!Number.isFinite(weightedNetR)) {
    return { providerStatus, status: "UNAVAILABLE", netRMultiple: null, unavailableReason: "CANDIDATE_NET_R_INVALID", completedEntryLotCount, minimumCompletedEntryLotsPerFold: minimumLots, sampleFloorSatisfied, byFold: folds, byMarket };
  }
  return {
    providerStatus,
    status: sampleFloorSatisfied ? "AVAILABLE" : "INSUFFICIENT_SAMPLE",
    netRMultiple: weightedNetR,
    unavailableReason: null,
    completedEntryLotCount,
    minimumCompletedEntryLotsPerFold: minimumLots,
    sampleFloorSatisfied,
    byFold: folds,
    byMarket
  };
}

function summarize(result, gauntlet = false, markets = [], foldIndex = 0) {
  const summary = {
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
  if (gauntlet) {
    const netR = aggregateCandidateNetR([result], { providerStatus: SERIALIZED_GAUNTLET_RISK_PROVIDER, markets });
    summary.netRMultiple = netR.netRMultiple;
    summary.netRMultipleUnavailableReason = netR.unavailableReason;
    summary.netR = { ...netR.byFold[0], foldIndex };
    summary.primaryMarketBuyAndHoldReturn = result.benchmark.primaryMarketBuyAndHoldReturn ?? result.benchmark.buyAndHoldReturn;
    summary.equalWeightBasketReturn = result.benchmark.equalWeightBasketReturn ?? result.benchmark.buyAndHoldReturn;
  }
  return summary;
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
    const netR = aggregateCandidateNetR(windowResults, {
      providerStatus: SERIALIZED_GAUNTLET_RISK_PROVIDER,
      markets: options.markets ?? []
    });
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
      netRProviderStatus: netR.providerStatus,
      netRStatus: netR.status,
      netRMultiple: netR.netRMultiple,
      netRMultipleUnavailableReason: netR.unavailableReason,
      completedEntryLotCount: netR.completedEntryLotCount,
      minimumCompletedEntryLotsPerFold: netR.minimumCompletedEntryLotsPerFold,
      netRSampleFloorSatisfied: netR.sampleFloorSatisfied,
      netRByFold: netR.byFold,
      netRByMarket: netR.byMarket,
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
  const marketCount = options.marketCount ?? 1;
  return {
    stage: "EXPLORATION",
    completionStatus: "P1_CORE_INCOMPLETE",
    decisionAuthority: "NONE",
    alpha: policy.alpha,
    multipleTesting: policy.multipleTesting,
    declaredLookCount: policy.declaredLookCount,
    actualLookCount: keys.length,
    candidateFoldEvaluationCount: keys.length * baselines.cash.length,
    marketCount,
    actualBacktestExecutionCount: Array.isArray(trialRecords) ? trialRecords.length * marketCount : null,
    computeBudget: options.resourceBudget?.enforced === true
      ? {
          status: "BOUNDED_WORKER_HEAP",
          estimatedWorkUnits: options.resourceEstimate?.estimatedWorkUnits ?? null,
          estimatedWorkUnitsLimit: GAUNTLET_RESOURCE_LIMITS.estimatedWorkUnits,
          evaluatedCandlesPerMarketLimit: GAUNTLET_RESOURCE_LIMITS.evaluatedCandlesPerMarket,
          requestBytesLimit: GAUNTLET_RESOURCE_LIMITS.requestBytes,
          resultBytesLimit: GAUNTLET_RESOURCE_LIMITS.resultBytes,
          wallTimeMs: GAUNTLET_RESOURCE_LIMITS.wallTimeMs,
          cpuTimeMs: GAUNTLET_RESOURCE_LIMITS.cpuTimeMs,
          maxOldGenerationSizeMb: GAUNTLET_RESOURCE_LIMITS.maxOldGenerationSizeMb,
          maxYoungGenerationSizeMb: GAUNTLET_RESOURCE_LIMITS.maxYoungGenerationSizeMb,
          processRssLimitEnforced: false
        }
      : {
          status: "IN_PROCESS_LIMITS_NOT_ENFORCED",
          estimatedWorkUnits: options.resourceEstimate?.estimatedWorkUnits ?? null
        },
    equalWeightBasket: {
      method: "EQUAL_INITIAL_CASH_BUY_AND_HOLD_NO_REBALANCE",
      marketCount,
      markets: options.markets ?? [],
      initialAllocationPerMarket: initialCash / marketCount,
      missingMarketDataPolicy: "FAIL_CLOSED"
    },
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
      ...(marketCount === 1 ? ["SINGLE_MARKET_ONLY: equalWeightBasket is identical to buyAndHold because this request declares only one market"] : []),
      "CLOSE_ONLY_BACKTEST: the same-bar stop/target adverse helper is tested as a contract but this reused runner has no OHLC stop/target execution path",
      ...(options.resourceBudget?.enforced === true ? [] : ["COMPUTE_BUDGET_NOT_ENFORCED: direct in-process runner calls have no CPU-time or memory isolation"]),
      "PROCESS_RSS_LIMIT_NOT_ENFORCED: the worker has a V8 heap cap and bounded inputs/results, but no portable OS resident-memory cap",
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

  const resourceEstimate = estimateGauntletWorkUnits(request);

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
  const gauntletMarketPanels = request.gauntlet ? resolveMarketPanels(request, candles) : null;
  const gauntletMarketNames = gauntletMarketPanels?.map(({ market }) => market) ?? [];
  const marketPointPanels = gauntletMarketPanels?.map(({ market, candles: panelCandles }) => ({
    market,
    points: modules.researchDataset.candlesToBacktestPoints(panelCandles)
  })) ?? null;
  const execConfig = {
    market: request.market,
    initialCash: request.execution.initialCash,
    feeRate: request.execution.feeRate,
    orderQuantity: request.execution.orderQuantity,
    riskPolicy: request.execution.riskPolicy,
    executionCosts: { spreadBps: request.execution.executionCosts?.spreadBps ?? 0, slippageBps: request.execution.executionCosts?.slippageBps ?? 0 }
  };

  const gauntletMarketHashes = request.gauntlet ? computeMarketDatasetHashes(modules, gauntletMarketPanels) : null;
  const gauntletDatasetContentSha256 = request.gauntlet
    ? gauntletMarketHashes.length === 1 ? gauntletMarketHashes[0].contentSha256 : canonicalHash(gauntletMarketHashes)
    : null;
  const gauntletRequestSha256 = request.gauntlet
    ? createGauntletRequestHash(request, candles.length, gauntletMarketHashes, reservedOosCount)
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
    const trainingMarketPointPanels = marketPointPanels?.map(({ market, points: panelPoints }) => ({ market, points: panelPoints.slice(boundary.trainingStartIndex, boundary.trainingEndIndex + 1) })) ?? null;
    const validationMarketPointPanels = boundary.validationStartIndex == null ? null : marketPointPanels?.map(({ market, points: panelPoints }) => ({ market, points: panelPoints.slice(boundary.validationStartIndex, boundary.validationEndIndex + 1) })) ?? null;
    const testMarketPointPanels = marketPointPanels?.map(({ market, points: panelPoints }) => ({ market, points: panelPoints.slice(boundary.testStartIndex, boundary.testEndIndex + 1) })) ?? null;

    const evaluatedTraining = evaluateCandidates(
      modules,
      grid,
      trainPoints,
      execConfig,
      request.minimumTrades,
      request.gauntlet ? (stage) => attemptContextFor(stage, boundary.index) : null,
      trainingMarketPointPanels
    );
    const selection = selectCandidate(
      evaluatedTraining,
      validationPoints,
      modules,
      execConfig,
      request.gauntlet ? (stage) => attemptContextFor(stage, boundary.index) : null,
      validationMarketPointPanels
    );

    // Every declared candidate is measured on the same outer test folds. These
    // returns are collected only for the corrected Stage 1 report and never feed
    // back into training, validation, or the selected parameter.
    const testCandidateRuns = request.gauntlet
      ? grid.map((param) => ({
        param,
        result: runCandidateAttempt(modules, testPoints, param, execConfig, attemptContextFor("TEST", boundary.index, param), testMarketPointPanels)
      }))
      : null;
    const candidateTestEvaluations = testCandidateRuns?.map(({ param, result }) => ({ shortWindow: param.shortWindow, longWindow: param.longWindow, summary: summarize(result, true, gauntletMarketNames, boundary.index) })) ?? null;
    if (testCandidateRuns) {
      for (const { param, result } of testCandidateRuns) gauntletOutcomes.get(`${param.shortWindow}/${param.longWindow}`).push(result);
      gauntletRegimes.push(classifyRegime(testPoints, request.gauntlet.regimeLookbackCandles, request.gauntlet.regimeThreshold));
      const benchmark = testCandidateRuns[0]?.result.benchmark.buyAndHoldReturn ?? 0;
      const equalWeightBenchmark = testCandidateRuns[0]?.result.benchmark.equalWeightBasketReturn ?? benchmark;
      gauntletBaselines.cash.push(0);
      gauntletBaselines.buyAndHold.push(benchmark);
      gauntletBaselines.equalWeightBasket.push(equalWeightBenchmark);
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
      training: { summary: summarize(selection.trainResult, Boolean(request.gauntlet), gauntletMarketNames, boundary.index) },
      validation: selection.validationResult ? { summary: summarize(selection.validationResult, Boolean(request.gauntlet), gauntletMarketNames, boundary.index) } : null,
      test: { summary: summarize(testResult, Boolean(request.gauntlet), gauntletMarketNames, boundary.index), equityCurve: testResult.equityCurve },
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
    ? buildGauntletAssessment(grid, gauntletOutcomes, gauntletBaselines, gauntletRegimes, request.gauntlet, request.execution.initialCash, { trialRecords: trialState.records, marketCount: gauntletMarketPanels.length, markets: gauntletMarketPanels.map(({ market }) => market), resourceBudget: options.resourceBudget, resourceEstimate })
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
  const datasetResult = {
    market: request.market,
    candleCount: candles.length,
    datasetContentSha256: gauntletDatasetContentSha256 ?? modules.researchDataset.calculateCandleSha256(candles),
    ...(request.gauntlet ? { markets: gauntletMarketHashes } : {})
  };
  const result = {
    schemaVersion: 1,
    requestId: request.id,
    status: request.gauntlet && overallStatus === "PASS" ? "P1_CORE_INCOMPLETE" : overallStatus,
    dataset: datasetResult,
    windowPlan: { trainingCandles: request.windows.trainingCandles, validationCandles: request.windows.validationCandles, testCandles: request.windows.testCandles, stepCandles: request.windows.stepCandles, totalWindows: plan.length, incompleteFinalWindowPolicy: "EXCLUDED", ...(request.gauntlet ? { purgeCandles: request.gauntlet.purgeCandles, embargoCandles: request.gauntlet.embargoCandles, untouchedOosCandles: reservedOosCount, reservedOosStartIndex: request.candles.length - reservedOosCount } : {}) },
    parameterGrid: grid,
    selectionMetric: request.selectionMetric,
    minimumTrades: request.minimumTrades,
    windows: windowResults,
    aggregate,
    benchmarks: {
      cash: { compoundedReturn: 0 },
      buyAndHold: { compoundedReturn: buyAndHoldCompounded },
      ...(request.gauntlet
        ? { equalWeightBasket: { compoundedReturn: compoundedSequence(passedWindows.map((window) => window.test.summary.equalWeightBasketReturn)) } }
        : { fixedParameter5x20: { compoundedReturn: fixedCompounded, vsSelected: aggregate.compoundedOosReturn - fixedCompounded } })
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

function buildCandidateTrialFailureResult(request, modules, error, options = {}) {
  const reservedOosCount = request.gauntlet.untouchedOosCandles;
  const candles = request.candles.slice(0, request.candles.length - reservedOosCount);
  const marketPanels = resolveMarketPanels(request, candles);
  const marketHashes = computeMarketDatasetHashes(modules, marketPanels);
  const datasetContentSha256 = marketHashes.length === 1 ? marketHashes[0].contentSha256 : canonicalHash(marketHashes);
  const requestSha256 = createGauntletRequestHash(request, candles.length, marketHashes, reservedOosCount);
  const marketCount = marketPanels.length;
  const trialRecords = error.trialRecords;
  const failedTrial = error.context;
  const assessment = {
    stage: "EXPLORATION",
    completionStatus: "P1_CORE_INCOMPLETE",
    decisionAuthority: "NONE",
    declaredLookCount: request.gauntlet.declaredLookCount,
    actualLookCount: 0,
    actualTrialCount: trialRecords.length,
    computeBudget: options.resourceBudget?.enforced === true
      ? {
          status: "BOUNDED_WORKER_HEAP",
          estimatedWorkUnits: estimateGauntletWorkUnits(request)?.estimatedWorkUnits ?? null,
          estimatedWorkUnitsLimit: GAUNTLET_RESOURCE_LIMITS.estimatedWorkUnits,
          evaluatedCandlesPerMarketLimit: GAUNTLET_RESOURCE_LIMITS.evaluatedCandlesPerMarket,
          requestBytesLimit: GAUNTLET_RESOURCE_LIMITS.requestBytes,
          resultBytesLimit: GAUNTLET_RESOURCE_LIMITS.resultBytes,
          wallTimeMs: GAUNTLET_RESOURCE_LIMITS.wallTimeMs,
          cpuTimeMs: GAUNTLET_RESOURCE_LIMITS.cpuTimeMs,
          maxOldGenerationSizeMb: GAUNTLET_RESOURCE_LIMITS.maxOldGenerationSizeMb,
          maxYoungGenerationSizeMb: GAUNTLET_RESOURCE_LIMITS.maxYoungGenerationSizeMb,
          processRssLimitEnforced: false
        }
      : {
          status: "IN_PROCESS_LIMITS_NOT_ENFORCED",
          estimatedWorkUnits: estimateGauntletWorkUnits(request)?.estimatedWorkUnits ?? null
        },
    marketCount,
    plannedBacktestExecutionCount: trialRecords.length * marketCount,
    equalWeightBasket: {
      method: "EQUAL_INITIAL_CASH_BUY_AND_HOLD_NO_REBALANCE",
      marketCount,
      markets: marketPanels.map(({ market }) => market),
      initialAllocationPerMarket: request.execution.initialCash / marketCount,
      missingMarketDataPolicy: "FAIL_CLOSED"
    },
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
      ...(marketCount === 1 ? ["SINGLE_MARKET_ONLY: equalWeightBasket is identical to buyAndHold because this request declares only one market"] : []),
      "CLOSE_ONLY_BACKTEST: the same-bar stop/target adverse helper is tested as a contract but this reused runner has no OHLC stop/target execution path",
      ...(options.resourceBudget?.enforced === true ? [] : ["COMPUTE_BUDGET_NOT_ENFORCED: direct in-process runner calls have no CPU-time or memory isolation"]),
      "PROCESS_RSS_LIMIT_NOT_ENFORCED: the worker has a V8 heap cap and bounded inputs/results, but no portable OS resident-memory cap",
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
    dataset: { market: request.market, candleCount: candles.length, datasetContentSha256, markets: marketHashes },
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
  // A caller in the main thread cannot make an in-process run claim isolation by
  // passing a request-controlled metadata flag.
  const resourceBudget = !isMainThread && options.resourceBudget?.enforced === true
    ? options.resourceBudget
    : undefined;
  try {
    return runWalkForwardRequestImpl(request, { ...options, repositoryRoot, modules, resourceBudget });
  } catch (error) {
    if (request?.gauntlet && error instanceof CandidateTrialExecutionError) {
      return buildCandidateTrialFailureResult(request, modules, error, options);
    }
    throw error;
  }
}

module.exports = { runWalkForwardRequest, validateRequest, buildWindowPlan, sortedGrid, computeScore, compareTieBreak, compoundedSequence, computeMaxDrawdownFromCurve, buildGauntletAssessment, aggregateCandidateNetR, estimateGauntletWorkUnits };
