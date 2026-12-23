"use strict";
/**
 * Deterministic parameter-neighborhood robustness runner (WO-0028).
 * Legacy SMA requests retain their original grid semantics. Family-generic requests use an
 * explicit, precommitted candidateGrid + adjacency graph so no parameter search is introduced.
 *
 * SCOPE NOTE: same situation as WO-0027 (see docs/research/walk-forward-contract.md).
 * No MarketCandle/HistoricalDatasetDescriptor contract exists in this repository, so
 * this reuses apps/desktop/src/{researchDataset,backtestEngine,strategyEngine}.ts, the
 * real production modules, plus scripts/lib/walk-forward-runner.js's generic (non
 * domain-specific) windowing/compounding utilities. It never bypasses PaperBroker and
 * never reimplements a mini broker.
 *
 * This is NOT a parameter search: the neighborhood offsets and cost conditions are
 * fixed by the request before any candidate runs, and every candidate is evaluated
 * under identical assumptions. This module never re-selects a "best" parameter after
 * seeing results.
 */
const path = require("node:path");
const { canonicalHash } = require("./canonical-hash.js");
const { buildWindowPlan, compoundedSequence, computeMaxDrawdownFromCurve } = require("./walk-forward-runner.js");
const { buildCandidateOosReturnMatrix, buildSearchAdjustment } = require("./alpha-gauntlet-search-adjustment.js");
const { getVerifiedFamilywiseLookCounts } = require("./alpha-gauntlet-verified-look-counts.js");

function loadProductionModules(repositoryRoot) {
  const distRoot = path.join(repositoryRoot, "dist", "apps", "desktop", "src");
  return {
    researchDataset: require(path.join(distRoot, "cloud", "researchDataset.js")),
    backtestEngine: require(path.join(distRoot, "strategy", "backtestEngine.js")),
    strategyEngine: require(path.join(distRoot, "strategy", "strategyEngine.js")),
    volatilityCompressionBreakout: require(path.join(repositoryRoot, "dist", "packages", "core", "src", "volatilityCompressionBreakoutStrategy.js")),
    searchAdjustedEvidence: require(path.join(__dirname, "..", "..", "dist", "apps", "desktop", "src", "cloud", "researchSearchAdjustedEvidence.js"))
  };
}

const REQUIRED_COST_CONDITIONS = ["BASE", "MODERATE", "SEVERE"];
const MINIMUM_COST_BPS_PER_SIDE = 15;
const COST_CONTRACT_ID = "ALPHA_GAUNTLET_MIN_15BPS_PER_SIDE_V1";
const EXECUTION_FILL_CONTRACT_ID = "ALPHA_GAUNTLET_DECLARED_FILL_CONSTRAINTS_V1";
const PARAMETER_ROBUSTNESS_EXPLORATION_CONCLUSION = "EXPLORATION_ONLY";
const PARAMETER_ROBUSTNESS_OOS_WINDOW_PLAN_ID = "PARAMETER_ROBUSTNESS_OOS_WINDOW_PLAN_V1";
const PARAMETER_ROBUSTNESS_WARMUP_POLICY = "TRAINING_SEGMENT_ONLY_GAPS_EXCLUDED";

function isPositiveInteger(value) { return Number.isInteger(value) && value > 0; }
function isNonNegativeInteger(value) { return Number.isInteger(value) && value >= 0; }
function isFiniteNonNegative(value) { return typeof value === "number" && Number.isFinite(value) && value >= 0; }

function buildExecutionCostBasis(request) {
  const spreadBps = request.execution.executionCosts?.spreadBps ?? 0;
  const conditions = request.costConditions.map((cost) => {
    const entry = {
      name: cost.name,
      feeBps: cost.feeRate * 10_000,
      spreadBps,
      spreadCostBpsPerSide: spreadBps / 2,
      slippageBps: cost.slippageBps
    };
    entry.totalBpsPerSide = entry.feeBps + entry.spreadCostBpsPerSide + entry.slippageBps;
    return entry;
  });
  return {
    contractId: COST_CONTRACT_ID,
    minimumBpsPerSide: MINIMUM_COST_BPS_PER_SIDE,
    spreadConvention: "FULL_QUOTED_SPREAD_HALVED_PER_SIDE",
    conditions
  };
}

function buildExecutionFillContract(request) {
  const execution = request.execution;
  return {
    contractId: EXECUTION_FILL_CONTRACT_ID,
    minimumOrderNotional: execution.riskPolicy?.minOrderNotional ?? null,
    minimumOrderPolicy: "CHECK_ACTUAL_FILLED_NOTIONAL_PER_ORDER",
    maxFillRatio: execution.fillModel?.maxFillRatio ?? 1,
    capacityEvidence: "DECLARED_DETERMINISTIC_CAP_NOT_OBSERVED_LIQUIDITY",
    unfilledRemainderPolicy: "CANCEL_NO_QUEUE_NO_RETRY",
    spreadSlippageAccounting: "COST_CONDITION_EXECUTION_COSTS_ONLY"
  };
}

