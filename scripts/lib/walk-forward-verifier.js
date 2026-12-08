"use strict";
const { createHash } = require("node:crypto");
/**
 * Independent verification of a Walk-Forward result (WO-0027). Deliberately does NOT
 * call scripts/lib/walk-forward-runner.js's window-plan, aggregate, or hash-input
 * builders -- every check here is re-derived from the raw request and the result's
 * own recorded numbers, using separate arithmetic, so a bug in the runner cannot also
 * be baked into its own verifier.
 */
const { canonicalHash } = require("./canonical-hash.js");
const { GAUNTLET_RESOURCE_LIMITS } = require("./walk-forward-resource-budget.js");
const GAUNTLET_MIN_COMPLETED_ENTRY_LOTS_PER_FOLD = 30;
const GAUNTLET_NO_RISK_PROVIDER_REASON = "the serialized Gauntlet request has no approved risk-layer initial-risk provider; per-trade net R remains unavailable";

function independentlyEstimateComputeWork(request) {
  if (request == null || typeof request !== "object" || request.gauntlet == null || typeof request.gauntlet !== "object" ||
      !Array.isArray(request.candles) || request.windows == null || typeof request.windows !== "object" ||
      !Array.isArray(request.parameterGrid) ||
      (request.marketPanels !== undefined && !Array.isArray(request.marketPanels))) return null;
  const policy = request.gauntlet;
  const windows = request.windows;
  const integerInputs = [
    policy.untouchedOosCandles, policy.purgeCandles, policy.embargoCandles,
    policy.bootstrap?.replicates,
    windows.trainingCandles, windows.validationCandles, windows.testCandles, windows.stepCandles
  ];
  if (!integerInputs.every(Number.isSafeInteger) || policy.untouchedOosCandles < 1 || policy.purgeCandles < 0 ||
      policy.embargoCandles < 0 || policy.bootstrap.replicates < 1 || windows.trainingCandles < 1 ||
      windows.validationCandles < 0 || windows.testCandles < 1 || windows.stepCandles < 1) return null;
  const evaluatedCount = request.candles.length - policy.untouchedOosCandles;
  const minimumSpan = windows.trainingCandles + windows.validationCandles + policy.purgeCandles + policy.embargoCandles + windows.testCandles;
  const foldCount = evaluatedCount < minimumSpan ? 0 : Math.floor((evaluatedCount - minimumSpan) / windows.stepCandles) + 1;
  const parameterWeights = request.parameterGrid.map((candidate) => {
    if (candidate == null || typeof candidate !== "object" || !Number.isSafeInteger(candidate.shortWindow) || !Number.isSafeInteger(candidate.longWindow)) return null;
    const weight = candidate.shortWindow + candidate.longWindow;
    return Number.isSafeInteger(weight) && weight > 0 ? weight : null;
  });
  if (parameterWeights.some((weight) => weight == null)) return null;
  const byWeight = [...parameterWeights].sort((a, b) => b - a);
  const sumWeights = (values) => values.reduce((sum, value) => sum + BigInt(value), 0n);
  const trainingVisits = BigInt(windows.trainingCandles) * sumWeights(parameterWeights);
  const validationVisits = BigInt(windows.validationCandles) * sumWeights(byWeight.slice(0, 3));
  // The runner evaluates every candidate on the same outer test folds.
  const testVisits = BigInt(windows.testCandles) * sumWeights(parameterWeights);
  const marketCount = 1 + (request.marketPanels?.length ?? 0);
  const backtestWork = BigInt(foldCount) * BigInt(marketCount) * (trainingVisits + validationVisits + testVisits);
  const bootstrapWork = BigInt(foldCount) * BigInt(request.parameterGrid.length) * BigInt(policy.bootstrap.replicates) * 7n;
  const total = backtestWork + bootstrapWork;
  return total > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(total);
}

function verifyComputeBudget(request, assessment, errors) {
  const budget = assessment?.computeBudget;
  const independentlyEstimatedWork = independentlyEstimateComputeWork(request);
  if (!budget || independentlyEstimatedWork == null || budget.estimatedWorkUnits !== independentlyEstimatedWork) {
    errors.push("Gauntlet compute work estimate mismatch");
    return;
  }
  if (budget.status === "BOUNDED_WORKER_HEAP") {
    const fixed = [
      ["estimatedWorkUnitsLimit", GAUNTLET_RESOURCE_LIMITS.estimatedWorkUnits],
      ["evaluatedCandlesPerMarketLimit", GAUNTLET_RESOURCE_LIMITS.evaluatedCandlesPerMarket],
      ["requestBytesLimit", GAUNTLET_RESOURCE_LIMITS.requestBytes],
      ["resultBytesLimit", GAUNTLET_RESOURCE_LIMITS.resultBytes],
      ["wallTimeMs", GAUNTLET_RESOURCE_LIMITS.wallTimeMs],
      ["cpuTimeMs", GAUNTLET_RESOURCE_LIMITS.cpuTimeMs],
      ["maxOldGenerationSizeMb", GAUNTLET_RESOURCE_LIMITS.maxOldGenerationSizeMb],
      ["maxYoungGenerationSizeMb", GAUNTLET_RESOURCE_LIMITS.maxYoungGenerationSizeMb]
    ];
    for (const [key, value] of fixed) if (budget[key] !== value) errors.push(`Gauntlet compute budget ${key} mismatch`);
    if (budget.processRssLimitEnforced !== false) errors.push("Gauntlet process RSS limit claim is invalid");
    if (assessment.blockers?.some((blocker) => blocker.startsWith("COMPUTE_BUDGET_NOT_ENFORCED:"))) errors.push("bounded Gauntlet result still claims compute limits are unenforced");
    if (!assessment.blockers?.some((blocker) => blocker.startsWith("PROCESS_RSS_LIMIT_NOT_ENFORCED:"))) errors.push("bounded Gauntlet result omitted the process RSS limitation");
  } else if (budget.status === "IN_PROCESS_LIMITS_NOT_ENFORCED") {
    if (!assessment.blockers?.some((blocker) => blocker.startsWith("COMPUTE_BUDGET_NOT_ENFORCED:"))) errors.push("unisolated Gauntlet result omitted the compute-budget blocker");
  } else {
    errors.push("Gauntlet compute budget status is invalid");
  }
}

function canonicalCandleDatasetHash(candles) {
  const canonical = candles.map((candle) => {
    const output = { market: candle.market, interval: candle.interval, openTime: candle.openTime, closeTime: candle.closeTime, open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume };
    if (candle.quoteVolume != null) output.quoteVolume = candle.quoteVolume;
    if (candle.tradeCount != null) output.tradeCount = candle.tradeCount;
    return output;
  });
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}

