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

function verifyWalkForwardResult(request, result) {
  const errors = [];

  if (!result || result.status === undefined) { errors.push("result is missing a status field"); return { status: "FAIL", errors }; }
  if (result.researchConclusion !== "EXPLORATION_ONLY") errors.push("researchConclusion must remain EXPLORATION_ONLY");
  if (result.promotionEligible !== false) errors.push("promotionEligible must remain false");
  verifyExecutionCostBasis(request, result, errors);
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
  if (requestWindows.requireUntouchedOosTail === true && untouchedOosTailCandles <= 0) {
    errors.push("request requires a positive untouched OOS tail reserve");
  }
  if (untouchedOosTailCandles > 0 && untouchedOosTailCandles >= requestCandles.length) {
    errors.push("request untouched OOS tail must leave at least one evaluation candle");
  }
  if (result.status === "FAIL" && (result.windows?.length ?? 0) === 0) return { status: errors.length === 0 ? "PASS" : "FAIL", errors, note: "request-level validation failure; nothing further to verify" };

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
      if (canonicalHash(window.test.summary) !== window.hashes.testResultSha256) errors.push(`window ${window.index}: testResultSha256 mismatch (altered test summary)`);
    }
  } else {
    errors.push("result.hashes is missing");
  }

  return { status: errors.length === 0 ? "PASS" : "FAIL", errors };
}

module.exports = { verifyWalkForwardResult, rebuildBoundaries };