function isPlainObject(value) { return value != null && typeof value === "object" && !Array.isArray(value); }
function isGenericFamilyRequest(request) { return typeof request?.strategyFamily === "string" || Array.isArray(request?.candidateGrid); }
function canonicalParameters(value) {
  if (!isPlainObject(value)) throw new Error("strategy parameters must be an object");
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) throw new Error("strategy parameters must not be empty");
  const normalized = {};
  for (const [name, parameter] of entries) {
    if (!name.trim() || typeof parameter !== "number" || !Number.isFinite(parameter)) throw new Error("strategy parameters must be finite numeric values");
    normalized[name.trim()] = parameter;
  }
  return normalized;
}
function strategyFactoryFor(modules, familyId, parameters) {
  if (familyId === "sma-crossover") {
    const shortPeriod = parameters.shortPeriod ?? parameters.shortWindow;
    const longPeriod = parameters.longPeriod ?? parameters.longWindow;
    return () => new modules.strategyEngine.SmaCrossoverStrategy(shortPeriod, longPeriod);
  }
  if (familyId === "rsi-mean-reversion") {
    return () => new modules.strategyEngine.RsiMeanReversionStrategy(parameters.period, parameters.oversold, parameters.overbought);
  }
  if (familyId === "donchian-breakout") {
    return () => new modules.strategyEngine.DonchianBreakoutStrategy(parameters.channelPeriod);
  }
  if (familyId === "volatility-compression-breakout") {
    return () => new modules.volatilityCompressionBreakout.VolatilityCompressionBreakoutStrategy(parameters.breakoutLookback, parameters.compressionRatio);
  }
  throw new Error(`unsupported parameter robustness strategy family: ${familyId}`);
}
function requiredTrainingObservations(familyId, parameters) {
  if (familyId === "sma-crossover") return parameters.longPeriod ?? parameters.longWindow ?? 20;
  if (familyId === "rsi-mean-reversion") return (parameters.period ?? 14) + 1;
  if (familyId === "donchian-breakout") return (parameters.channelPeriod ?? 20) + 1;
  if (familyId === "volatility-compression-breakout") return Math.max(parameters.breakoutLookback ?? 20, 31) + 1;
  return null;
}
function validateGenericCandidateGrid(request, modules) {
  const errors = [];
  const needsOosWarmup = request.evaluation?.mode === "WALK_FORWARD_OOS_WINDOWS" || request.evaluation?.mode === "BOTH";
  const trainingCandles = request.evaluation?.oosWindows?.trainingCandles;
  if (!["sma-crossover", "rsi-mean-reversion", "donchian-breakout", "volatility-compression-breakout"].includes(request.strategyFamily)) errors.push(`unsupported strategyFamily: ${request.strategyFamily}`);
  if (!Array.isArray(request.candidateGrid) || request.candidateGrid.length === 0) {
    errors.push("request.candidateGrid must be a non-empty precommitted array");
    return errors;
  }
  const keys = new Set();
  const candidates = new Map();
  if (request.strategyFamily === "volatility-compression-breakout") {
    const frozen = modules.volatilityCompressionBreakout.VOLATILITY_COMPRESSION_BREAKOUT_CANDIDATES;
    if (!Array.isArray(frozen) || request.candidateGrid.length !== 9) {
      errors.push("volatility-compression-breakout requires the exact frozen 9-candidate V1 grid");
    } else {
      const frozenKeys = frozen.map(({ breakoutLookback, compressionRatio }) => `vcb-${breakoutLookback}-${compressionRatio.toFixed(2)}`);
      const candidateMismatch = request.candidateGrid.some((candidate, index) => {
        const expected = frozen[index];
        if (expected == null || candidate?.key !== frozenKeys[index]) return true;
        try {
          return canonicalHash(canonicalParameters(candidate?.parameters)) !== canonicalHash({ breakoutLookback: expected.breakoutLookback, compressionRatio: expected.compressionRatio });
        } catch { return true; }
      });
      if (candidateMismatch) errors.push("volatility-compression-breakout candidate keys and parameters must match frozen V1 order");
      const by = (lookback, ratio) => frozenKeys[frozen.findIndex((candidate) => candidate.breakoutLookback === lookback && candidate.compressionRatio === ratio)];
      const expectedNeighbors = frozen.map(({ breakoutLookback, compressionRatio }) => {
        const i = [10, 20, 30].indexOf(breakoutLookback);
        const j = [0.5, 0.7, 0.9].indexOf(compressionRatio);
        return [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]
          .map(([li, ri]) => by([10, 20, 30][li], [0.5, 0.7, 0.9][ri]))
          .filter(Boolean).sort();
      });
      if (request.candidateGrid.some((candidate, index) => !Array.isArray(candidate?.neighbors) || canonicalHash(candidate.neighbors) !== canonicalHash(expectedNeighbors[index]))) {
        errors.push("volatility-compression-breakout neighbors must be the fixed symmetric 4-connected V1 grid");
      }
    }
  }
  for (const candidate of request.candidateGrid) {
    const key = typeof candidate?.key === "string" ? candidate.key.trim() : "";
    if (!key) { errors.push("candidateGrid entry requires a key"); continue; }
    if (keys.has(key)) errors.push(`candidateGrid contains duplicate key: ${key}`);
    keys.add(key);
    let parameters;
    try { parameters = canonicalParameters(candidate.parameters); strategyFactoryFor(modules, request.strategyFamily, parameters)(); }
    catch (error) { errors.push(`candidateGrid ${key} is invalid: ${error instanceof Error ? error.message : String(error)}`); continue; }
    if (needsOosWarmup && Number.isSafeInteger(trainingCandles) && trainingCandles > 0) {
      const required = requiredTrainingObservations(request.strategyFamily, parameters);
      if (!Number.isSafeInteger(required) || required <= 0) {
        errors.push(`candidateGrid ${key} lookback requirement must be a positive safe integer`);
      } else if (required > trainingCandles) {
        errors.push(`candidateGrid ${key} requires ${required} training observations for its lookback; evaluation.oosWindows.trainingCandles is ${trainingCandles}`);
      }
    }
    candidates.set(key, parameters);
    if (!Array.isArray(candidate.neighbors)) errors.push(`candidateGrid ${key} requires an explicit neighbors array`);
  }
  for (const candidate of request.candidateGrid) {
    if (!Array.isArray(candidate?.neighbors)) continue;
    const key = String(candidate.key || "").trim();
    const seen = new Set();
    for (const neighbor of candidate.neighbors) {
      if (typeof neighbor !== "string" || !keys.has(neighbor)) errors.push(`candidateGrid ${key} references unknown neighbor: ${String(neighbor)}`);
      if (neighbor === key) errors.push(`candidateGrid ${key} cannot neighbor itself`);
      if (seen.has(neighbor)) errors.push(`candidateGrid ${key} contains duplicate neighbor: ${neighbor}`);
      seen.add(neighbor);
    }
  }
  for (const candidate of request.candidateGrid) {
    if (!Array.isArray(candidate?.neighbors)) continue;
    for (const neighbor of candidate.neighbors) {
      const reverse = request.candidateGrid.find((entry) => entry.key === neighbor);
      if (reverse && Array.isArray(reverse.neighbors) && !reverse.neighbors.includes(candidate.key)) errors.push(`candidateGrid adjacency must be symmetric: ${candidate.key}<->${neighbor}`);
    }
  }
  return errors;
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

  const references = request.referenceParameters;
  if (!Array.isArray(references) || references.length === 0) errors.push("request.referenceParameters must be a non-empty array");
  else if (isGenericFamilyRequest(request)) {
    errors.push(...validateGenericCandidateGrid(request, modules));
    const gridByKey = new Map((request.candidateGrid ?? []).map((candidate) => [candidate.key, candidate]));
    for (const ref of references) {
      if (!["PRODUCTION_DEFAULT", "WALK_FORWARD_SELECTED", "MANUAL_RESEARCH_REFERENCE"].includes(ref?.source)) errors.push(`referenceParameters entry has an invalid source: ${ref?.source}`);
      if (typeof ref?.candidateKey !== "string" || !gridByKey.has(ref.candidateKey)) errors.push(`referenceParameters entry has an unknown candidateKey: ${ref?.candidateKey}`);
      try {
        const expected = gridByKey.get(ref?.candidateKey)?.parameters;
        if (canonicalHash(canonicalParameters(ref?.parameters)) !== canonicalHash(canonicalParameters(expected))) errors.push(`referenceParameters ${ref?.source} parameters do not match candidateGrid`);
      } catch (error) { errors.push(`referenceParameters ${ref?.source} parameters are invalid`); }
    }
  } else {
    for (const ref of references) {
      if (!["PRODUCTION_DEFAULT", "WALK_FORWARD_SELECTED", "MANUAL_RESEARCH_REFERENCE"].includes(ref?.source)) errors.push(`referenceParameters entry has an invalid source: ${ref?.source}`);
      if (!isPositiveInteger(ref?.shortWindow)) errors.push("referenceParameters entry needs a positive integer shortWindow");
      if (!isPositiveInteger(ref?.longWindow) || ref.longWindow <= ref.shortWindow) errors.push(`referenceParameters entry ${ref?.shortWindow}/${ref?.longWindow} must have longWindow > shortWindow`);
    }
    const neighborhood = request.neighborhood ?? {};
    if (!Array.isArray(neighborhood.shortOffsets) || neighborhood.shortOffsets.length === 0 || !neighborhood.shortOffsets.every(Number.isInteger)) errors.push("neighborhood.shortOffsets must be a non-empty array of integers");
    if (!Array.isArray(neighborhood.longOffsets) || neighborhood.longOffsets.length === 0 || !neighborhood.longOffsets.every(Number.isInteger)) errors.push("neighborhood.longOffsets must be a non-empty array of integers");
  }

  if (!isNonNegativeInteger(request.minimumTrades)) errors.push("request.minimumTrades must be a non-negative integer");

  const execution = request.execution ?? {};
  if (!Number.isFinite(execution.initialCash) || execution.initialCash <= 0) errors.push("execution.initialCash must be a positive finite number");
  if (execution.latencyCandles !== undefined && execution.latencyCandles !== 0) errors.push("execution.latencyCandles must be 0 (see scope note in file header)");
  const spreadBps = execution.executionCosts?.spreadBps ?? 0;
  if (!isFiniteNonNegative(spreadBps)) errors.push("execution.executionCosts.spreadBps must be a non-negative finite number");
  const riskPolicy = execution.riskPolicy;
  if (riskPolicy !== undefined && !isPlainObject(riskPolicy)) errors.push("execution.riskPolicy must be an object when supplied");
  else if (riskPolicy?.minOrderNotional !== undefined && !isFiniteNonNegative(riskPolicy.minOrderNotional)) {
    errors.push("execution.riskPolicy.minOrderNotional must be a non-negative finite number");
  }
  if (execution.fillModel !== undefined) {
    if (!isPlainObject(execution.fillModel)) errors.push("execution.fillModel must be an object when supplied");
    else {
      for (const key of Object.keys(execution.fillModel)) {
        if (key !== "maxFillRatio") errors.push(`execution.fillModel.${key} is unsupported; costs are declared in costConditions and executionCosts`);
      }
      if (execution.fillModel.maxFillRatio !== undefined) {
        const ratio = execution.fillModel.maxFillRatio;
        if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1) errors.push("execution.fillModel.maxFillRatio must be in (0, 1]");
      }
    }
  }

  const evaluation = request.evaluation ?? {};
  if (!["FULL_SAMPLE", "WALK_FORWARD_OOS_WINDOWS", "BOTH"].includes(evaluation.mode)) errors.push(`evaluation.mode must be one of FULL_SAMPLE, WALK_FORWARD_OOS_WINDOWS, BOTH (got ${evaluation.mode})`);
  if (evaluation.mode === "FULL_SAMPLE") {
    const windows = evaluation.oosWindows ?? {};
    if (windows.untouchedOosTailCandles !== undefined
      && (!Number.isSafeInteger(windows.untouchedOosTailCandles) || windows.untouchedOosTailCandles < 0)) {
      errors.push("evaluation.oosWindows.untouchedOosTailCandles must be a non-negative safe integer");
    }
    if (windows.requireUntouchedOosTail !== undefined && typeof windows.requireUntouchedOosTail !== "boolean") {
      errors.push("evaluation.oosWindows.requireUntouchedOosTail must be a boolean");
    }
    if ((windows.untouchedOosTailCandles ?? 0) > 0 || windows.requireUntouchedOosTail === true) {
      errors.push("an untouched OOS tail is supported only in WALK_FORWARD_OOS_WINDOWS mode");
    }
  }
  if (evaluation.mode === "WALK_FORWARD_OOS_WINDOWS" || evaluation.mode === "BOTH") {
    const windows = evaluation.oosWindows ?? {};
    if (!Number.isSafeInteger(windows.trainingCandles) || windows.trainingCandles <= 0) errors.push("evaluation.oosWindows.trainingCandles must be a positive safe integer");
    if (!Number.isSafeInteger(windows.testCandles) || windows.testCandles <= 0) errors.push("evaluation.oosWindows.testCandles must be a positive safe integer");
    if (!Number.isSafeInteger(windows.stepCandles) || windows.stepCandles <= 0) errors.push("evaluation.oosWindows.stepCandles must be a positive safe integer");
    for (const field of ["labelHorizonCandles", "embargoCandles", "boundaryGapCandles", "untouchedOosTailCandles"]) {
      if (windows[field] !== undefined && (!Number.isSafeInteger(windows[field]) || windows[field] < 0)) {
        errors.push(`evaluation.oosWindows.${field} must be a non-negative safe integer`);
      }
    }
    if (windows.boundaryGapCandles !== undefined && windows.embargoCandles !== undefined && windows.boundaryGapCandles !== windows.embargoCandles) {
      errors.push("evaluation.oosWindows.boundaryGapCandles and embargoCandles must match when both are supplied");
    }
    if (windows.requireLabelHorizon !== undefined && typeof windows.requireLabelHorizon !== "boolean") errors.push("evaluation.oosWindows.requireLabelHorizon must be a boolean");
    if (windows.requireLabelHorizon === true && (!Number.isSafeInteger(windows.labelHorizonCandles) || windows.labelHorizonCandles <= 0)) {
      errors.push("evaluation.oosWindows.labelHorizonCandles must be positive when requireLabelHorizon is true");
    }
    if (windows.requireUntouchedOosTail !== undefined && typeof windows.requireUntouchedOosTail !== "boolean") errors.push("evaluation.oosWindows.requireUntouchedOosTail must be a boolean");
    const tail = windows.untouchedOosTailCandles ?? 0;
    const hasReservedTail = Number.isSafeInteger(tail) && tail > 0;
    if (windows.requireUntouchedOosTail === true && !hasReservedTail) errors.push("evaluation.oosWindows.untouchedOosTailCandles must be positive when requireUntouchedOosTail is true");
    if ((hasReservedTail || windows.requireUntouchedOosTail === true) && evaluation.mode !== "WALK_FORWARD_OOS_WINDOWS") {
      errors.push("an untouched OOS tail is supported only in WALK_FORWARD_OOS_WINDOWS mode");
    }
    if (hasReservedTail && Array.isArray(request.candles) && tail >= request.candles.length) {
      errors.push("evaluation.oosWindows.untouchedOosTailCandles must leave candles available for evaluation");
    }
    const purge = Number.isSafeInteger(windows.labelHorizonCandles) && windows.labelHorizonCandles >= 0 ? windows.labelHorizonCandles : 0;
    const embargo = Number.isSafeInteger(windows.embargoCandles) && windows.embargoCandles >= 0
      ? windows.embargoCandles
      : Number.isSafeInteger(windows.boundaryGapCandles) && windows.boundaryGapCandles >= 0 ? windows.boundaryGapCandles : 0;
    if (isPositiveInteger(windows.stepCandles) && isPositiveInteger(windows.testCandles)) {
      const minimumStep = windows.testCandles + purge + embargo;
      if (!Number.isSafeInteger(minimumStep)) errors.push("evaluation.oosWindows test + purge + embargo must be a safe integer");
      else if (windows.stepCandles < minimumStep) errors.push("evaluation.oosWindows.stepCandles must be at least testCandles + labelHorizonCandles + embargoCandles");
    }
    if (isPositiveInteger(windows.trainingCandles) && isPositiveInteger(windows.testCandles) && Array.isArray(request.candles)) {
      const firstTestEnd = windows.trainingCandles + purge + embargo + windows.testCandles - 1;
      const evaluationCandleCount = request.candles.length - (hasReservedTail ? tail : 0);
      if (!Number.isSafeInteger(firstTestEnd)) errors.push("evaluation.oosWindows first test boundary must be a safe integer");
      else if (firstTestEnd >= evaluationCandleCount) errors.push("evaluation.oosWindows must fit at least one complete test window before the reserved tail");
    }
  }

  const costConditions = request.costConditions;
  if (!Array.isArray(costConditions) || costConditions.length !== 3) {
    errors.push("request.costConditions must contain exactly 3 entries (BASE, MODERATE, SEVERE)");
  } else {
    const names = costConditions.map((c) => c?.name);
    for (const required of REQUIRED_COST_CONDITIONS) if (!names.includes(required)) errors.push(`costConditions is missing the required condition: ${required}`);
    for (const condition of costConditions) {
      if (!isFiniteNonNegative(condition?.feeRate)) errors.push(`costConditions.${condition?.name}.feeRate must be a non-negative finite number`);
      if (!isFiniteNonNegative(condition?.slippageBps)) errors.push(`costConditions.${condition?.name}.slippageBps must be a non-negative finite number`);
      if (isFiniteNonNegative(condition?.feeRate) && isFiniteNonNegative(condition?.slippageBps) && isFiniteNonNegative(spreadBps)) {
        const costBpsPerSide = condition.feeRate * 10_000 + spreadBps / 2 + condition.slippageBps;
        if (costBpsPerSide + 1e-9 < MINIMUM_COST_BPS_PER_SIDE) {
          errors.push(`costConditions.${condition.name} must charge at least ${MINIMUM_COST_BPS_PER_SIDE} bps per side after fees, half-spread, and slippage`);
        }
      }
    }
    const byName = Object.fromEntries(costConditions.map((c) => [c?.name, c]));
    if (byName.BASE && byName.MODERATE && (byName.MODERATE.feeRate < byName.BASE.feeRate || byName.MODERATE.slippageBps < byName.BASE.slippageBps)) errors.push("costConditions.MODERATE must not be less stressful than BASE");
    if (byName.MODERATE && byName.SEVERE && (byName.SEVERE.feeRate < byName.MODERATE.feeRate || byName.SEVERE.slippageBps < byName.MODERATE.slippageBps)) errors.push("costConditions.SEVERE must not be less stressful than MODERATE");
  }

  return errors;
}