function sourceMarketPanels(request) {
  return [{ market: request.market, candles: request.candles }, ...(request.marketPanels ?? [])];
}

function independentlyBuildGauntletInput(request, reservedOosCount) {
  const evaluatedCount = request.candles.length - reservedOosCount;
  const panels = sourceMarketPanels(request);
  const marketHashes = panels.map(({ market, candles }) => ({
    market,
    candleCount: evaluatedCount,
    contentSha256: canonicalCandleDatasetHash(candles.slice(0, evaluatedCount))
  }));
  const datasetContentSha256 = marketHashes.length === 1 ? marketHashes[0].contentSha256 : canonicalHash(marketHashes);
  const hashInput = {
    ...request,
    candles: { evaluatedCount, evaluatedSha256: marketHashes[0].contentSha256, reservedOosCount }
  };
  if (request.marketPanels !== undefined) {
    hashInput.marketPanels = marketHashes.slice(1).map(({ market, candleCount, contentSha256 }) => ({ market, evaluatedCount: candleCount, evaluatedSha256: contentSha256 }));
  }
  return { panels, marketHashes, datasetContentSha256, requestSha256: canonicalHash(hashInput) };
}

function requestHashFromResult(request, result) {
  if (request.marketPanels?.length) return independentlyBuildGauntletInput(request, request.gauntlet.untouchedOosCandles).requestSha256;
  return canonicalHash({
    ...request,
    candles: { evaluatedCount: result.dataset?.candleCount, evaluatedSha256: result.dataset?.datasetContentSha256, reservedOosCount: request.gauntlet.untouchedOosCandles }
  });
}

function independentlyBuyAndHoldReturn(candles, startIndex, endIndex, execution) {
  const firstPrice = candles[startIndex]?.close;
  const finalPrice = candles[endIndex]?.close;
  if (!Number.isFinite(firstPrice) || !Number.isFinite(finalPrice) || firstPrice <= 0 || finalPrice <= 0) return null;
  const halfSpreadRate = (execution.executionCosts?.spreadBps ?? 0) / 20_000;
  const slippageRate = (execution.executionCosts?.slippageBps ?? 0) / 10_000;
  const entryPrice = firstPrice * (1 + halfSpreadRate + slippageRate);
  const allocation = execution.initialCash;
  const quantity = allocation / (entryPrice * (1 + execution.feeRate));
  return quantity * finalPrice / allocation - 1;
}

function numericSeriesMatch(left, right, tolerance = 1e-12) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Number.isFinite(value) && Number.isFinite(right[index]) && Math.abs(value - right[index]) <= tolerance);
}

function baselineExcessMatch(left, right) {
  if (left == null || right == null) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return canonicalHash(leftKeys) === canonicalHash(rightKeys) && leftKeys.every((key) => numericSeriesMatch(left[key], right[key]));
}

function rebuildBoundaries(candles, windows) {
  const { trainingCandles, validationCandles, testCandles, stepCandles } = windows;
  const boundaries = [];
  let base = 0;
  while (true) {
    const trainingStartIndex = base;
    const trainingEndIndex = trainingStartIndex + trainingCandles - 1;
    const hasValidation = validationCandles > 0;
    const validationStartIndex = hasValidation ? trainingEndIndex + 1 : null;
    const validationEndIndex = hasValidation ? validationStartIndex + validationCandles - 1 : null;
    const testStartIndex = hasValidation ? validationEndIndex + 1 : trainingEndIndex + 1;
    const testEndIndex = testStartIndex + testCandles - 1;
    if (testEndIndex >= candles.length) break;
    boundaries.push({ trainingStartIndex, trainingEndIndex, validationStartIndex, validationEndIndex, testStartIndex, testEndIndex });
    base += stepCandles;
  }
  return boundaries;
}

function rebuildProtectedBoundaries(candleCount, windows, policy) {
  const availableCount = candleCount - policy.untouchedOosCandles;
  const boundaries = [];
  let base = 0;
  while (true) {
    const trainingStartIndex = base;
    const trainingEndIndex = trainingStartIndex + windows.trainingCandles - 1;
    const validationStartIndex = windows.validationCandles > 0
      ? trainingEndIndex + 1 + policy.purgeCandles
      : null;
    const validationEndIndex = validationStartIndex == null
      ? null
      : validationStartIndex + windows.validationCandles - 1;
    const testStartIndex = validationEndIndex == null
      ? trainingEndIndex + 1 + policy.purgeCandles + policy.embargoCandles
      : validationEndIndex + 1 + policy.embargoCandles;
    const testEndIndex = testStartIndex + windows.testCandles - 1;
    if (testEndIndex >= availableCount) break;
    boundaries.push({
      trainingStartIndex,
      trainingEndIndex,
      purgeStartIndex: trainingEndIndex + 1,
      purgeEndIndex: trainingEndIndex + policy.purgeCandles,
      validationStartIndex,
      validationEndIndex,
      embargoStartIndex: validationEndIndex == null ? null : validationEndIndex + 1,
      embargoEndIndex: validationEndIndex == null ? null : validationEndIndex + policy.embargoCandles,
      testStartIndex,
      testEndIndex,
      reservedOosStartIndex: availableCount,
      reservedOosEndIndex: candleCount - 1
    });
    base += windows.stepCandles;
  }
  return boundaries;
}

// Independent implementations of the Stage 1 correction checks. They intentionally
// do not import walk-forward-gauntlet.js, so the verifier can catch calculation drift.
function independentlyCorrectHolm(values, familySize, alpha) {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value || a.index - b.index);
  let maximum = 0;
  const adjusted = new Array(values.length);
  for (let rank = 0; rank < order.length; rank += 1) {
    maximum = Math.max(maximum, Math.min(1, (familySize - rank) * order[rank].value));
    adjusted[order[rank].index] = maximum;
  }
  return adjusted.map((adjustedPValue, index) => ({ pValue: values[index], adjustedPValue, significant: adjustedPValue <= alpha }));
}

function independentlyCompound(values) {
  let product = 1;
  for (const value of values) product *= 1 + value;
  return product - 1;
}

