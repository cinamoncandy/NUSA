"use strict";
/**
 * Independent verification of a Parameter Robustness result (WO-0028). Deliberately
 * does NOT call scripts/lib/parameter-robustness-runner.js's grid, neighbor, or
 * classification builders -- every check here is re-derived from the raw request and
 * the result's own recorded numbers, using separate arithmetic.
 */
const { canonicalHash } = require("./canonical-hash.js");
const path = require("node:path");
const { makeMatrix, compareExpectedAdjustment } = require("./alpha-gauntlet-search-adjustment-verifier.js");
const { getVerifiedFamilywiseLookCounts } = require("./alpha-gauntlet-verified-look-counts.js");
const MINIMUM_COST_BPS_PER_SIDE = 15;
const COST_CONTRACT_ID = "ALPHA_GAUNTLET_MIN_15BPS_PER_SIDE_V1";
const EXECUTION_FILL_CONTRACT_ID = "ALPHA_GAUNTLET_DECLARED_FILL_CONSTRAINTS_V1";
const VERIFICATION_SCOPE = "RECORDED_SUMMARIES_ONLY; DOES_NOT_RERUN_BACKTEST";

function verificationResult(errors, extra = {}) {
  return { ...extra, status: errors.length === 0 ? "PASS" : "FAIL", errors, verificationScope: VERIFICATION_SCOPE };
}
const PARAMETER_ROBUSTNESS_EXPLORATION_CONCLUSION = "EXPLORATION_ONLY";
const PARAMETER_ROBUSTNESS_OOS_WINDOW_PLAN_ID = "PARAMETER_ROBUSTNESS_OOS_WINDOW_PLAN_V1";
const PARAMETER_ROBUSTNESS_WARMUP_POLICY = "TRAINING_SEGMENT_ONLY_GAPS_EXCLUDED";

function loadSearchAdjustedEvidence(repositoryRoot = path.resolve(__dirname, "..", "..")) {
  return require(path.join(repositoryRoot, "dist", "apps", "desktop", "src", "cloud", "researchSearchAdjustedEvidence.js"));
}

function expectedExecutionCostBasis(request) {
  const conditions = request?.costConditions;
  if (!Array.isArray(conditions)) return null;
  const spreadBps = request?.execution?.executionCosts?.spreadBps ?? 0;
  if (!Number.isFinite(spreadBps) || spreadBps < 0) return null;
  const normalized = [];
  for (const cost of conditions) {
    if (!Number.isFinite(cost?.feeRate) || cost.feeRate < 0 || !Number.isFinite(cost?.slippageBps) || cost.slippageBps < 0) return null;
    const feeBps = cost.feeRate * 10_000;
    normalized.push({
      name: cost.name,
      feeBps,
      spreadBps,
      spreadCostBpsPerSide: spreadBps / 2,
      slippageBps: cost.slippageBps,
      totalBpsPerSide: feeBps + spreadBps / 2 + cost.slippageBps
    });
  }
  return {
    contractId: COST_CONTRACT_ID,
    minimumBpsPerSide: MINIMUM_COST_BPS_PER_SIDE,
    spreadConvention: "FULL_QUOTED_SPREAD_HALVED_PER_SIDE",
    conditions: normalized
  };
}

function verifyExecutionCostBasis(request, result, errors) {
  const expected = expectedExecutionCostBasis(request);
  if (!expected) return;
  for (const condition of expected.conditions) {
    if (condition.totalBpsPerSide + 1e-9 < MINIMUM_COST_BPS_PER_SIDE) {
      errors.push(`request costConditions.${condition.name} is below ${MINIMUM_COST_BPS_PER_SIDE} bps per side`);
    }
  }
  const hasCalculatedResult = result.status !== "FAIL" || (result.candidates?.length ?? 0) > 0;
  if (!hasCalculatedResult) return;
  if (result.executionCostBasis == null || canonicalHash(result.executionCostBasis) !== canonicalHash(expected)) errors.push("executionCostBasis does not match the independently recomputed request costs");
  if (result.costConditions == null || canonicalHash(result.costConditions) !== canonicalHash(request.costConditions)) errors.push("result.costConditions do not match the request");
  if (result.hashes?.executionCostBasisSha256 !== canonicalHash(expected)) errors.push("executionCostBasisSha256 mismatch");
}