function buildCandidateGrid(referenceParameters, neighborhood, trainingCandleBound) {
  const seen = new Map();
  for (const ref of referenceParameters) {
    for (const shortOffset of neighborhood.shortOffsets) {
      for (const longOffset of neighborhood.longOffsets) {
        const shortWindow = ref.shortWindow + shortOffset;
        const longWindow = ref.longWindow + longOffset;
        const key = `${shortWindow}/${longWindow}`;
        const valid = Number.isInteger(shortWindow) && shortWindow >= 2 && isPositiveInteger(longWindow) && longWindow > shortWindow && (trainingCandleBound == null || longWindow < trainingCandleBound);
        const distances = referenceParameters.map((r) => ({
          source: r.source,
          short: Math.abs(shortWindow - r.shortWindow),
          long: Math.abs(longWindow - r.longWindow),
          normalized: Math.abs(shortWindow - r.shortWindow) + Math.abs(longWindow - r.longWindow)
        }));
        if (!seen.has(key)) seen.set(key, { shortWindow, longWindow, valid, distanceFromReferences: distances, isReference: referenceParameters.some((r) => r.shortWindow === shortWindow && r.longWindow === longWindow) });
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.shortWindow - b.shortWindow || a.longWindow - b.longWindow);
}

function findImmediateNeighbors(grid, reference, neighborhood) {
  const sortedShort = [...new Set(neighborhood.shortOffsets)].sort((a, b) => a - b);
  const sortedLong = [...new Set(neighborhood.longOffsets)].sort((a, b) => a - b);
  const refShortIndex = sortedShort.indexOf(0);
  const refLongIndex = sortedLong.indexOf(0);
  return grid.filter((candidate) => {
    if (candidate.shortWindow === reference.shortWindow && candidate.longWindow === reference.longWindow) return false;
    const shortIndex = sortedShort.indexOf(candidate.shortWindow - reference.shortWindow);
    const longIndex = sortedLong.indexOf(candidate.longWindow - reference.longWindow);
    if (shortIndex === -1 || longIndex === -1) return false;
    return Math.abs(shortIndex - refShortIndex) <= 1 && Math.abs(longIndex - refLongIndex) <= 1;
  });
}

function runFullSample(modules, points, param, execConfig) {
  const factory = () => new modules.strategyEngine.SmaCrossoverStrategy(param.shortWindow, param.longWindow);
  return modules.backtestEngine.runBacktest(points, factory, execConfig);
}

function buildParameterRobustnessOosWindowPlan(points, oosWindows) {
  const untouchedOosTailCandles = oosWindows.untouchedOosTailCandles ?? 0;
  const evaluationCandleCount = points.length - untouchedOosTailCandles;
  const evaluationPoints = points.slice(0, evaluationCandleCount);
  const candles = evaluationPoints.map((point) => ({
    market: point.market ?? "PARAMETER_ROBUSTNESS",
    interval: "1m",
    openTime: point.timestamp - 1,
    closeTime: point.timestamp,
    open: point.close,
    high: point.close,
    low: point.close,
    close: point.close,
    volume: 1
  }));
  const purgeCandles = oosWindows.labelHorizonCandles ?? 0;
  const embargoCandles = oosWindows.embargoCandles ?? oosWindows.boundaryGapCandles ?? 0;
  const boundaries = buildWindowPlan(candles, {
    trainingCandles: oosWindows.trainingCandles,
    validationCandles: 0,
    testCandles: oosWindows.testCandles,
    stepCandles: oosWindows.stepCandles,
    labelHorizonCandles: purgeCandles,
    embargoCandles
  }, evaluationCandleCount);
  return {
    contractId: PARAMETER_ROBUSTNESS_OOS_WINDOW_PLAN_ID,
    mode: "WALK_FORWARD_OOS_WINDOWS",
    candleCount: points.length,
    evaluationCandleCount,
    reservedTail: {
      count: untouchedOosTailCandles,
      startIndex: untouchedOosTailCandles > 0 ? evaluationCandleCount : null,
      endIndex: untouchedOosTailCandles > 0 ? points.length - 1 : null,
      usedForSelection: false,
      usedForMetrics: false
    },
    labelHorizonCandles: purgeCandles,
    purgeCandles,
    embargoCandles,
    warmupPolicy: PARAMETER_ROBUSTNESS_WARMUP_POLICY,
    windows: boundaries.map((boundary) => ({
      index: boundary.index,
      trainingStartIndex: boundary.trainingStartIndex,
      trainingEndIndex: boundary.trainingEndIndex,
      testStartIndex: boundary.testStartIndex,
      testEndIndex: boundary.testEndIndex
    }))
  };
}

function runScoredOosBacktest(modules, points, boundary, factory, execConfig) {
  return modules.backtestEngine.runBacktest(
    points.slice(boundary.testStartIndex, boundary.testEndIndex + 1),
    factory,
    { ...execConfig, warmupPoints: points.slice(boundary.trainingStartIndex, boundary.trainingEndIndex + 1) }
  );
}

function summarizeExecutionMetrics(results) {
  return {
    fillCount: results.reduce((sum, result) => sum + result.metrics.fillCount, 0),
    partialFillCount: results.reduce((sum, result) => sum + result.metrics.partialFillCount, 0),
    cancelledRemainderQuantity: results.reduce((sum, result) => sum + result.metrics.cancelledRemainderQuantity, 0),
    rejectionCount: results.reduce((sum, result) => sum + result.metrics.rejectionCount, 0),
    fees: results.reduce((sum, result) => sum + result.metrics.feesPaid, 0),
    spreadCost: results.reduce((sum, result) => sum + result.metrics.spreadCost, 0),
    slippageCost: results.reduce((sum, result) => sum + result.metrics.slippageCost, 0),
    totalTradingCost: results.reduce((sum, result) => sum + result.metrics.totalTradingCost, 0)
  };
}

function runOosFixed(modules, points, param, execConfig, oosWindowPlan) {
  const plan = oosWindowPlan?.windows ?? [];
  if (plan.length === 0) return null;
  const factory = () => new modules.strategyEngine.SmaCrossoverStrategy(param.shortWindow, param.longWindow);
  const testResults = plan.map((boundary) => runScoredOosBacktest(modules, points, boundary, factory, execConfig));
  const compoundedReturn = compoundedSequence(testResults.map((r) => r.metrics.totalReturn));
  const compoundedBenchmarkReturn = compoundedSequence(testResults.map((r) => r.benchmark.buyAndHoldReturn));
  let base = execConfig.initialCash;
  const curve = [];
  for (const result of testResults) {
    const windowInitial = result.metrics.initialEquity;
    for (const point of result.equityCurve) curve.push({ timestamp: point.timestamp, equity: base * (point.equity / windowInitial) });
    base *= (1 + result.metrics.totalReturn);
  }
  const profitableWindows = testResults.filter((r) => r.metrics.totalReturn > 0).length;
  return {
    windowCount: plan.length,
    windowReturns: testResults.map((r) => r.metrics.totalReturn),
    compoundedReturn,
    compoundedBenchmarkReturn,
    benchmarkExcessReturn: compoundedReturn - compoundedBenchmarkReturn,
    maxDrawdown: curve.length ? computeMaxDrawdownFromCurve(curve) : 0,
    profitableWindowRatio: plan.length ? profitableWindows / plan.length : 0,
    totalTrades: testResults.reduce((sum, r) => sum + r.performance.trades, 0),
    ...summarizeExecutionMetrics(testResults)
  };
}

function summarizeFullSample(result) {
  return {
    totalReturn: result.metrics.totalReturn,
    maxDrawdown: result.metrics.maxDrawdown,
    profitFactor: result.performance.profitFactor ?? null,
    tradeCount: result.performance.trades,
    benchmarkExcessReturn: result.benchmark.outperformance,
    fillCount: result.metrics.fillCount,
    partialFillCount: result.metrics.partialFillCount,
    cancelledRemainderQuantity: result.metrics.cancelledRemainderQuantity,
    rejectionCount: result.metrics.rejectionCount,
    fees: result.metrics.feesPaid,
    spreadCost: result.metrics.spreadCost,
    slippageCost: result.metrics.slippageCost,
    totalTradingCost: result.metrics.totalTradingCost
  };
}

function runGenericParameterRobustnessRequest(request, modules, candles, points, evaluationPoints, oosWindowPlan, searchOptions) {
  const grid = request.candidateGrid.map((candidate) => ({
    candidateKey: candidate.key,
    familyId: request.strategyFamily,
    parameters: canonicalParameters(candidate.parameters),
    neighbors: [...candidate.neighbors].sort(),
    valid: true,
    isReference: request.referenceParameters.some((ref) => ref.candidateKey === candidate.key)
  })).sort((a, b) => a.candidateKey.localeCompare(b.candidateKey));
  const execConfigFor = (cost) => ({ market: request.market, initialCash: request.execution.initialCash, feeRate: cost.feeRate, orderQuantity: request.execution.orderQuantity, riskPolicy: request.execution.riskPolicy, fillModel: request.execution.fillModel, executionCosts: { spreadBps: request.execution.executionCosts?.spreadBps ?? 0, slippageBps: cost.slippageBps } });
  const runCandidate = (candidate, execConfig, oosWindowPlan) => {
    const factory = strategyFactoryFor(modules, candidate.familyId, candidate.parameters);
    const fullSampleResult = request.evaluation.mode !== "WALK_FORWARD_OOS_WINDOWS" ? modules.backtestEngine.runBacktest(points, factory, execConfig) : null;
    let oosResult = null;
    if (request.evaluation.mode === "WALK_FORWARD_OOS_WINDOWS" || request.evaluation.mode === "BOTH") {
      const plan = oosWindowPlan?.windows ?? [];
      if (plan.length > 0) {
        const testResults = plan.map((boundary) => runScoredOosBacktest(modules, evaluationPoints, boundary, factory, execConfig));
        const compoundedReturn = compoundedSequence(testResults.map((result) => result.metrics.totalReturn));
        const compoundedBenchmarkReturn = compoundedSequence(testResults.map((result) => result.benchmark.buyAndHoldReturn));
        let base = execConfig.initialCash;
        const curve = [];
        for (const result of testResults) {
          const windowInitial = result.metrics.initialEquity;
          for (const point of result.equityCurve) curve.push({ timestamp: point.timestamp, equity: base * (point.equity / windowInitial) });
          base *= (1 + result.metrics.totalReturn);
        }
        oosResult = { windowCount: plan.length, windowReturns: testResults.map((result) => result.metrics.totalReturn), compoundedReturn, compoundedBenchmarkReturn, benchmarkExcessReturn: compoundedReturn - compoundedBenchmarkReturn, maxDrawdown: curve.length ? computeMaxDrawdownFromCurve(curve) : 0, profitableWindowRatio: plan.length ? testResults.filter((result) => result.metrics.totalReturn > 0).length / plan.length : 0, totalTrades: testResults.reduce((sum, result) => sum + result.performance.trades, 0), ...summarizeExecutionMetrics(testResults) };
      }
    }
    return { fullSample: fullSampleResult ? summarizeFullSample(fullSampleResult) : null, oos: oosResult };
  };
  const prefersOos = request.evaluation.mode !== "FULL_SAMPLE";
  const selectedReturn = (candidate, condition = "BASE") => {
    const result = candidate.costResults[condition];
    return prefersOos ? (result.oos?.compoundedReturn ?? 0) : (result.fullSample?.totalReturn ?? 0);
  };
  const selectedBenchmarkExcess = (candidate) => prefersOos
    ? (candidate.costResults.BASE.oos?.benchmarkExcessReturn ?? 0)
    : (candidate.costResults.BASE.fullSample?.benchmarkExcessReturn ?? 0);
  const candidateResults = grid.map((candidate) => {
    const costResults = {};
    for (const cost of request.costConditions) costResults[cost.name] = runCandidate(candidate, execConfigFor(cost), oosWindowPlan);
    const base = costResults.BASE;
    const eligible = prefersOos
      ? (base.oos?.totalTrades ?? 0) >= request.minimumTrades
      : (base.fullSample?.tradeCount ?? 0) >= request.minimumTrades;
    return { ...candidate, status: "EVALUATED", eligible, costResults };
  });
  const byKey = new Map(candidateResults.map((candidate) => [candidate.candidateKey, candidate]));
  const baseReturn = (candidate) => selectedReturn(candidate);
  const benchmarkExcess = (candidate) => selectedBenchmarkExcess(candidate);
  const uniqueEdges = [];
  for (const candidate of grid) for (const neighbor of candidate.neighbors) if (candidate.candidateKey < neighbor) uniqueEdges.push([candidate.candidateKey, neighbor]);
  let signReversals = 0;
  for (const [leftKey, rightKey] of uniqueEdges) if ((baseReturn(byKey.get(leftKey)) > 0) !== (baseReturn(byKey.get(rightKey)) > 0)) signReversals += 1;
  const signReversalRatio = uniqueEdges.length ? signReversals / uniqueEdges.length : 0;
  const allReturns = candidateResults.map(baseReturn);
  const positiveRatioAll = allReturns.length ? allReturns.filter((value) => value > 0).length / allReturns.length : 0;
  const failures = [];
  const references = request.referenceParameters.map((ref) => {
    const referenceCandidate = byKey.get(ref.candidateKey);
    if (!referenceCandidate) {
      failures.push(`reference ${ref.source} (${ref.candidateKey}) could not be evaluated`);
      return { source: ref.source, familyId: request.strategyFamily, candidateKey: ref.candidateKey, parameters: canonicalParameters(ref.parameters), assessment: "INVALID" };
    }
    const neighbors = referenceCandidate.neighbors.map((key) => byKey.get(key)).filter(Boolean);
    const referenceReturn = baseReturn(referenceCandidate);
    const matchingDirectionRatio = neighbors.length ? neighbors.filter((candidate) => (baseReturn(candidate) > 0) === (referenceReturn > 0)).length / neighbors.length : 0;
    const benchmarkOutperformRatio = neighbors.length ? neighbors.filter((candidate) => benchmarkExcess(candidate) > 0).length / neighbors.length : 0;
    let assessment;
    if (signReversalRatio >= 0.5) assessment = "UNSTABLE";
    else if (referenceReturn <= 0) assessment = "FLAT_WEAK";
    else if (matchingDirectionRatio >= 0.75 && benchmarkOutperformRatio >= 0.5) assessment = "BROAD_PLATEAU";
    else if (matchingDirectionRatio >= 0.5) assessment = "NARROW_PLATEAU";
    else assessment = "ISOLATED_PEAK";
    return { source: ref.source, familyId: request.strategyFamily, candidateKey: ref.candidateKey, parameters: canonicalParameters(ref.parameters), referenceReturn, immediateNeighborCount: neighbors.length, immediateNeighborPositiveRatio: matchingDirectionRatio, immediateNeighborBenchmarkOutperformRatio: benchmarkOutperformRatio, allCandidatePositiveRatio: positiveRatioAll, signReversalRatio, assessment };
  });
  const validReturns = [...allReturns].sort((a, b) => a - b);
  const median = validReturns.length ? (validReturns.length % 2 === 1 ? validReturns[(validReturns.length - 1) / 2] : (validReturns[validReturns.length / 2 - 1] + validReturns[validReturns.length / 2]) / 2) : 0;
  const q1 = validReturns.length ? validReturns[Math.floor((validReturns.length - 1) * 0.25)] : 0;
  const q3 = validReturns.length ? validReturns[Math.floor((validReturns.length - 1) * 0.75)] : 0;
  const survivorsByCondition = Object.fromEntries(REQUIRED_COST_CONDITIONS.map((name) => [name, candidateResults.filter((candidate) => selectedReturn(candidate, name) > 0).length]));
  const aggregate = { candidateCount: grid.length, validCandidateCount: grid.length, invalidCandidateCount: 0, positiveRatio: positiveRatioAll, medianReturn: median, returnIqr: q3 - q1, worstReturn: validReturns[0] ?? 0, bestReturn: validReturns.at(-1) ?? 0, costSurvivorCounts: survivorsByCondition };
  const warnings = [];
  if (references.some((reference) => reference.assessment === "ISOLATED_PEAK")) warnings.push("REFERENCE_ISOLATED_PEAK");
  if (references.some((reference) => reference.assessment === "UNSTABLE")) warnings.push("UNSTABLE_LOCAL_SURFACE");
  if (survivorsByCondition.SEVERE < survivorsByCondition.BASE * 0.5) warnings.push("SEVERE_COST_COLLAPSE_MAJORITY");
  const executionCostBasis = buildExecutionCostBasis(request);
  const executionFillContract = buildExecutionFillContract(request);
  const result = { schemaVersion: 1, requestId: request.id, status: failures.length === 0 ? "PASS" : "FAIL", researchConclusion: PARAMETER_ROBUSTNESS_EXPLORATION_CONCLUSION, promotionEligible: false, strategyFamily: request.strategyFamily, dataset: { market: request.market, candleCount: candles.length, datasetContentSha256: modules.researchDataset.calculateCandleSha256(candles) }, oosWindowPlan, referenceParameters: request.referenceParameters, candidateGrid: request.candidateGrid, costConditions: request.costConditions, executionCostBasis, executionFillContract, references, candidates: candidateResults, aggregate, warnings, failures };
  const matrix = oosWindowPlan && candidateResults.length === grid.length && candidateResults.every((candidate) => candidate.status === "EVALUATED" && Array.isArray(candidate.costResults.BASE?.oos?.windowReturns))
    ? buildCandidateOosReturnMatrix(grid.map((candidate) => ({ candidateId: candidate.candidateKey, returns: byKey.get(candidate.candidateKey).costResults.BASE.oos.windowReturns })), oosWindowPlan.windows.map((window) => window.index), grid.length)
    : null;
  result.searchAdjustment = buildSearchAdjustment({ matrix, currentDeclaredLookCount: grid.length, runStatus: result.status, pboModule: modules.searchAdjustedEvidence, ...searchOptions });
  result.hashes = { requestSha256: canonicalHash(request), datasetContentSha256: result.dataset.datasetContentSha256, referenceParametersSha256: canonicalHash(request.referenceParameters), neighborhoodGridSha256: canonicalHash(request.candidateGrid), candidateResultsSha256: canonicalHash(candidateResults), aggregateResultSha256: canonicalHash(aggregate), referencesSha256: canonicalHash(references), executionCostBasisSha256: canonicalHash(executionCostBasis), executionFillContractSha256: canonicalHash(executionFillContract), oosWindowPlanSha256: oosWindowPlan ? canonicalHash(oosWindowPlan) : null, searchAdjustmentSha256: canonicalHash(result.searchAdjustment) };
  return result;
}

function runParameterRobustnessRequest(request, options = {}) {
  const repositoryRoot = options.repositoryRoot || path.resolve(__dirname, "..", "..");
  const modules = loadProductionModules(repositoryRoot);

  const requestErrors = validateRequest(request, modules);
  if (requestErrors.length > 0) {
    return { schemaVersion: 1, requestId: request && request.id, status: "FAIL", researchConclusion: PARAMETER_ROBUSTNESS_EXPLORATION_CONCLUSION, promotionEligible: false, oosWindowPlan: null, references: [], candidates: [], aggregate: null, warnings: [], failures: requestErrors, hashes: null };
  }

  const candles = request.candles;
  const points = modules.researchDataset.candlesToBacktestPoints(candles);
  const usesOosWindows = request.evaluation.mode === "WALK_FORWARD_OOS_WINDOWS" || request.evaluation.mode === "BOTH";
  const oosWindowPlan = usesOosWindows ? buildParameterRobustnessOosWindowPlan(points, request.evaluation.oosWindows) : null;
  const evaluationPoints = oosWindowPlan ? points.slice(0, oosWindowPlan.evaluationCandleCount) : points;
  const searchOptions = {
    priorDeclaredLookCount: options.priorDeclaredLookCount ?? 0,
    priorLookCountFallbackRows: options.priorLookCountFallbackRows ?? 0,
    verifiedFamilywiseLookCounts: getVerifiedFamilywiseLookCounts(options)
  };
  if (isGenericFamilyRequest(request)) {
    // The explicit candidate graph is fully validated above. Reserve its looks
    // before the first BacktestEngine call so an interrupted run remains counted.
    options.onSearchStart?.();
    return runGenericParameterRobustnessRequest(request, modules, candles, points, evaluationPoints, oosWindowPlan, searchOptions);
  }
  const trainingBound = request.evaluation.mode === "FULL_SAMPLE" ? candles.length : request.evaluation.oosWindows.trainingCandles;
  const grid = buildCandidateGrid(request.referenceParameters, request.neighborhood, trainingBound);
  const validCandidates = grid.filter((c) => c.valid);
  if (validCandidates.length === 0) {
    return { schemaVersion: 1, requestId: request.id, status: "FAIL", researchConclusion: PARAMETER_ROBUSTNESS_EXPLORATION_CONCLUSION, promotionEligible: false, oosWindowPlan, references: [], candidates: grid, aggregate: null, warnings: [], failures: ["no valid candidate could be constructed from the declared neighborhood"], hashes: null };
  }

  // The request and generated grid are valid; reserve before evaluating a candidate.
  options.onSearchStart?.();

  const execConfigFor = (cost) => ({ market: request.market, initialCash: request.execution.initialCash, feeRate: cost.feeRate, orderQuantity: request.execution.orderQuantity, riskPolicy: request.execution.riskPolicy, fillModel: request.execution.fillModel, executionCosts: { spreadBps: request.execution.executionCosts?.spreadBps ?? 0, slippageBps: cost.slippageBps } });

  const failures = [];
  const prefersOos = request.evaluation.mode !== "FULL_SAMPLE";
  const selectedReturn = (candidate, condition = "BASE") => {
    const result = candidate.costResults[condition];
    return prefersOos ? (result.oos?.compoundedReturn ?? 0) : (result.fullSample?.totalReturn ?? 0);
  };
  const selectedBenchmarkExcess = (candidate) => prefersOos
    ? (candidate.costResults.BASE.oos?.benchmarkExcessReturn ?? 0)
    : (candidate.costResults.BASE.fullSample?.benchmarkExcessReturn ?? 0);
  const candidateResults = grid.map((candidate) => {
    if (!candidate.valid) return { ...candidate, status: "INVALID_CANDIDATE" };

    const costResults = {};
    for (const cost of request.costConditions) {
      const execConfig = execConfigFor(cost);
      const fullSampleResult = request.evaluation.mode !== "WALK_FORWARD_OOS_WINDOWS" ? runFullSample(modules, points, candidate, execConfig) : null;
      const oosResult = (request.evaluation.mode === "WALK_FORWARD_OOS_WINDOWS" || request.evaluation.mode === "BOTH") ? runOosFixed(modules, evaluationPoints, candidate, execConfig, oosWindowPlan) : null;
      costResults[cost.name] = {
        fullSample: fullSampleResult ? summarizeFullSample(fullSampleResult) : null,
        oos: oosResult
      };
    }

    const eligible = prefersOos
      ? (costResults.BASE.oos?.totalTrades ?? 0) >= request.minimumTrades
      : (costResults.BASE.fullSample?.tradeCount ?? 0) >= request.minimumTrades;

    return { ...candidate, status: "EVALUATED", eligible, costResults };
  });

  const references = request.referenceParameters.map((ref) => {
    const referenceCandidate = candidateResults.find((c) => c.shortWindow === ref.shortWindow && c.longWindow === ref.longWindow);
    if (!referenceCandidate || referenceCandidate.status !== "EVALUATED") {
      failures.push(`reference ${ref.source} (${ref.shortWindow}/${ref.longWindow}) could not be evaluated`);
      return { source: ref.source, shortWindow: ref.shortWindow, longWindow: ref.longWindow, assessment: "INVALID" };
    }
    const immediateNeighbors = findImmediateNeighbors(validCandidates, ref, request.neighborhood).filter((n) => candidateResults.find((c) => c.shortWindow === n.shortWindow && c.longWindow === n.longWindow)?.status === "EVALUATED");
    const referenceReturn = selectedReturn(referenceCandidate);

    const neighborReturns = immediateNeighbors.map((n) => {
      const nc = candidateResults.find((c) => c.shortWindow === n.shortWindow && c.longWindow === n.longWindow);
      return selectedReturn(nc);
    });
    const neighborBenchmarkExcess = immediateNeighbors.map((n) => {
      const nc = candidateResults.find((c) => c.shortWindow === n.shortWindow && c.longWindow === n.longWindow);
      return selectedBenchmarkExcess(nc);
    });
    const matchingDirectionRatio = neighborReturns.length ? neighborReturns.filter((r) => (r > 0) === (referenceReturn > 0)).length / neighborReturns.length : 0;
    const benchmarkOutperformRatio = neighborBenchmarkExcess.length ? neighborBenchmarkExcess.filter((r) => r > 0).length / neighborBenchmarkExcess.length : 0;
    const allValidReturns = validCandidates.map((c) => {
      const cc = candidateResults.find((x) => x.shortWindow === c.shortWindow && x.longWindow === c.longWindow);
      return selectedReturn(cc);
    });
    const positiveRatioAll = allValidReturns.filter((r) => r > 0).length / allValidReturns.length;

    const sortedShort = [...new Set(request.neighborhood.shortOffsets)].sort((a, b) => a - b);
    const sortedLong = [...new Set(request.neighborhood.longOffsets)].sort((a, b) => a - b);
    let signReversals = 0;
    let adjacentPairs = 0;
    for (const candidate of validCandidates) {
      const cc = candidateResults.find((c) => c.shortWindow === candidate.shortWindow && c.longWindow === candidate.longWindow);
      const cReturn = selectedReturn(cc);
      const shortIdx = sortedShort.indexOf(candidate.shortWindow - ref.shortWindow);
      const longIdx = sortedLong.indexOf(candidate.longWindow - ref.longWindow);
      for (const [ds, dl] of [[1, 0], [0, 1]]) {
        const neighborShortOffsetValue = sortedShort[shortIdx + ds];
        const neighborLongOffsetValue = sortedLong[longIdx + dl];
        if (neighborShortOffsetValue === undefined || neighborLongOffsetValue === undefined) continue;
        const neighborCandidate = validCandidates.find((c) => c.shortWindow === ref.shortWindow + neighborShortOffsetValue && c.longWindow === ref.longWindow + neighborLongOffsetValue);
        if (!neighborCandidate) continue;
        const nc = candidateResults.find((c) => c.shortWindow === neighborCandidate.shortWindow && c.longWindow === neighborCandidate.longWindow);
        const nReturn = selectedReturn(nc);
        adjacentPairs += 1;
        if ((cReturn > 0) !== (nReturn > 0)) signReversals += 1;
      }
    }
    const signReversalRatio = adjacentPairs ? signReversals / adjacentPairs : 0;

    let assessment;
    if (signReversalRatio >= 0.5) assessment = "UNSTABLE";
    else if (referenceReturn <= 0) assessment = "FLAT_WEAK";
    else if (matchingDirectionRatio >= 0.75 && benchmarkOutperformRatio >= 0.5) assessment = "BROAD_PLATEAU";
    else if (matchingDirectionRatio >= 0.5) assessment = "NARROW_PLATEAU";
    else assessment = "ISOLATED_PEAK";

    return {
      source: ref.source, shortWindow: ref.shortWindow, longWindow: ref.longWindow,
      referenceReturn, immediateNeighborCount: immediateNeighbors.length,
      immediateNeighborPositiveRatio: matchingDirectionRatio, immediateNeighborBenchmarkOutperformRatio: benchmarkOutperformRatio,
      allCandidatePositiveRatio: positiveRatioAll, signReversalRatio, assessment
    };
  });

  const overallStatus = failures.length === 0 ? "PASS" : "FAIL";

  const validReturns = validCandidates.map((c) => {
    const cc = candidateResults.find((x) => x.shortWindow === c.shortWindow && x.longWindow === c.longWindow);
    return selectedReturn(cc);
  }).sort((a, b) => a - b);
  const median = validReturns.length ? (validReturns.length % 2 === 1 ? validReturns[(validReturns.length - 1) / 2] : (validReturns[validReturns.length / 2 - 1] + validReturns[validReturns.length / 2]) / 2) : 0;
  const q1 = validReturns.length ? validReturns[Math.floor((validReturns.length - 1) * 0.25)] : 0;
  const q3 = validReturns.length ? validReturns[Math.floor((validReturns.length - 1) * 0.75)] : 0;

  const survivorsByCondition = Object.fromEntries(REQUIRED_COST_CONDITIONS.map((name) => [name, validCandidates.filter((c) => {
    const cc = candidateResults.find((x) => x.shortWindow === c.shortWindow && x.longWindow === c.longWindow);
    const value = selectedReturn(cc, name);
    return value > 0;
  }).length]));

  const aggregate = {
    candidateCount: grid.length,
    validCandidateCount: validCandidates.length,
    invalidCandidateCount: grid.length - validCandidates.length,
    positiveRatio: validReturns.length ? validReturns.filter((r) => r > 0).length / validReturns.length : 0,
    medianReturn: median,
    returnIqr: q3 - q1,
    worstReturn: validReturns.length ? validReturns[0] : 0,
    bestReturn: validReturns.length ? validReturns[validReturns.length - 1] : 0,
    costSurvivorCounts: survivorsByCondition
  };

  const warnings = [];
  if (references.some((r) => r.assessment === "ISOLATED_PEAK")) warnings.push("REFERENCE_ISOLATED_PEAK");
  if (references.some((r) => r.assessment === "UNSTABLE")) warnings.push("UNSTABLE_LOCAL_SURFACE");
  if (survivorsByCondition.SEVERE < survivorsByCondition.BASE * 0.5) warnings.push("SEVERE_COST_COLLAPSE_MAJORITY");

  const executionCostBasis = buildExecutionCostBasis(request);
  const executionFillContract = buildExecutionFillContract(request);
  const result = {
    schemaVersion: 1,
    requestId: request.id,
    status: overallStatus,
    researchConclusion: PARAMETER_ROBUSTNESS_EXPLORATION_CONCLUSION,
    promotionEligible: false,
    dataset: { market: request.market, candleCount: candles.length, datasetContentSha256: modules.researchDataset.calculateCandleSha256(candles) },
    oosWindowPlan,
    referenceParameters: request.referenceParameters,
    neighborhood: request.neighborhood,
    costConditions: request.costConditions,
    executionCostBasis,
    executionFillContract,
    references,
    candidates: candidateResults,
    aggregate,
    warnings,
    failures
  };
  const matrix = oosWindowPlan && candidateResults.length === grid.length
    && candidateResults.every((candidate) => candidate.status === "EVALUATED" && Array.isArray(candidate.costResults.BASE?.oos?.windowReturns))
    ? buildCandidateOosReturnMatrix(candidateResults.map((candidate) => ({
      candidateId: `${candidate.shortWindow}/${candidate.longWindow}`,
      returns: candidate.costResults.BASE.oos.windowReturns
    })), oosWindowPlan.windows.map((window) => window.index), grid.length)
    : null;
  result.searchAdjustment = buildSearchAdjustment({
    matrix,
    currentDeclaredLookCount: grid.length,
    runStatus: result.status,
    pboModule: modules.searchAdjustedEvidence,
    ...searchOptions
  });
  result.hashes = {
    requestSha256: canonicalHash(request),
    datasetContentSha256: result.dataset.datasetContentSha256,
    referenceParametersSha256: canonicalHash(request.referenceParameters),
    neighborhoodGridSha256: canonicalHash(grid.map((c) => ({ shortWindow: c.shortWindow, longWindow: c.longWindow, valid: c.valid }))),
    candidateResultsSha256: canonicalHash(candidateResults),
    aggregateResultSha256: canonicalHash(aggregate),
    referencesSha256: canonicalHash(references),
    executionCostBasisSha256: canonicalHash(executionCostBasis),
    executionFillContractSha256: canonicalHash(executionFillContract),
    oosWindowPlanSha256: oosWindowPlan ? canonicalHash(oosWindowPlan) : null,
    searchAdjustmentSha256: canonicalHash(result.searchAdjustment)
  };
  return result;
}

module.exports = { runParameterRobustnessRequest, validateRequest, buildCandidateGrid, findImmediateNeighbors };