function independentlyPairedMetrics(values, baseline) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.length > 1 ? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1) : 0;
  const downside = values.filter((value) => value < 0);
  const downsideDeviation = downside.length ? Math.sqrt(downside.reduce((sum, value) => sum + value ** 2, 0) / downside.length) : 0;
  const gains = values.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const losses = values.filter((value) => value < 0).reduce((sum, value) => sum - value, 0);
  let equity = 1;
  let peak = equity;
  let maxDrawdown = 0;
  for (const value of values) {
    equity *= 1 + value;
    peak = Math.max(peak, equity);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - equity) / peak);
  }
  const compoundedNetReturn = independentlyCompound(values);
  const compoundedBaselineReturn = independentlyCompound(baseline);
  return {
    compoundedNetReturn,
    compoundedBaselineReturn,
    netExcessReturn: compoundedNetReturn - compoundedBaselineReturn,
    maxDrawdown,
    sharpePerFold: variance > 0 ? mean / Math.sqrt(variance) : null,
    sortinoPerFold: downsideDeviation > 0 ? mean / downsideDeviation : null,
    profitFactorByFold: losses > 0 ? gains / losses : gains > 0 ? null : 0,
    expectancyPerFold: mean,
    profitableFoldRatio: values.filter((value) => value > 0).length / values.length,
    observationCount: values.length
  };
}

function independentlyCalculateRealityCheck(matrix, options) {
  const keys = Object.keys(matrix).sort();
  const count = matrix[keys[0]]?.length ?? 0;
  const means = Object.fromEntries(keys.map((key) => [key, matrix[key].reduce((sum, value) => sum + value, 0) / count]));
  const centered = Object.fromEntries(keys.map((key) => [key, matrix[key].map((value) => value - means[key])]));
  let state = options.seed >>> 0;
  if (state === 0) state = 0x9e3779b9;
  const nextRandom = () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
  const observed = Math.max(...keys.map((key) => means[key]));
  let exceedances = 0;
  for (let sample = 0; sample < options.replicates; sample += 1) {
    const multipliers = new Array(count);
    for (let start = 0; start < count; start += options.blockLength) {
      const multiplier = nextRandom() < 0.5 ? -1 : 1;
      for (let index = start; index < Math.min(count, start + options.blockLength); index += 1) multipliers[index] = multiplier;
    }
    let maximum = Number.NEGATIVE_INFINITY;
    for (const key of keys) {
      let total = 0;
      for (let index = 0; index < count; index += 1) total += centered[key][index] * multipliers[index];
      maximum = Math.max(maximum, total / count);
    }
    if (maximum >= observed - Number.EPSILON) exceedances += 1;
  }
  return { pValue: (exceedances + 1) / (options.replicates + 1), observedMaximumMean: observed, lookCount: keys.length, sampleCount: count, method: "CENTERED_BLOCK_SIGN_MAX", seed: options.seed, blockLength: options.blockLength, replicates: options.replicates };
}

function candidateNetRFromFoldEvidence(folds, providerStatus = "NONE") {
  const countKnown = folds.every((fold) => Number.isSafeInteger(fold.completedEntryLotCount));
  const completedEntryLotCount = countKnown ? folds.reduce((sum, fold) => sum + fold.completedEntryLotCount, 0) : null;
  const sampleFloorSatisfied = folds.length > 0 && folds.every((fold) => fold.sampleFloorSatisfied);
  const unavailable = folds.find((fold) => fold.status === "UNAVAILABLE");
  const byMarketNames = [...new Set(folds.flatMap((fold) => fold.byMarket.map((entry) => entry.market)))].sort();
  const byMarket = byMarketNames.map((market) => {
    const entries = folds.map((fold) => fold.byMarket.find((entry) => entry.market === market));
    const countKnownForMarket = entries.length > 0 && entries.every((entry) => Number.isSafeInteger(entry?.completedEntryLotCount));
    const marketCount = countKnownForMarket ? entries.reduce((sum, entry) => sum + entry.completedEntryLotCount, 0) : null;
    const canAggregateMarket = providerStatus === "AVAILABLE" && !unavailable && countKnownForMarket && marketCount > 0 &&
      entries.every((entry) => entry.completedEntryLotCount === 0 || Number.isFinite(entry.netRMultiple));
    return {
      market,
      completedEntryLotCount: marketCount,
      netRMultiple: canAggregateMarket
        ? entries.reduce((sum, entry) => sum + (entry.completedEntryLotCount === 0 ? 0 : entry.netRMultiple * entry.completedEntryLotCount), 0) / marketCount
        : null
    };
  });
  const canAggregate = providerStatus === "AVAILABLE" && folds.length > 0 && !unavailable && countKnown && completedEntryLotCount > 0 &&
    folds.every((fold) => Number.isFinite(fold.netRMultiple));
  const netRMultiple = canAggregate
    ? folds.reduce((sum, fold) => sum + fold.netRMultiple * fold.completedEntryLotCount, 0) / completedEntryLotCount
    : null;
  const unavailableReason = canAggregate
    ? null
    : unavailable?.unavailableReason === "RISK_LAYER_NOT_CONFIGURED"
      ? GAUNTLET_NO_RISK_PROVIDER_REASON
      : unavailable?.unavailableReason ?? (folds.length === 0 ? "NO_OUTER_TEST_FOLDS" : providerStatus === "NONE" ? GAUNTLET_NO_RISK_PROVIDER_REASON : "NET_R_FOLD_UNAVAILABLE");
  return {
    providerStatus,
    status: canAggregate ? (sampleFloorSatisfied ? "AVAILABLE" : "INSUFFICIENT_SAMPLE") : "UNAVAILABLE",
    netRMultiple,
    unavailableReason,
    completedEntryLotCount,
    minimumCompletedEntryLotsPerFold: GAUNTLET_MIN_COMPLETED_ENTRY_LOTS_PER_FOLD,
    sampleFloorSatisfied,
    byFold: folds,
    byMarket
  };
}