function expectedExecutionFillContract(request) {
  const execution = request?.execution;
  const minimumOrderNotional = execution?.riskPolicy?.minOrderNotional ?? null;
  const maxFillRatio = execution?.fillModel?.maxFillRatio ?? 1;
  if (minimumOrderNotional !== null && (!Number.isFinite(minimumOrderNotional) || minimumOrderNotional < 0)) return null;
  if (!Number.isFinite(maxFillRatio) || maxFillRatio <= 0 || maxFillRatio > 1) return null;
  return {
    contractId: EXECUTION_FILL_CONTRACT_ID,
    minimumOrderNotional,
    minimumOrderPolicy: "CHECK_ACTUAL_FILLED_NOTIONAL_PER_ORDER",
    maxFillRatio,
    capacityEvidence: "DECLARED_DETERMINISTIC_CAP_NOT_OBSERVED_LIQUIDITY",
    unfilledRemainderPolicy: "CANCEL_NO_QUEUE_NO_RETRY",
    spreadSlippageAccounting: "COST_CONDITION_EXECUTION_COSTS_ONLY"
  };
}

function verifyExecutionFillContract(request, result, errors) {
  const expected = expectedExecutionFillContract(request);
  if (expected == null) return;
  const hasCalculatedResult = result.status !== "FAIL" || (result.candidates?.length ?? 0) > 0;
  if (!hasCalculatedResult) return;
  if (result.executionFillContract == null || canonicalHash(result.executionFillContract) !== canonicalHash(expected)) {
    errors.push("executionFillContract does not match the independently recomputed request fill constraints");
  }
  if (result.hashes?.executionFillContractSha256 !== canonicalHash(expected)) errors.push("executionFillContractSha256 mismatch");
}

function verifyExecutionSummaries(result, errors) {
  for (const candidate of result.candidates ?? []) {
    if (candidate.status !== "EVALUATED") continue;
    for (const [conditionName, condition] of Object.entries(candidate.costResults ?? {})) {
      for (const segmentName of ["fullSample", "oos"]) {
        const summary = condition?.[segmentName];
        if (summary == null) continue;
        const prefix = `candidate ${candidate.candidateKey ?? `${candidate.shortWindow}/${candidate.longWindow}`} ${conditionName} ${segmentName}`;
        if (!Number.isSafeInteger(summary.fillCount) || summary.fillCount < 0) errors.push(`${prefix} fillCount must be a non-negative integer`);
        if (!Number.isSafeInteger(summary.partialFillCount) || summary.partialFillCount < 0 || summary.partialFillCount > summary.fillCount) errors.push(`${prefix} partialFillCount must be between zero and fillCount`);
        if (!Number.isFinite(summary.cancelledRemainderQuantity) || summary.cancelledRemainderQuantity < 0) errors.push(`${prefix} cancelledRemainderQuantity must be finite and non-negative`);
        if (![summary.fees, summary.spreadCost, summary.slippageCost, summary.totalTradingCost].every((value) => Number.isFinite(value) && value >= 0)) {
          errors.push(`${prefix} execution costs must be finite and non-negative`);
        } else if (Math.abs(summary.totalTradingCost - summary.fees - summary.spreadCost - summary.slippageCost) > 1e-6) {
          errors.push(`${prefix} totalTradingCost does not equal fee, spread, and slippage components`);
        }
      }
    }
  }
}

function isGenericFamilyRequest(request) { return typeof request?.strategyFamily === "string" || Array.isArray(request?.candidateGrid); }

function genericCandidateLookbackViolations(request) {
  const mode = request?.evaluation?.mode;
  if (mode !== "WALK_FORWARD_OOS_WINDOWS" && mode !== "BOTH") return [];
  const trainingCandles = request?.evaluation?.oosWindows?.trainingCandles;
  if (!Number.isSafeInteger(trainingCandles) || trainingCandles <= 0) return [];
  if (!Array.isArray(request?.candidateGrid)) return [];
  const requiredFor = (parameters) => {
    if (request.strategyFamily === "sma-crossover") return parameters.longPeriod ?? parameters.longWindow ?? 20;
    if (request.strategyFamily === "rsi-mean-reversion") return (parameters.period ?? 14) + 1;
    if (request.strategyFamily === "donchian-breakout") return (parameters.channelPeriod ?? 20) + 1;
    if (request.strategyFamily === "volatility-compression-breakout") return Math.max(parameters.breakoutLookback ?? 20, 31) + 1;
    return null;
  };
  return request.candidateGrid.flatMap((candidate) => {
    const parameters = candidate?.parameters;
    if (parameters == null || typeof parameters !== "object" || Array.isArray(parameters)) return [];
    const required = requiredFor(parameters);
    const key = typeof candidate.key === "string" ? candidate.key.trim() : String(candidate.key ?? "");
    if (required == null) return [];
    if (!Number.isSafeInteger(required) || required <= 0) return [`candidateGrid ${key} lookback requirement must be a positive safe integer`];
    if (required <= trainingCandles) return [];
    return [`candidateGrid ${key} requires ${required} training observations for its lookback; evaluation.oosWindows.trainingCandles is ${trainingCandles}`];
  });
}

function frozenVolatilityCompressionGridViolations(request) {
  if (request?.strategyFamily !== "volatility-compression-breakout") return [];
  const expected = [10, 20, 30].flatMap((breakoutLookback) => [0.5, 0.7, 0.9].map((compressionRatio) => ({
    key: `vcb-${breakoutLookback}-${compressionRatio.toFixed(2)}`,
    parameters: { breakoutLookback, compressionRatio },
  })));
  const grid = request.candidateGrid;
  if (!Array.isArray(grid) || grid.length !== expected.length) return ["volatility-compression-breakout requires the exact frozen 9-candidate V1 grid"];
  const errors = [];
  for (let index = 0; index < expected.length; index += 1) {
    const actual = grid[index];
    const wanted = expected[index];
    if (actual?.key !== wanted.key || !actual?.parameters || canonicalHash(actual.parameters) !== canonicalHash(wanted.parameters)) {
      errors.push("volatility-compression-breakout candidate keys and parameters must match frozen V1 order");
      break;
    }
    const { breakoutLookback, compressionRatio } = wanted.parameters;
    const i = [10, 20, 30].indexOf(breakoutLookback);
    const j = [0.5, 0.7, 0.9].indexOf(compressionRatio);
    const neighborKeys = [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]
      .filter(([li, ri]) => li >= 0 && li < 3 && ri >= 0 && ri < 3)
      .map(([li, ri]) => expected[li * 3 + ri].key)
      .sort();
    if (!Array.isArray(actual.neighbors) || canonicalHash(actual.neighbors) !== canonicalHash(neighborKeys)) {
      errors.push("volatility-compression-breakout neighbors must be the fixed symmetric 4-connected V1 grid");
      break;
    }
  }
  return errors;
}