function verifyGauntletAssessment(request, result, errors) {
  const policy = request.gauntlet;
  const assessment = result.gauntlet;
  if (!assessment) return;
  if (assessment.completionStatus !== "P1_CORE_INCOMPLETE" || !Array.isArray(assessment.blockers) || assessment.blockers.length === 0) errors.push("Gauntlet evaluator gaps must remain explicitly fail-closed");
  verifyComputeBudget(request, assessment, errors);
  const expectedKeys = request.parameterGrid.map((candidate) => `${candidate.shortWindow}/${candidate.longWindow}`).sort((a, b) => {
    const [as, al] = a.split("/").map(Number); const [bs, bl] = b.split("/").map(Number);
    return as - bs || al - bl;
  });
  const matrix = Object.fromEntries(expectedKeys.map((key) => [key, []]));
  const expectedBuyHold = [];
  const expectedEqualWeightBasket = [];
  const netRFoldsByKey = Object.fromEntries(expectedKeys.map((key) => [key, []]));
  const foldWindows = [...result.windows].sort((a, b) => a.index - b.index);
  const marketPanels = sourceMarketPanels(request);
  const independentlyHashedInput = independentlyBuildGauntletInput(request, policy.untouchedOosCandles);
  const hasMultipleMarkets = marketPanels.length > 1;
  if (hasMultipleMarkets) {
    if (result.dataset?.datasetContentSha256 !== independentlyHashedInput.datasetContentSha256) errors.push("Gauntlet multi-market dataset hash mismatch");
    if (canonicalHash(result.dataset?.markets) !== canonicalHash(independentlyHashedInput.marketHashes)) errors.push("Gauntlet per-market dataset hash set mismatch");
    if (result.hashes?.requestSha256 !== independentlyHashedInput.requestSha256) errors.push("Gauntlet request hash does not bind the evaluated market panels");
  }
  if (assessment.marketCount !== marketPanels.length || assessment.equalWeightBasket?.marketCount !== marketPanels.length) errors.push("Gauntlet equal-weight market count mismatch");
  if (canonicalHash(assessment.equalWeightBasket?.markets) !== canonicalHash(marketPanels.map(({ market }) => market))) errors.push("Gauntlet equal-weight declared market set mismatch");
  if (assessment.equalWeightBasket?.method !== "EQUAL_INITIAL_CASH_BUY_AND_HOLD_NO_REBALANCE" || assessment.equalWeightBasket?.missingMarketDataPolicy !== "FAIL_CLOSED") errors.push("Gauntlet equal-weight methodology or missing-data policy mismatch");
  if (Math.abs(assessment.equalWeightBasket?.initialAllocationPerMarket - request.execution.initialCash / marketPanels.length) > 1e-9) errors.push("Gauntlet equal-weight initial allocation mismatch");
  if (assessment.actualBacktestExecutionCount !== assessment.actualTrialCount * marketPanels.length) errors.push("Gauntlet market-level backtest execution count mismatch");
  for (const window of foldWindows) {
    if (!Array.isArray(window.candidateTestEvaluations) || window.candidateTestEvaluations.length !== expectedKeys.length) {
      errors.push(`window ${window.index}: missing paired candidate test evaluations`);
      continue;
    }
    const byKey = new Map(window.candidateTestEvaluations.map((entry) => [`${entry.shortWindow}/${entry.longWindow}`, entry]));
    for (const key of expectedKeys) {
      const entry = byKey.get(key);
      if (!entry || !Number.isFinite(entry.summary?.totalReturn)) errors.push(`window ${window.index}: candidate test return missing for ${key}`);
      else matrix[key].push(entry.summary.totalReturn);
    }
    const primaryMarketReturn = hasMultipleMarkets
      ? independentlyBuyAndHoldReturn(request.candles, window.boundaries.testStartIndex, window.boundaries.testEndIndex, request.execution)
      : window.candidateTestEvaluations[0]?.summary?.benchmarkReturn;
    const marketReturns = hasMultipleMarkets
      ? marketPanels.map(({ candles }) => independentlyBuyAndHoldReturn(candles, window.boundaries.testStartIndex, window.boundaries.testEndIndex, request.execution))
      : [primaryMarketReturn];
    const equalWeightReturn = marketReturns.every(Number.isFinite) ? marketReturns.reduce((sum, value) => sum + value, 0) / marketReturns.length : null;
    const portfolioBuyAndHoldReturn = hasMultipleMarkets ? equalWeightReturn : primaryMarketReturn;
    if (Number.isFinite(portfolioBuyAndHoldReturn)) expectedBuyHold.push(portfolioBuyAndHoldReturn);
    if (Number.isFinite(equalWeightReturn)) expectedEqualWeightBasket.push(equalWeightReturn);
    for (const entry of window.candidateTestEvaluations) {
      if (!Number.isFinite(portfolioBuyAndHoldReturn) || Math.abs(entry.summary.benchmarkReturn - portfolioBuyAndHoldReturn) > 1e-12) errors.push(`window ${window.index}: portfolio buy-and-hold benchmark mismatch`);
      if (!Number.isFinite(primaryMarketReturn) || Math.abs(entry.summary.primaryMarketBuyAndHoldReturn - primaryMarketReturn) > 1e-12) errors.push(`window ${window.index}: primary-market buy-and-hold diagnostic mismatch`);
      if (!Number.isFinite(equalWeightReturn) || Math.abs(entry.summary.equalWeightBasketReturn - equalWeightReturn) > 1e-12) errors.push(`window ${window.index}: equal-weight basket benchmark mismatch`);
      const netR = entry.summary?.netR;
      if (!netR || netR.foldIndex !== window.index || netR.providerStatus !== "NONE" || netR.status !== "UNAVAILABLE" || netR.netRMultiple !== null) {
        errors.push(`window ${window.index}: serialized candidate net-R must remain unavailable`);
      } else {
        const validCount = netR.completedEntryLotCount === null || (Number.isSafeInteger(netR.completedEntryLotCount) && netR.completedEntryLotCount >= 0);
        if (!validCount || netR.minimumCompletedEntryLots !== GAUNTLET_MIN_COMPLETED_ENTRY_LOTS_PER_FOLD ||
            netR.sampleFloorSatisfied !== (Number.isSafeInteger(netR.completedEntryLotCount) && netR.completedEntryLotCount >= GAUNTLET_MIN_COMPLETED_ENTRY_LOTS_PER_FOLD) ||
            !["FLAT", "OPEN_POSITION", "UNKNOWN"].includes(netR.openPositionStatus) ||
            typeof netR.unavailableReason !== "string" || !Array.isArray(netR.byMarket)) {
          errors.push(`window ${window.index}: candidate net-R fold evidence is malformed`);
        }
        if (Array.isArray(netR.byMarket) && canonicalHash(netR.byMarket.map((entry) => entry.market).sort()) !== canonicalHash(marketPanels.map(({ market }) => market).sort())) {
          errors.push(`window ${window.index}: candidate net-R market set mismatch`);
        }
        if (entry.summary.netRMultiple !== netR.netRMultiple ||
            entry.summary.netRMultipleUnavailableReason !== (netR.unavailableReason === "RISK_LAYER_NOT_CONFIGURED" ? GAUNTLET_NO_RISK_PROVIDER_REASON : netR.unavailableReason)) {
          errors.push(`window ${window.index}: candidate net-R legacy summary mismatch`);
        }
        if (Array.isArray(netR.byMarket)) {
          for (const market of netR.byMarket) {
            if (typeof market.market !== "string" || !["FLAT", "OPEN_POSITION", "UNKNOWN"].includes(market.openPositionStatus) ||
                !(market.completedEntryLotCount === null || (Number.isSafeInteger(market.completedEntryLotCount) && market.completedEntryLotCount >= 0)) || market.netRMultiple !== null) {
              errors.push(`window ${window.index}: candidate net-R market diagnostics are malformed`);
            }
          }
        }
      }
      if (netR && Array.isArray(netR.byMarket)) netRFoldsByKey[`${entry.shortWindow}/${entry.longWindow}`]?.push(netR);
    }
    if (canonicalHash(window.candidateTestEvaluations) !== window.hashes?.candidateTestResultsSha256) errors.push(`window ${window.index}: candidateTestResultsSha256 mismatch`);
  }
  if (assessment.actualLookCount !== expectedKeys.length || assessment.declaredLookCount !== policy.declaredLookCount) errors.push("Gauntlet look count does not match the declared candidate family");
  if (assessment.candidateFoldEvaluationCount !== expectedKeys.length * foldWindows.length) errors.push("Gauntlet candidate/fold evaluation count mismatch");
  if (assessment.candidates?.length !== expectedKeys.length) errors.push("Gauntlet candidate assessment count mismatch");
  const ledgerRecords = assessment.ledger?.records;
  if (!Array.isArray(ledgerRecords) || ledgerRecords.length !== expectedKeys.length) errors.push("Gauntlet append-only result ledger record count mismatch");
  else {
    let previousHash = "0".repeat(64);
    ledgerRecords.forEach((record, index) => {
      const { hash, ...body } = record;
      if (record.sequence !== index + 1 || record.previousHash !== previousHash || canonicalHash(body) !== hash) errors.push(`Gauntlet ledger chain invalid at record ${index + 1}`);
      if (record.payload?.lookId !== expectedKeys[index]) errors.push(`Gauntlet ledger look ordering mismatch at record ${index + 1}`);
      if (canonicalHash(record.payload?.returnsByFold) !== canonicalHash(matrix[expectedKeys[index]])) errors.push(`Gauntlet ledger return mismatch at record ${index + 1}`);
      previousHash = hash;
    });
    if (assessment.ledger.tailHash !== previousHash || assessment.ledger.recordCount !== ledgerRecords.length) errors.push("Gauntlet ledger checkpoint mismatch");
  }
  const trialRecords = assessment.trialLedger?.records;
  if (!Array.isArray(trialRecords)) {
    errors.push("Gauntlet trial ledger records are missing");
  } else {
    let previousTrialHash = "0".repeat(64);
    trialRecords.forEach((record, index) => {
      const { hash, ...body } = record ?? {};
      if (record?.schemaVersion !== 1 || record.sequence !== index + 1 || record.previousHash !== previousTrialHash || canonicalHash(body) !== hash) errors.push(`Gauntlet trial ledger chain invalid at record ${index + 1}`);
      const payload = record?.payload ?? {};
      if (payload.recordType !== "GAUNTLET_CANDIDATE_TRIAL" || payload.requestId !== request.id) errors.push(`Gauntlet trial ledger identity mismatch at record ${index + 1}`);
      if (payload.requestSha256 !== result.hashes?.requestSha256 || payload.datasetContentSha256 !== result.dataset?.datasetContentSha256) errors.push(`Gauntlet trial ledger input hash mismatch at record ${index + 1}`);
      if (payload.attemptIndex !== index + 1) errors.push(`Gauntlet trial ledger attempt sequence mismatch at record ${index + 1}`);
      if (!expectedKeys.includes(payload.candidateKey) || !["TRAIN", "VALIDATION", "TEST"].includes(payload.stage) || !Number.isSafeInteger(payload.windowIndex) || payload.windowIndex < 0 || payload.windowIndex >= foldWindows.length) errors.push(`Gauntlet trial ledger context invalid at record ${index + 1}`);
      if (payload.outcome !== "SUCCEEDED") errors.push(`unexpected failed trial in a completed candidate assessment at record ${index + 1}`);
      previousTrialHash = hash;
    });
    if (assessment.trialLedger?.recordCount !== trialRecords.length || assessment.trialLedger?.tailHash !== previousTrialHash || assessment.actualTrialCount !== trialRecords.length) errors.push("Gauntlet trial ledger checkpoint/count mismatch");
    const expectedTrialCount = foldWindows.reduce((sum, window) => {
      const eligibleCount = (window.candidateEvaluations ?? []).filter((candidate) => candidate.eligible).length;
      const validations = request.windows.validationCandles > 0 && !window.failureReason
        ? Math.min(3, eligibleCount)
        : 0;
      return sum + expectedKeys.length * 2 + validations;
    }, 0);
    if (result.failureKind !== "CANDIDATE_TRIAL_FAILED" && trialRecords.length !== expectedTrialCount) errors.push(`Gauntlet trial count mismatch: expected ${expectedTrialCount}, got ${trialRecords.length}`);
    if (result.failureKind !== "CANDIDATE_TRIAL_FAILED") {
      const counts = new Map();
      const candidateCounts = new Map();
      for (const record of trialRecords) {
        const key = `${record.payload.windowIndex}:${record.payload.stage}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        const candidateKey = `${key}:${record.payload.candidateKey}`;
        candidateCounts.set(candidateKey, (candidateCounts.get(candidateKey) ?? 0) + 1);
      }
      for (const window of foldWindows) {
        const eligibleCount = (window.candidateEvaluations ?? []).filter((candidate) => candidate.eligible).length;
        const expectedValidationCount = request.windows.validationCandles > 0 && !window.failureReason ? Math.min(3, eligibleCount) : 0;
        if (counts.get(`${window.index}:TRAIN`) !== expectedKeys.length) errors.push(`window ${window.index}: Gauntlet training trial count mismatch`);
        if (counts.get(`${window.index}:TEST`) !== expectedKeys.length) errors.push(`window ${window.index}: Gauntlet test trial count mismatch`);
        if ((counts.get(`${window.index}:VALIDATION`) ?? 0) !== expectedValidationCount) errors.push(`window ${window.index}: Gauntlet validation trial count mismatch`);
        for (const key of expectedKeys) {
          if (candidateCounts.get(`${window.index}:TRAIN:${key}`) !== 1) errors.push(`window ${window.index}: training trial missing or duplicated for ${key}`);
          if (candidateCounts.get(`${window.index}:TEST:${key}`) !== 1) errors.push(`window ${window.index}: test trial missing or duplicated for ${key}`);
        }
        const eligibleKeys = new Set((window.candidateEvaluations ?? []).filter((candidate) => candidate.eligible).map((candidate) => `${candidate.shortWindow}/${candidate.longWindow}`));
        const validationKeys = trialRecords
          .filter((record) => record.payload.windowIndex === window.index && record.payload.stage === "VALIDATION")
          .map((record) => record.payload.candidateKey);
        if (new Set(validationKeys).size !== validationKeys.length || validationKeys.some((key) => !eligibleKeys.has(key))) errors.push(`window ${window.index}: validation trials must be unique eligible candidates`);
      }
    }
  }
  const bootstrap = policy.bootstrap;
  const baselineSeries = { cash: foldWindows.map(() => 0), buyAndHold: expectedBuyHold, equalWeightBasket: expectedEqualWeightBasket };
  const excessByCandidate = Object.fromEntries(expectedKeys.map((key) => [key, Object.fromEntries(Object.entries(baselineSeries).map(([name, series]) => [name, matrix[key].map((value, index) => value - series[index])]))]));
  const individual = expectedKeys.map((key) => Math.max(...Object.values(excessByCandidate[key]).map((returns) => independentlyCalculateRealityCheck({ [key]: returns }, bootstrap).pValue)));
  const corrected = independentlyCorrectHolm(individual, policy.declaredLookCount, policy.alpha);
  const comparisonFamily = Object.fromEntries(expectedKeys.flatMap((key) => Object.entries(excessByCandidate[key]).map(([name, returns]) => [`${key}::${name}`, returns])));
  const reality = independentlyCalculateRealityCheck(comparisonFamily, bootstrap);
  if (Math.abs(reality.pValue - assessment.dataSnoopingControl?.pValue) > 1e-12) errors.push("Gauntlet data-snooping p-value mismatch");
  if (Math.abs(reality.observedMaximumMean - assessment.dataSnoopingControl?.observedMaximumMean) > 1e-12) errors.push("Gauntlet observed maximum return mismatch");
  expectedKeys.forEach((key, index) => {
    const candidate = assessment.candidates?.[index];
    if (!candidate || candidate.key !== key) { errors.push(`Gauntlet candidate order/key mismatch at ${index}`); return; }
    if (canonicalHash(candidate.returnsByFold) !== canonicalHash(matrix[key])) errors.push(`Gauntlet return series mismatch for ${key}`);
    if (!baselineExcessMatch(candidate.excessReturnsByBaseline, excessByCandidate[key])) errors.push(`Gauntlet baseline-relative return series mismatch for ${key}`);
    for (const [name, baseline] of Object.entries(baselineSeries)) {
      const independentlyCalculated = independentlyPairedMetrics(matrix[key], baseline);
      const reported = candidate.metricsVsBaselines?.[name];
      if (!reported || Object.keys(independentlyCalculated).some((metric) => {
        const actualValue = reported[metric];
        const expectedValue = independentlyCalculated[metric];
        return typeof expectedValue === "number" ? !Number.isFinite(actualValue) || Math.abs(actualValue - expectedValue) > 1e-12 : actualValue !== expectedValue;
      })) errors.push(`Gauntlet baseline metrics mismatch for ${key} against ${name}`);
    }
    if (Math.abs(candidate.pValue - corrected[index].pValue) > 1e-12 || Math.abs(candidate.holmAdjustedPValue - corrected[index].adjustedPValue) > 1e-12) errors.push(`Gauntlet Holm correction mismatch for ${key}`);
    const expectedNetR = candidateNetRFromFoldEvidence(netRFoldsByKey[key].filter(Boolean));
    if (candidate.netRProviderStatus !== expectedNetR.providerStatus || candidate.netRStatus !== expectedNetR.status ||
        candidate.netRMultiple !== expectedNetR.netRMultiple || candidate.netRMultipleUnavailableReason !== expectedNetR.unavailableReason ||
        candidate.completedEntryLotCount !== expectedNetR.completedEntryLotCount ||
        candidate.minimumCompletedEntryLotsPerFold !== expectedNetR.minimumCompletedEntryLotsPerFold ||
        candidate.netRSampleFloorSatisfied !== expectedNetR.sampleFloorSatisfied ||
        canonicalHash(candidate.netRByFold) !== canonicalHash(expectedNetR.byFold) ||
        canonicalHash(candidate.netRByMarket) !== canonicalHash(expectedNetR.byMarket)) {
      errors.push(`Gauntlet candidate net-R aggregate mismatch for ${key}`);
    }
    if (candidate.decision !== "NOT_ELIGIBLE_P1_CORE_INCOMPLETE") errors.push(`Gauntlet candidate must remain ineligible while P1 is incomplete: ${key}`);
  });
  for (const [name, series] of Object.entries(baselineSeries)) {
    const recorded = assessment.baselines?.[name];
    if (!numericSeriesMatch(recorded, series)) errors.push(`Gauntlet baseline mismatch: ${name}`);
  }
}

function verifyWalkForwardResult(request, result) {
  const errors = [];

  if (request == null || typeof request !== "object") {
    return { status: "FAIL", errors: ["verification request must be an object"] };
  }
  if (request?.gauntlet !== undefined && independentlyEstimateComputeWork(request) == null) {
    return { status: "FAIL", errors: ["Gauntlet verification request is malformed or its compute work cannot be safely estimated"] };
  }
  if (!result || result.status === undefined) { errors.push("result is missing a status field"); return { status: "FAIL", errors }; }
  if (request?.gauntlet && result.failureKind === "CANDIDATE_TRIAL_FAILED") {
    return verifyCandidateTrialFailure(request, result);
  }
  if (result.status === "FAIL" && result.windows.length === 0) return { status: "PASS", errors: [], note: "request-level validation failure; nothing further to verify" };

  const candles = request.candles;
  if (request.gauntlet) {
    if (result.status !== "FAIL" && result.status !== "P1_CORE_INCOMPLETE") errors.push("Gauntlet result must remain exploration-only until all evaluator blockers are resolved");
    if (result.stage !== "EXPLORATION" || result.promotionDecision !== "NOT_ELIGIBLE") errors.push("Gauntlet Stage 1 must remain exploration-only and not eligible for promotion");
    if (result.untouchedOos?.accessed !== false) errors.push("Gauntlet final OOS tail must be reported as unaccessed");
    if (result.untouchedOos?.startIndex !== candles.length - request.gauntlet.untouchedOosCandles || result.untouchedOos?.candleCount !== request.gauntlet.untouchedOosCandles) errors.push("Gauntlet untouched OOS tail boundary mismatch");
    if (!result.gauntlet || result.gauntlet.stage !== "EXPLORATION" || result.gauntlet.decisionAuthority !== "NONE") errors.push("Gauntlet assessment is missing its exploration-only authority boundary");
    verifyGauntletAssessment(request, result, errors);
  }
  const boundaries = request.gauntlet
    ? rebuildProtectedBoundaries(candles.length, request.windows, request.gauntlet)
    : rebuildBoundaries(candles, request.windows);
  if (boundaries.length !== result.windowPlan.totalWindows) errors.push(`window count mismatch: independently derived ${boundaries.length}, result reports ${result.windowPlan.totalWindows}`);

  for (let index = 0; index < boundaries.length; index += 1) {
    const expected = boundaries[index];
    const actual = result.windows[index]?.boundaries;
    if (!actual) { errors.push(`missing window at index ${index}`); continue; }
    const boundaryKeys = request.gauntlet
      ? ["trainingStartIndex", "trainingEndIndex", "purgeStartIndex", "purgeEndIndex", "validationStartIndex", "validationEndIndex", "embargoStartIndex", "embargoEndIndex", "testStartIndex", "testEndIndex", "reservedOosStartIndex", "reservedOosEndIndex"]
      : ["trainingStartIndex", "trainingEndIndex", "validationStartIndex", "validationEndIndex", "testStartIndex", "testEndIndex"];
    for (const key of boundaryKeys) {
      if (expected[key] !== actual[key]) errors.push(`window ${index} boundary ${key} mismatch: expected ${expected[key]}, got ${actual[key]}`);
    }
    // No-overlap invariant, checked independently of how the runner derived indices.
    if (actual.validationStartIndex != null && actual.validationStartIndex <= actual.trainingEndIndex) errors.push(`window ${index}: validation overlaps training`);
    if (actual.testStartIndex <= actual.trainingEndIndex) errors.push(`window ${index}: test overlaps training`);
    if (actual.validationEndIndex != null && actual.testStartIndex <= actual.validationEndIndex) errors.push(`window ${index}: test overlaps validation`);
    if (request.gauntlet) {
      if (actual.validationStartIndex != null && actual.purgeEndIndex >= actual.validationStartIndex) errors.push(`window ${index}: purge overlaps validation`);
      if (actual.validationStartIndex != null && actual.embargoEndIndex >= actual.testStartIndex) errors.push(`window ${index}: embargo overlaps test`);
      if (actual.testEndIndex >= actual.reservedOosStartIndex) errors.push(`window ${index}: test enters the untouched OOS tail`);
    }
  }

  // Parameter grid completeness: every selected parameter must actually be a member of
  // the declared, canonically-sorted parameter grid (guards against a corrupted result
  // claiming a selection that was never a candidate).
  const gridKeys = new Set(request.parameterGrid.map((p) => `${p.shortWindow}/${p.longWindow}`));
  for (const window of result.windows) {
    if (window.status !== "PASS" && window.status !== "EVALUATED") continue;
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
  const passed = result.windows.filter((w) => w.status === "PASS" || w.status === "EVALUATED");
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

  // Benchmark parity: buy-and-hold must be the same compounding formula applied to
  // each window's own benchmarkReturn field.
  let benchmarkMultiplier = 1;
  for (const window of passed) benchmarkMultiplier *= (1 + window.test.summary.benchmarkReturn);
  const recomputedBenchmark = benchmarkMultiplier - 1;
  if (Math.abs(recomputedBenchmark - result.benchmarks.buyAndHold.compoundedReturn) > 1e-9) errors.push(`buyAndHold benchmark mismatch: recomputed ${recomputedBenchmark}, result reports ${result.benchmarks.buyAndHold.compoundedReturn}`);
  if (request.gauntlet) {
    const marketPanels = sourceMarketPanels(request);
    const equalWeightReturns = passed.map((window) => {
      const values = marketPanels.map(({ candles: marketCandles }) => independentlyBuyAndHoldReturn(marketCandles, window.boundaries.testStartIndex, window.boundaries.testEndIndex, request.execution));
      return values.every(Number.isFinite) ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    });
    if (equalWeightReturns.some((value) => !Number.isFinite(value))) errors.push("equalWeightBasket contains a missing market return");
    const recomputedEqualWeight = independentlyCompound(equalWeightReturns);
    if (Math.abs(recomputedEqualWeight - result.benchmarks?.equalWeightBasket?.compoundedReturn) > 1e-9) errors.push(`equalWeightBasket benchmark mismatch: recomputed ${recomputedEqualWeight}, result reports ${result.benchmarks?.equalWeightBasket?.compoundedReturn}`);
  }

  // Hash re-verification.
  if (result.hashes) {
    const recomputedRequestHash = request.gauntlet
      ? requestHashFromResult(request, result)
      : canonicalHash(request);
    if (recomputedRequestHash !== result.hashes.requestSha256) errors.push(`requestSha256 mismatch: recomputed ${recomputedRequestHash}, result reports ${result.hashes.requestSha256}`);
    const recomputedGridHash = canonicalHash(result.parameterGrid);
    if (recomputedGridHash !== result.hashes.candidateGridSha256) errors.push(`candidateGridSha256 mismatch`);
    const recomputedAggregateHash = canonicalHash(result.aggregate);
    if (recomputedAggregateHash !== result.hashes.aggregateResultSha256) errors.push(`aggregateResultSha256 mismatch (result.aggregate may have been altered after hashing)`);
    if (request.gauntlet && result.hashes.gauntletResultSha256 !== canonicalHash(result.gauntlet)) errors.push("gauntletResultSha256 mismatch (Stage 1 assessment may have been altered after hashing)");
    for (const window of result.windows) {
      if (window.status !== "PASS" && window.status !== "EVALUATED") continue;
      if (canonicalHash(window.training.summary) !== window.hashes.trainingResultSha256) errors.push(`window ${window.index}: trainingResultSha256 mismatch (altered training summary)`);
      if (canonicalHash(window.test.summary) !== window.hashes.testResultSha256) errors.push(`window ${window.index}: testResultSha256 mismatch (altered test summary)`);
    }
  } else {
    errors.push("result.hashes is missing");
  }

  return { status: errors.length === 0 ? "PASS" : "FAIL", errors };
}

function verifyTrialLedgerChain(records, requestId, requestSha256, datasetContentSha256, policy, failLast = false) {
  const errors = [];
  if (!Array.isArray(records) || records.length === 0) return { status: "FAIL", errors: ["failed-trial ledger is missing records"] };
  let previousHash = "0".repeat(64);
  const expectedKeys = new Set(policy.parameterGrid.map((candidate) => `${candidate.shortWindow}/${candidate.longWindow}`));
  records.forEach((record, index) => {
    const { hash, ...body } = record ?? {};
    if (record?.schemaVersion !== 1 || record.sequence !== index + 1 || record.previousHash !== previousHash || canonicalHash(body) !== hash) errors.push(`failed-trial ledger chain invalid at record ${index + 1}`);
    const payload = record?.payload ?? {};
    if (payload.recordType !== "GAUNTLET_CANDIDATE_TRIAL" || payload.requestId !== requestId || payload.requestSha256 !== requestSha256 || payload.datasetContentSha256 !== datasetContentSha256) errors.push(`failed-trial ledger identity/hash mismatch at record ${index + 1}`);
    if (payload.attemptIndex !== index + 1 || !expectedKeys.has(payload.candidateKey) || !["TRAIN", "VALIDATION", "TEST"].includes(payload.stage) || !Number.isSafeInteger(payload.windowIndex) || payload.windowIndex < 0) errors.push(`failed-trial ledger context invalid at record ${index + 1}`);
    const expectedOutcome = failLast && index === records.length - 1 ? "FAILED" : "SUCCEEDED";
    if (payload.outcome !== expectedOutcome) errors.push(`failed-trial ledger outcome invalid at record ${index + 1}`);
    if (expectedOutcome === "FAILED" && payload.failureCode !== "CANDIDATE_EXECUTION_FAILED") errors.push("failed-trial ledger failure code is not normalized");
    previousHash = hash;
  });
  return { status: errors.length === 0 ? "PASS" : "FAIL", errors, tailHash: previousHash, count: records.length };
}

function verifyCandidateTrialFailure(request, result) {
  const errors = [];
  const assessment = result.gauntlet;
  verifyComputeBudget(request, assessment, errors);
  const records = assessment?.trialLedger?.records;
  if (result.status !== "FAIL" || result.stage !== "EXPLORATION" || result.promotionDecision !== "NOT_ELIGIBLE") errors.push("candidate trial failure must remain FAIL and exploration-only");
  if (result.windows?.length !== 0 || result.untouchedOos?.accessed !== false) errors.push("candidate trial failure must not publish windows or access the final tail");
  if (result.untouchedOos?.startIndex !== request.candles.length - request.gauntlet.untouchedOosCandles || result.untouchedOos?.candleCount !== request.gauntlet.untouchedOosCandles) errors.push("candidate trial failure reserved-tail boundary mismatch");
  if (assessment?.stage !== "EXPLORATION" || assessment?.decisionAuthority !== "NONE" || assessment?.actualLookCount !== 0 || assessment?.failedTrialCount !== 1) errors.push("candidate trial failure authority/count boundary is invalid");
  const expectedBoundaries = rebuildProtectedBoundaries(request.candles.length, request.windows, request.gauntlet);
  if (result.windowPlan?.totalWindows !== expectedBoundaries.length) errors.push("candidate trial failure fold count mismatch");
  if (result.dataset?.candleCount !== request.candles.length - request.gauntlet.untouchedOosCandles || result.hashes?.datasetContentSha256 !== result.dataset?.datasetContentSha256) errors.push("candidate trial failure dataset boundary/hash mismatch");
  if (assessment?.ledger?.recordCount !== 0 || assessment?.ledger?.records?.length !== 0) errors.push("failed candidate run must not contain a candidate-result ledger");
  if (assessment?.actualTrialCount !== records?.length || assessment?.trialLedger?.recordCount !== records?.length) errors.push("candidate trial failure attempt count mismatch");
  const chain = verifyTrialLedgerChain(records, request.id, result.hashes?.requestSha256, result.dataset?.datasetContentSha256, request, true);
  errors.push(...chain.errors);
  if (assessment?.trialLedger?.tailHash !== chain.tailHash) errors.push("candidate trial failure ledger tail hash mismatch");
  const failedRecord = records?.at(-1)?.payload;
  const failedTrial = assessment?.failedTrials?.[0];
  if (!failedRecord || failedRecord.outcome !== "FAILED" || failedTrial?.stage !== failedRecord.stage || failedTrial?.windowIndex !== failedRecord.windowIndex || failedTrial?.candidateKey !== failedRecord.candidateKey || failedTrial?.attemptIndex !== failedRecord.attemptIndex || failedTrial?.failureCode !== failedRecord.failureCode) errors.push("candidate trial failure summary does not match the ledger tail");
  if (failedRecord && failedRecord.windowIndex >= expectedBoundaries.length) errors.push("failed candidate trial references an unknown fold");
  if (records?.some((record) => record.payload?.windowIndex >= expectedBoundaries.length)) errors.push("candidate trial ledger references an unknown fold");
  if (result.hashes?.gauntletResultSha256 !== canonicalHash(assessment)) errors.push("candidate trial failure assessment hash mismatch");
  const marketPanels = sourceMarketPanels(request);
  const independentlyHashedInput = independentlyBuildGauntletInput(request, request.gauntlet.untouchedOosCandles);
  if (result.hashes?.requestSha256 !== requestHashFromResult(request, result)) errors.push("candidate trial failure request hash mismatch");
  if (marketPanels.length > 1 && (result.dataset?.datasetContentSha256 !== independentlyHashedInput.datasetContentSha256 || canonicalHash(result.dataset?.markets) !== canonicalHash(independentlyHashedInput.marketHashes))) errors.push("candidate trial failure market dataset hash mismatch");
  if (assessment?.marketCount !== marketPanels.length || assessment.equalWeightBasket?.marketCount !== marketPanels.length) errors.push("candidate trial failure market count mismatch");
  if (assessment?.plannedBacktestExecutionCount !== records?.length * marketPanels.length || assessment?.actualBacktestExecutionCount != null) errors.push("candidate trial failure planned market-level execution count mismatch");
  if (canonicalHash(assessment?.equalWeightBasket?.markets) !== canonicalHash(marketPanels.map(({ market }) => market))) errors.push("candidate trial failure declared market set mismatch");
  return { status: errors.length === 0 ? "PASS" : "FAIL", errors };
}

module.exports = { verifyWalkForwardResult, rebuildBoundaries, rebuildProtectedBoundaries, verifyGauntletAssessment, verifyCandidateTrialFailure, independentlyEstimateComputeWork, candidateNetRFromFoldEvidence };