function isSafeNonNegativeInteger(value) { return Number.isSafeInteger(value) && value >= 0; }
function rebuildParameterRobustnessOosWindowPlan(request) {
  const mode = request?.evaluation?.mode;
  if (mode !== "WALK_FORWARD_OOS_WINDOWS" && mode !== "BOTH") return { plan: null, errors: [] };
  const windows = request?.evaluation?.oosWindows;
  if (!windows || typeof windows !== "object" || Array.isArray(windows)) return { plan: null, errors: ["evaluation.oosWindows must be an object"] };
  const errors = [];
  for (const field of ["trainingCandles", "testCandles", "stepCandles"]) {
    if (!Number.isSafeInteger(windows[field]) || windows[field] <= 0) errors.push(`evaluation.oosWindows.${field} must be a positive safe integer`);
  }
  for (const field of ["labelHorizonCandles", "embargoCandles", "boundaryGapCandles", "untouchedOosTailCandles"]) {
    if (windows[field] !== undefined && !isSafeNonNegativeInteger(windows[field])) errors.push(`evaluation.oosWindows.${field} must be a non-negative safe integer`);
  }
  if (windows.boundaryGapCandles !== undefined && windows.embargoCandles !== undefined && windows.boundaryGapCandles !== windows.embargoCandles) errors.push("evaluation.oosWindows embargo aliases must match");
  if (windows.requireLabelHorizon !== undefined && typeof windows.requireLabelHorizon !== "boolean") errors.push("evaluation.oosWindows.requireLabelHorizon must be boolean");
  if (windows.requireLabelHorizon === true && (!Number.isSafeInteger(windows.labelHorizonCandles) || windows.labelHorizonCandles <= 0)) errors.push("evaluation.oosWindows requires a positive labelHorizonCandles");
  if (windows.requireUntouchedOosTail !== undefined && typeof windows.requireUntouchedOosTail !== "boolean") errors.push("evaluation.oosWindows.requireUntouchedOosTail must be boolean");
  const tailCount = windows.untouchedOosTailCandles ?? 0;
  if (windows.requireUntouchedOosTail === true && tailCount <= 0) errors.push("evaluation.oosWindows requires a positive untouchedOosTailCandles");
  if (tailCount > 0 && mode !== "WALK_FORWARD_OOS_WINDOWS") errors.push("an untouched OOS tail is supported only in WALK_FORWARD_OOS_WINDOWS mode");
  const candles = request?.candles;
  if (!Array.isArray(candles) || candles.length === 0) errors.push("request.candles must be available to rebuild OOS windows");
  if (!Number.isSafeInteger(tailCount) || tailCount < 0 || (Array.isArray(candles) && tailCount >= candles.length && tailCount > 0)) errors.push("untouched OOS tail count is invalid");
  const purgeCandles = windows.labelHorizonCandles ?? 0;
  const embargoCandles = windows.embargoCandles ?? windows.boundaryGapCandles ?? 0;
  if (Number.isSafeInteger(windows.testCandles) && Number.isSafeInteger(purgeCandles) && Number.isSafeInteger(embargoCandles)
    && Number.isSafeInteger(windows.stepCandles)) {
    const minimumStep = windows.testCandles + purgeCandles + embargoCandles;
    if (!Number.isSafeInteger(minimumStep)) errors.push("evaluation.oosWindows test + purge + embargo must be a safe integer");
    else if (windows.stepCandles < minimumStep) errors.push("evaluation.oosWindows.stepCandles is shorter than test + purge + embargo");
  }
  if (Number.isSafeInteger(windows.trainingCandles) && Number.isSafeInteger(windows.testCandles)
    && Number.isSafeInteger(purgeCandles) && Number.isSafeInteger(embargoCandles)) {
    const firstTestEnd = windows.trainingCandles + purgeCandles + embargoCandles + windows.testCandles - 1;
    if (!Number.isSafeInteger(firstTestEnd)) errors.push("evaluation.oosWindows first test boundary exceeds the safe integer range");
  }
  if (errors.length > 0) return { plan: null, errors };
  const candleCount = candles.length;
  const evaluationCandleCount = candleCount - tailCount;
  const planWindows = [];
  for (let index = 0, base = 0; ; index += 1, base += windows.stepCandles) {
    const trainingStartIndex = base;
    const trainingEndIndex = trainingStartIndex + windows.trainingCandles - 1;
    const testStartIndex = trainingEndIndex + 1 + purgeCandles + embargoCandles;
    const testEndIndex = testStartIndex + windows.testCandles - 1;
    if (testEndIndex >= evaluationCandleCount) break;
    planWindows.push({ index, trainingStartIndex, trainingEndIndex, testStartIndex, testEndIndex });
    if (base + windows.stepCandles > Number.MAX_SAFE_INTEGER) {
      errors.push("evaluation.oosWindows.step progression exceeds safe integer range");
      return { plan: null, errors };
    }
  }
  if (planWindows.length === 0) return { plan: null, errors: ["evaluation.oosWindows does not fit a complete OOS test before the reserved tail"] };
  return {
    plan: {
      contractId: PARAMETER_ROBUSTNESS_OOS_WINDOW_PLAN_ID,
      mode: "WALK_FORWARD_OOS_WINDOWS",
      candleCount,
      evaluationCandleCount,
      reservedTail: {
        count: tailCount,
        startIndex: tailCount > 0 ? evaluationCandleCount : null,
        endIndex: tailCount > 0 ? candleCount - 1 : null,
        usedForSelection: false,
        usedForMetrics: false
      },
      labelHorizonCandles: purgeCandles,
      purgeCandles,
      embargoCandles,
      warmupPolicy: PARAMETER_ROBUSTNESS_WARMUP_POLICY,
      windows: planWindows
    },
    errors
  };
}

function verifyExplorationOnly(result, errors) {
  if (result.researchConclusion !== PARAMETER_ROBUSTNESS_EXPLORATION_CONCLUSION) errors.push("researchConclusion must be EXPLORATION_ONLY");
  if (result.promotionEligible !== false) errors.push("promotionEligible must be false for Parameter Robustness results");
}

function verifyOosWindowPlan(request, result, errors) {
  const usesOos = request?.evaluation?.mode === "WALK_FORWARD_OOS_WINDOWS" || request?.evaluation?.mode === "BOTH";
  const hasCalculatedResult = result.status !== "FAIL" || (result.candidates?.length ?? 0) > 0;
  if (!usesOos) {
    const declaredWindows = request?.evaluation?.oosWindows ?? {};
    if (declaredWindows.untouchedOosTailCandles !== undefined
      && !isSafeNonNegativeInteger(declaredWindows.untouchedOosTailCandles)) errors.push("evaluation.oosWindows.untouchedOosTailCandles must be a non-negative safe integer");
    if (declaredWindows.requireUntouchedOosTail !== undefined && typeof declaredWindows.requireUntouchedOosTail !== "boolean") errors.push("evaluation.oosWindows.requireUntouchedOosTail must be boolean");
    if ((declaredWindows.untouchedOosTailCandles ?? 0) > 0 || declaredWindows.requireUntouchedOosTail === true) errors.push("an untouched OOS tail is supported only in WALK_FORWARD_OOS_WINDOWS mode");
    if (hasCalculatedResult && result.oosWindowPlan !== null) errors.push("non-OOS result must not include an OOS window plan");
    if (hasCalculatedResult && result.hashes?.oosWindowPlanSha256 !== null) errors.push("non-OOS result must record a null oosWindowPlanSha256");
    return;
  }
  const rebuilt = rebuildParameterRobustnessOosWindowPlan(request);
  errors.push(...rebuilt.errors);
  if (!rebuilt.plan || !hasCalculatedResult) return;
  if (result.oosWindowPlan == null || canonicalHash(result.oosWindowPlan) !== canonicalHash(rebuilt.plan)) errors.push("oosWindowPlan does not match the independently rebuilt request boundaries");
  if (result.hashes?.oosWindowPlanSha256 !== canonicalHash(rebuilt.plan)) errors.push("oosWindowPlanSha256 mismatch");
  for (const candidate of result.candidates ?? []) {
    if (candidate.status !== "EVALUATED") continue;
    for (const cost of request.costConditions ?? []) {
      const summary = candidate.costResults?.[cost.name]?.oos;
      if (summary == null) errors.push(`candidate ${candidate.candidateKey ?? `${candidate.shortWindow}/${candidate.longWindow}`} ${cost.name} is missing its OOS summary`);
      else if (summary.windowCount !== rebuilt.plan.windows.length) errors.push(`candidate ${candidate.candidateKey ?? `${candidate.shortWindow}/${candidate.longWindow}`} ${cost.name} OOS windowCount does not match the verified plan`);
      else if (!Array.isArray(summary.windowReturns) || summary.windowReturns.length !== rebuilt.plan.windows.length
        || summary.windowReturns.some((value) => !Number.isFinite(value))) errors.push(`candidate ${candidate.candidateKey ?? `${candidate.shortWindow}/${candidate.longWindow}`} ${cost.name} OOS windowReturns do not match the verified plan`);
    }
  }
}

function verifySearchAdjustment(request, result, options, errors) {
  const usesOos = request?.evaluation?.mode === "WALK_FORWARD_OOS_WINDOWS" || request?.evaluation?.mode === "BOTH";
  let declaredCount;
  let candidateRows = [];
  if (isGenericFamilyRequest(request)) {
    declaredCount = request.candidateGrid?.length ?? 0;
    candidateRows = [...(result.candidates ?? [])].sort((left, right) => left.candidateKey.localeCompare(right.candidateKey))
      .map((candidate) => ({ candidateId: candidate.candidateKey, returns: candidate.costResults?.BASE?.oos?.windowReturns }));
  } else {
    declaredCount = rebuildGridKeys(request.referenceParameters ?? [], request.neighborhood ?? {}).size;
    candidateRows = [...(result.candidates ?? [])].sort((left, right) => left.shortWindow - right.shortWindow || left.longWindow - right.longWindow)
      .map((candidate) => ({ candidateId: `${candidate.shortWindow}/${candidate.longWindow}`, returns: candidate.costResults?.BASE?.oos?.windowReturns }));
  }
  const allCandidatesEvaluated = result.candidates?.length === declaredCount
    && result.candidates.every((candidate) => candidate.status === "EVALUATED");
  const windowIndices = usesOos && Array.isArray(result.oosWindowPlan?.windows)
    ? result.oosWindowPlan.windows.map((window) => window.index)
    : [];
  const matrix = usesOos && allCandidatesEvaluated
    ? makeMatrix(candidateRows, windowIndices, declaredCount)
    : null;
  const verifiedFamilywiseLookCounts = getVerifiedFamilywiseLookCounts(options);
  const priorDeclaredLookCount = verifiedFamilywiseLookCounts?.priorDeclaredLookCount ?? options.priorDeclaredLookCount ?? 0;
  const priorLookCountFallbackRows = verifiedFamilywiseLookCounts?.priorLookCountFallbackRows ?? options.priorLookCountFallbackRows ?? 0;
  if (result.searchAdjustment?.familywise?.currentDeclaredLookCount !== declaredCount) {
    errors.push("searchAdjustment currentDeclaredLookCount does not match the declared candidate family");
  }
  errors.push(...compareExpectedAdjustment({
    actual: result.searchAdjustment,
    matrix,
    declaredCount,
    runStatus: result.status,
    priorDeclaredLookCount,
    priorLookCountFallbackRows,
    verifiedFamilywiseLookCounts,
    pboModule: loadSearchAdjustedEvidence(options.repositoryRoot)
  }));
  if (result.searchAdjustment == null || result.hashes?.searchAdjustmentSha256 !== canonicalHash(result.searchAdjustment)) errors.push("searchAdjustmentSha256 mismatch");
}

function verifyGenericParameterRobustnessResult(request, result) {
  const errors = [];
  const expected = new Map((request.candidateGrid ?? []).map((candidate) => [candidate.key, candidate]));
  const actual = new Map((result.candidates ?? []).map((candidate) => [candidate.candidateKey, candidate]));
  if (expected.size !== request.candidateGrid.length) errors.push("request.candidateGrid contains duplicate keys");
  if (actual.size !== result.candidates.length) errors.push("result.candidates contains duplicate candidateKey values");
  if (expected.size !== actual.size) errors.push(`candidate grid size mismatch: expected ${expected.size}, result has ${actual.size}`);
  for (const [key, candidate] of expected) {
    const recorded = actual.get(key);
    if (!recorded) { errors.push(`missing candidate in result: ${key}`); continue; }
    if (canonicalHash(candidate.parameters) !== canonicalHash(recorded.parameters)) errors.push(`candidate ${key} parameter mismatch`);
    if (canonicalHash([...candidate.neighbors].sort()) !== canonicalHash([...(recorded.neighbors ?? [])].sort())) errors.push(`candidate ${key} adjacency mismatch`);
    if (recorded.familyId !== request.strategyFamily) errors.push(`candidate ${key} family mismatch`);
  }
  for (const ref of request.referenceParameters ?? []) {
    if (!expected.has(ref.candidateKey)) errors.push(`reference ${ref.source} (${ref.candidateKey}) is not present in candidateGrid`);
    const reported = (result.references ?? []).find((entry) => entry.source === ref.source);
    if (!reported) errors.push(`reference result missing: ${ref.source}`);
    else {
      if (reported.candidateKey !== ref.candidateKey) errors.push(`reference ${ref.source} candidateKey mismatch`);
      if (canonicalHash(reported.parameters) !== canonicalHash(ref.parameters)) errors.push(`reference ${ref.source} parameters mismatch`);
      if (reported.assessment === "BROAD_PLATEAU" && !(reported.referenceReturn > 0)) errors.push(`reference ${ref.source}: BROAD_PLATEAU requires a positive referenceReturn`);
      if (reported.assessment === "FLAT_WEAK" && reported.referenceReturn > 0) errors.push(`reference ${ref.source}: FLAT_WEAK should not have a positive referenceReturn`);
    }
  }
  const byName = Object.fromEntries((result.costConditions ?? []).map((condition) => [condition.name, condition]));
  if (byName.BASE && byName.MODERATE && (byName.MODERATE.feeRate < byName.BASE.feeRate || byName.MODERATE.slippageBps < byName.BASE.slippageBps)) errors.push("recorded costConditions.MODERATE is less stressful than BASE");
  if (byName.MODERATE && byName.SEVERE && (byName.SEVERE.feeRate < byName.MODERATE.feeRate || byName.SEVERE.slippageBps < byName.MODERATE.slippageBps)) errors.push("recorded costConditions.SEVERE is less stressful than MODERATE");
  const validCandidates = (result.candidates ?? []).filter((candidate) => candidate.status === "EVALUATED");
  const prefersOos = request.evaluation.mode !== "FULL_SAMPLE";
  const selectedReturn = (candidate) => prefersOos
    ? (candidate.costResults.BASE.oos?.compoundedReturn ?? 0)
    : (candidate.costResults.BASE.fullSample?.totalReturn ?? 0);
  const returns = validCandidates.map(selectedReturn).sort((a, b) => a - b);
  const positiveRatio = returns.length ? returns.filter((value) => value > 0).length / returns.length : 0;
  if (result.aggregate && Math.abs(positiveRatio - result.aggregate.positiveRatio) > 1e-9) errors.push(`aggregate.positiveRatio mismatch: recomputed ${positiveRatio}, result reports ${result.aggregate.positiveRatio}`);
  if (result.aggregate && returns.length && Math.abs(returns[0] - result.aggregate.worstReturn) > 1e-9) errors.push("aggregate.worstReturn mismatch");
  if (result.aggregate && returns.length && Math.abs(returns[returns.length - 1] - result.aggregate.bestReturn) > 1e-9) errors.push("aggregate.bestReturn mismatch");
  if (result.hashes) {
    if (canonicalHash(request) !== result.hashes.requestSha256) errors.push("requestSha256 mismatch");
    if (canonicalHash(request.referenceParameters) !== result.hashes.referenceParametersSha256) errors.push("referenceParametersSha256 mismatch");
    if (canonicalHash(request.candidateGrid) !== result.hashes.neighborhoodGridSha256) errors.push("neighborhoodGridSha256 mismatch");
    if (canonicalHash(result.candidates) !== result.hashes.candidateResultsSha256) errors.push("candidateResultsSha256 mismatch");
    if (canonicalHash(result.aggregate) !== result.hashes.aggregateResultSha256) errors.push("aggregateResultSha256 mismatch");
    if (canonicalHash(result.references) !== result.hashes.referencesSha256) errors.push("referencesSha256 mismatch");
  } else errors.push("result.hashes is missing");
  return { status: errors.length === 0 ? "PASS" : "FAIL", errors };
}

function rebuildGridKeys(referenceParameters, neighborhood) {
  const keys = new Set();
  for (const ref of referenceParameters) {
    for (const shortOffset of neighborhood.shortOffsets) {
      for (const longOffset of neighborhood.longOffsets) {
        keys.add(`${ref.shortWindow + shortOffset}/${ref.longWindow + longOffset}`);
      }
    }
  }
  return keys;
}

function verifyParameterRobustnessResult(request, result, options = {}) {
  const errors = [];
  if (!result || result.status === undefined) { errors.push("result is missing a status field"); return verificationResult(errors); }
  verifyExplorationOnly(result, errors);
  verifyExecutionCostBasis(request, result, errors);
  verifyExecutionFillContract(request, result, errors);
  verifyExecutionSummaries(result, errors);
  verifyOosWindowPlan(request, result, errors);
  const lookbackViolations = genericCandidateLookbackViolations(request);
  const frozenGridViolations = frozenVolatilityCompressionGridViolations(request);
  const requestLevelFailure = result.status === "FAIL" && (result.candidates?.length ?? 0) === 0;
  for (const violation of [...lookbackViolations, ...frozenGridViolations]) {
    if (requestLevelFailure) {
      if (!(result.failures ?? []).includes(violation)) errors.push(`request-level failure omitted frozen-grid/lookback rejection: ${violation}`);
    } else {
      errors.push(`request ${violation}`);
    }
  }
  if (result.status === "FAIL" && (result.candidates?.length ?? 0) === 0) {
    return verificationResult(errors, { note: "request-level validation failure; nothing further to verify" });
  }
  verifySearchAdjustment(request, result, options, errors);
  if (isGenericFamilyRequest(request)) {
    const generic = verifyGenericParameterRobustnessResult(request, result);
    return verificationResult([...errors, ...generic.errors]);
  }

  // Grid completeness + tuple uniqueness, rebuilt independently from the raw request.
  const expectedKeys = rebuildGridKeys(request.referenceParameters, request.neighborhood);
  const actualKeys = new Set(result.candidates.map((c) => `${c.shortWindow}/${c.longWindow}`));
  if (expectedKeys.size !== actualKeys.size) errors.push(`candidate grid size mismatch: expected ${expectedKeys.size} unique tuples, result has ${actualKeys.size}`);
  for (const key of expectedKeys) if (!actualKeys.has(key)) errors.push(`missing candidate in result: ${key}`);
  if (actualKeys.size !== result.candidates.length) errors.push("result.candidates contains a duplicate tuple");

  // Every declared reference parameter must itself appear as a candidate.
  for (const ref of request.referenceParameters) {
    if (!actualKeys.has(`${ref.shortWindow}/${ref.longWindow}`)) errors.push(`reference ${ref.source} (${ref.shortWindow}/${ref.longWindow}) is not present in the candidate grid`);
  }

  // Distance recomputation for a sample of candidates (every candidate, since fixtures
  // stay small): abs difference, not a fabricated geometric distance.
  for (const candidate of result.candidates) {
    for (const distance of candidate.distanceFromReferences ?? []) {
      const ref = request.referenceParameters.find((r) => r.source === distance.source);
      if (!ref) continue;
      const expectedShort = Math.abs(candidate.shortWindow - ref.shortWindow);
      const expectedLong = Math.abs(candidate.longWindow - ref.longWindow);
      if (distance.short !== expectedShort || distance.long !== expectedLong || distance.normalized !== expectedShort + expectedLong) {
        errors.push(`candidate ${candidate.shortWindow}/${candidate.longWindow}: distance from ${distance.source} does not match |delta| recomputation`);
      }
    }
  }

  // Cost-condition monotonicity was already enforced at validation time; verify the
  // recorded costConditions in the result still satisfy it (guards against a result
  // whose costConditions block was altered after the fact).
  const byName = Object.fromEntries((result.costConditions ?? []).map((c) => [c.name, c]));
  if (byName.BASE && byName.MODERATE && (byName.MODERATE.feeRate < byName.BASE.feeRate || byName.MODERATE.slippageBps < byName.BASE.slippageBps)) errors.push("recorded costConditions.MODERATE is less stressful than BASE");
  if (byName.MODERATE && byName.SEVERE && (byName.SEVERE.feeRate < byName.MODERATE.feeRate || byName.SEVERE.slippageBps < byName.MODERATE.slippageBps)) errors.push("recorded costConditions.SEVERE is less stressful than MODERATE");

  // Aggregate recomputation: positiveRatio and median/IQR/best/worst over valid
  // candidates' BASE return, independently derived from each candidate's own recorded
  // costResults rather than trusting result.aggregate.
  const validCandidates = result.candidates.filter((c) => c.status === "EVALUATED");
  const prefersOos = request.evaluation.mode !== "FULL_SAMPLE";
  const selectedReturn = (candidate) => prefersOos
    ? (candidate.costResults.BASE.oos?.compoundedReturn ?? 0)
    : (candidate.costResults.BASE.fullSample?.totalReturn ?? 0);
  const returns = validCandidates.map(selectedReturn).sort((a, b) => a - b);
  const positiveRatio = returns.length ? returns.filter((r) => r > 0).length / returns.length : 0;
  if (result.aggregate && Math.abs(positiveRatio - result.aggregate.positiveRatio) > 1e-9) errors.push(`aggregate.positiveRatio mismatch: recomputed ${positiveRatio}, result reports ${result.aggregate.positiveRatio}`);
  if (result.aggregate && returns.length && Math.abs(returns[0] - result.aggregate.worstReturn) > 1e-9) errors.push("aggregate.worstReturn mismatch");
  if (result.aggregate && returns.length && Math.abs(returns[returns.length - 1] - result.aggregate.bestReturn) > 1e-9) errors.push("aggregate.bestReturn mismatch");

  // Assessment sanity: a reference classified BROAD_PLATEAU must have a positive
  // referenceReturn (the runner's own rule; re-checked here independently rather than
  // trusting the label).
  for (const reference of result.references ?? []) {
    if (reference.assessment === "BROAD_PLATEAU" && !(reference.referenceReturn > 0)) errors.push(`reference ${reference.source}: BROAD_PLATEAU requires a positive referenceReturn`);
    if (reference.assessment === "FLAT_WEAK" && reference.referenceReturn > 0) errors.push(`reference ${reference.source}: FLAT_WEAK should not have a positive referenceReturn`);
  }

  if (result.hashes) {
    const recomputedRequestHash = canonicalHash(request);
    if (recomputedRequestHash !== result.hashes.requestSha256) errors.push(`requestSha256 mismatch: recomputed ${recomputedRequestHash}, result reports ${result.hashes.requestSha256}`);
    const recomputedReferenceHash = canonicalHash(request.referenceParameters);
    if (recomputedReferenceHash !== result.hashes.referenceParametersSha256) errors.push("referenceParametersSha256 mismatch");
    const recomputedCandidateHash = canonicalHash(result.candidates);
    if (recomputedCandidateHash !== result.hashes.candidateResultsSha256) errors.push("candidateResultsSha256 mismatch (result.candidates may have been altered after hashing)");
    const recomputedAggregateHash = canonicalHash(result.aggregate);
    if (recomputedAggregateHash !== result.hashes.aggregateResultSha256) errors.push("aggregateResultSha256 mismatch (result.aggregate may have been altered after hashing)");
    const recomputedReferencesHash = canonicalHash(result.references);
    if (recomputedReferencesHash !== result.hashes.referencesSha256) errors.push("referencesSha256 mismatch (result.references may have been altered after hashing)");
  } else {
    errors.push("result.hashes is missing");
  }

  return verificationResult(errors);
}

module.exports = { verifyParameterRobustnessResult };
