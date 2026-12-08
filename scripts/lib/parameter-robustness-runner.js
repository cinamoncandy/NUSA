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
const { buildWindowPlan, compoundedSequence, computeMaxDrawdownFromCurve, buildGauntletAssessment } = require("./walk-forward-runner.js");
const { validateGauntletPolicy, buildProtectedWindowPlan, classifyRegime, appendLedgerRecord } = require("./walk-forward-gauntlet.js");

function loadProductionModules(repositoryRoot) {
  const distRoot = path.join(repositoryRoot, "dist", "apps", "desktop", "src");
  return {
    researchDataset: require(path.join(distRoot, "cloud", "researchDataset.js")),
    backtestEngine: require(path.join(distRoot, "strategy", "backtestEngine.js")),
    strategyEngine: require(path.join(distRoot, "strategy", "strategyEngine.js"))
  };
}

const REQUIRED_COST_CONDITIONS = ["BASE", "MODERATE", "SEVERE"];

function isPositiveInteger(value) { return Number.isInteger(value) && value > 0; }
function isNonNegativeInteger(value) { return Number.isInteger(value) && value >= 0; }
function isFiniteNonNegative(value) { return typeof value === "number" && Number.isFinite(value) && value >= 0; }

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
  throw new Error(`unsupported parameter robustness strategy family: ${familyId}`);
}
function validateGenericCandidateGrid(request, modules) {
  const errors = [];
  if (!["sma-crossover", "rsi-mean-reversion", "donchian-breakout"].includes(request.strategyFamily)) errors.push(`unsupported strategyFamily: ${request.strategyFamily}`);
  if (!Array.isArray(request.candidateGrid) || request.candidateGrid.length === 0) {
    errors.push("request.candidateGrid must be a non-empty precommitted array");
    return errors;
  }
  const keys = new Set();
  const candidates = new Map();
  for (const candidate of request.candidateGrid) {
    const key = typeof candidate?.key === "string" ? candidate.key.trim() : "";
    if (!key) { errors.push("candidateGrid entry requires a key"); continue; }
    if (keys.has(key)) errors.push(`candidateGrid contains duplicate key: ${key}`);
    keys.add(key);
    let parameters;
    try { parameters = canonicalParameters(candidate.parameters); strategyFactoryFor(modules, request.strategyFamily, parameters)(); }
    catch (error) { errors.push(`candidateGrid ${key} is invalid: ${error instanceof Error ? error.message : String(error)}`); continue; }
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

  const hasGauntlet = request.gauntlet !== undefined;
  const reserve = request.gauntlet?.untouchedOosCandles;
  const reserveValid = !hasGauntlet || (Number.isSafeInteger(reserve) && reserve > 0);
  if (!Array.isArray(request.candles) || request.candles.length === 0) {
    errors.push("request.candles must be a non-empty array");
  } else if (reserveValid) {
    // Do not inspect candle rows until the Gauntlet's OOS boundary is valid.
    const reserved = hasGauntlet ? reserve : 0;
    const evaluationCandles = request.candles.slice(0, Math.max(0, request.candles.length - reserved));
    try { modules.researchDataset.validateResearchCandles(evaluationCandles, { allowMissing: false }); }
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

  const evaluation = request.evaluation ?? {};
  if (!["FULL_SAMPLE", "WALK_FORWARD_OOS_WINDOWS", "BOTH"].includes(evaluation.mode)) errors.push(`evaluation.mode must be one of FULL_SAMPLE, WALK_FORWARD_OOS_WINDOWS, BOTH (got ${evaluation.mode})`);
  if (evaluation.mode === "WALK_FORWARD_OOS_WINDOWS" || evaluation.mode === "BOTH") {
    const windows = evaluation.oosWindows ?? {};
    if (!isPositiveInteger(windows.trainingCandles)) errors.push("evaluation.oosWindows.trainingCandles must be a positive integer");
    if (!isPositiveInteger(windows.testCandles)) errors.push("evaluation.oosWindows.testCandles must be a positive integer");
    if (!isPositiveInteger(windows.stepCandles)) errors.push("evaluation.oosWindows.stepCandles must be a positive integer");
    if (isPositiveInteger(windows.stepCandles) && isPositiveInteger(windows.testCandles) && windows.stepCandles < windows.testCandles) errors.push("evaluation.oosWindows.stepCandles must not be smaller than testCandles");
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
    }
    const byName = Object.fromEntries(costConditions.map((c) => [c?.name, c]));
    if (byName.BASE && byName.MODERATE && (byName.MODERATE.feeRate < byName.BASE.feeRate || byName.MODERATE.slippageBps < byName.BASE.slippageBps)) errors.push("costConditions.MODERATE must not be less stressful than BASE");
    if (byName.MODERATE && byName.SEVERE && (byName.SEVERE.feeRate < byName.MODERATE.feeRate || byName.SEVERE.slippageBps < byName.MODERATE.slippageBps)) errors.push("costConditions.SEVERE must not be less stressful than MODERATE");
  }

  if (request.gauntlet !== undefined) {
    if (!isGenericFamilyRequest(request)) errors.push("Gauntlet mode requires the precommitted generic candidateGrid");
    if (evaluation.mode !== "WALK_FORWARD_OOS_WINDOWS") errors.push("Gauntlet mode requires WALK_FORWARD_OOS_WINDOWS so no full-sample result can inspect the reserved tail");
    const base = Array.isArray(costConditions) ? costConditions.find((condition) => condition.name === "BASE") : null;
    const policyErrors = validateGauntletPolicy(request.gauntlet, request.candidateGrid?.length ?? 0, {
      feeRate: base?.feeRate,
      executionCosts: { spreadBps: execution.executionCosts?.spreadBps ?? 0, slippageBps: base?.slippageBps ?? 0 }
    }, { testCandles: evaluation.oosWindows?.testCandles });
    errors.push(...policyErrors);
    if (policyErrors.length === 0 && Number.isSafeInteger(request.candles?.length)) {
      try {
        if (buildProtectedWindowPlan(request.candles.length, { ...evaluation.oosWindows, validationCandles: 0 }, request.gauntlet).length === 0) errors.push("Gauntlet policy and OOS window sizes produce no complete protected window");
      } catch (error) { errors.push(`Gauntlet protected window plan invalid: ${error instanceof Error ? error.message : String(error)}`); }
    }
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

function runScoredOosBacktest(modules, points, boundary, factory, execConfig) {
  return modules.backtestEngine.runBacktest(
    points.slice(boundary.testStartIndex, boundary.testEndIndex + 1),
    factory,
    { ...execConfig, warmupPoints: points.slice(0, boundary.testStartIndex) }
  );
}

function runOosFixed(modules, points, param, execConfig, oosWindows) {
  const plan = buildWindowPlan(points.map((p) => ({ market: execConfig.market, interval: "1m", openTime: p.timestamp - 1, closeTime: p.timestamp, open: p.close, high: p.close, low: p.close, close: p.close, volume: 1 })), { trainingCandles: oosWindows.trainingCandles, validationCandles: 0, testCandles: oosWindows.testCandles, stepCandles: oosWindows.stepCandles });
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
  return { windowCount: plan.length, compoundedReturn, compoundedBenchmarkReturn, benchmarkExcessReturn: compoundedReturn - compoundedBenchmarkReturn, maxDrawdown: curve.length ? computeMaxDrawdownFromCurve(curve) : 0, profitableWindowRatio: plan.length ? profitableWindows / plan.length : 0, totalTrades: testResults.reduce((sum, r) => sum + r.performance.trades, 0) };
}

function summarizeFullSample(result) {
  return { totalReturn: result.metrics.totalReturn, maxDrawdown: result.metrics.maxDrawdown, profitFactor: result.performance.profitFactor ?? null, tradeCount: result.performance.trades, benchmarkExcessReturn: result.benchmark.outperformance };
}

class ParameterRobustnessTrialExecutionError extends Error {
  constructor(failedPayload, records, persistedCount) {
    super("CANDIDATE_EXECUTION_FAILED");
    this.name = "ParameterRobustnessTrialExecutionError";
    this.failedPayload = failedPayload;
    this.trialRecords = records;
    this.persistedCount = persistedCount;
  }
}

function buildParameterRobustnessTrialFailureResult(request, candles, datasetContentSha256, requestSha256, foldPlan, error) {
  const trialRecords = error.trialRecords;
  const tailHash = trialRecords.at(-1)?.hash ?? "0".repeat(64);
  const trialLedger = { records: trialRecords, recordCount: trialRecords.length, tailHash };
  const attemptedCandidateCount = new Set(trialRecords.map((record) => record.payload.candidateKey)).size;
  const gauntlet = {
    stage: "EXPLORATION",
    completionStatus: "P1_CORE_INCOMPLETE",
    decisionAuthority: "NONE",
    declaredLookCount: request.gauntlet.declaredLookCount,
    actualLookCount: attemptedCandidateCount,
    candidateFoldEvaluationCount: trialRecords.length,
    actualTrialCount: trialRecords.length,
    totalBacktestRunCount: trialRecords.length,
    costConditionNames: request.costConditions.map((condition) => condition.name),
    trialLedger,
    trialLedgerPersistence: {
      status: error.persistedCount === trialRecords.length ? "ACKNOWLEDGED" : "PENDING",
      acknowledgedRecordCount: error.persistedCount
    },
    blockers: [
      "CANDIDATE_TRIAL_FAILED",
      "P1_CORE_INCOMPLETE: the candidate grid was not fully evaluated",
      ...(error.persistedCount === trialRecords.length ? [] : ["PARAMETER_ROBUSTNESS_LEDGER_PERSISTENCE_PENDING: the caller did not confirm durable append of every attempted trial"])
    ]
  };
  const result = {
    schemaVersion: 1,
    requestId: request.id,
    status: "FAIL",
    failureKind: "CANDIDATE_TRIAL_FAILED",
    stage: "EXPLORATION",
    promotionDecision: "NOT_ELIGIBLE",
    strategyFamily: request.strategyFamily,
    dataset: { market: request.market, candleCount: candles.length, datasetContentSha256 },
    references: [],
    candidates: [],
    aggregate: null,
    warnings: [],
    failures: ["candidate execution failed; see the sanitized failed-trial ledger record"],
    failedTrial: error.failedPayload,
    windowPlan: {
      ...request.evaluation.oosWindows,
      purgeCandles: request.gauntlet.purgeCandles,
      embargoCandles: request.gauntlet.embargoCandles,
      untouchedOosCandles: request.gauntlet.untouchedOosCandles,
      foldCount: foldPlan.length,
      folds: foldPlan
    },
    untouchedOos: { startIndex: candles.length, candleCount: request.gauntlet.untouchedOosCandles, accessed: false },
    gauntlet
  };
  result.hashes = {
    requestSha256,
    datasetContentSha256,
    foldPlanSha256: canonicalHash(foldPlan),
    gauntletResultSha256: canonicalHash(gauntlet),
    trialLedgerSha256: canonicalHash(trialLedger)
  };
  return result;
}

function runGenericParameterRobustnessRequest(request, modules, candles, points, options = {}) {
  const grid = request.candidateGrid.map((candidate) => ({
    candidateKey: candidate.key,
    familyId: request.strategyFamily,
    parameters: canonicalParameters(candidate.parameters),
    neighbors: [...candidate.neighbors].sort(),
    valid: true,
    isReference: request.referenceParameters.some((ref) => ref.candidateKey === candidate.key)
  })).sort((a, b) => a.candidateKey.localeCompare(b.candidateKey));
  const execConfigFor = (cost) => ({ market: request.market, initialCash: request.execution.initialCash, feeRate: cost.feeRate, orderQuantity: request.execution.orderQuantity, riskPolicy: request.execution.riskPolicy, executionCosts: { spreadBps: request.execution.executionCosts?.spreadBps ?? 0, slippageBps: cost.slippageBps } });
  const protectedPlan = request.gauntlet
    ? buildProtectedWindowPlan(points.length + request.gauntlet.untouchedOosCandles, { ...request.evaluation.oosWindows, validationCandles: 0 }, request.gauntlet).map((boundary) => ({
      ...boundary,
      trainingStartTime: points[boundary.trainingStartIndex].timestamp,
      trainingEndTime: points[boundary.trainingEndIndex].timestamp,
      validationStartTime: null,
      validationEndTime: null,
      testStartTime: points[boundary.testStartIndex].timestamp,
      testEndTime: points[boundary.testEndIndex].timestamp
    }))
    : null;
  const datasetContentSha256 = modules.researchDataset.calculateCandleSha256(candles);
  const requestSha256 = request.gauntlet
    ? canonicalHash({ ...request, candles: { evaluatedCount: candles.length, evaluatedSha256: datasetContentSha256, reservedOosCount: request.gauntlet.untouchedOosCandles } })
    : null;
  const trialState = { records: [], persistedCount: 0 };
  const runTrial = (candidate, costCondition, boundary, run) => {
    if (!request.gauntlet) return run();
    const attemptIndex = trialState.records.length + 1;
    const basePayload = {
      recordType: "GAUNTLET_PARAMETER_ROBUSTNESS_TRIAL",
      requestId: request.id,
      requestSha256,
      datasetContentSha256,
      attemptIndex,
      stage: "OOS",
      foldIndex: boundary.index,
      candidateKey: candidate.candidateKey,
      costCondition
    };
    const record = (payload) => {
      trialState.records = appendLedgerRecord(trialState.records, payload);
      const persisted = options.onTrialRecord?.(payload);
      if (persisted?.status === "PASS") trialState.persistedCount += 1;
    };
    let value;
    try {
      value = run();
    } catch {
      const failedPayload = { ...basePayload, outcome: "FAILED", failureCode: "CANDIDATE_EXECUTION_FAILED" };
      record(failedPayload);
      throw new ParameterRobustnessTrialExecutionError(failedPayload, trialState.records, trialState.persistedCount);
    }
    record({ ...basePayload, outcome: "SUCCEEDED" });
    return value;
  };
  const runCandidate = (candidate, execConfig, oosWindows, costCondition) => {
    const factory = strategyFactoryFor(modules, candidate.familyId, candidate.parameters);
    const fullSampleResult = request.evaluation.mode !== "WALK_FORWARD_OOS_WINDOWS" ? modules.backtestEngine.runBacktest(points, factory, execConfig) : null;
    let oosResult = null;
    let foldResults = null;
    if (request.evaluation.mode === "WALK_FORWARD_OOS_WINDOWS" || request.evaluation.mode === "BOTH") {
      const plan = protectedPlan ?? buildWindowPlan(points.map((p) => ({ market: execConfig.market, interval: "1m", openTime: p.timestamp - 1, closeTime: p.timestamp, open: p.close, high: p.close, low: p.close, close: p.close, volume: 1 })), { trainingCandles: oosWindows.trainingCandles, validationCandles: 0, testCandles: oosWindows.testCandles, stepCandles: oosWindows.stepCandles });
      if (plan.length > 0) {
        const testResults = plan.map((boundary) => runTrial(candidate, costCondition, boundary, () => runScoredOosBacktest(modules, points, boundary, factory, execConfig)));
        foldResults = testResults;
        const compoundedReturn = compoundedSequence(testResults.map((result) => result.metrics.totalReturn));
        const compoundedBenchmarkReturn = compoundedSequence(testResults.map((result) => result.benchmark.buyAndHoldReturn));
        let base = execConfig.initialCash;
        const curve = [];
        for (const result of testResults) {
          const windowInitial = result.metrics.initialEquity;
          for (const point of result.equityCurve) curve.push({ timestamp: point.timestamp, equity: base * (point.equity / windowInitial) });
          base *= (1 + result.metrics.totalReturn);
        }
        oosResult = { windowCount: plan.length, compoundedReturn, compoundedBenchmarkReturn, benchmarkExcessReturn: compoundedReturn - compoundedBenchmarkReturn, maxDrawdown: curve.length ? computeMaxDrawdownFromCurve(curve) : 0, profitableWindowRatio: plan.length ? testResults.filter((result) => result.metrics.totalReturn > 0).length / plan.length : 0, totalTrades: testResults.reduce((sum, result) => sum + result.performance.trades, 0), ...(request.gauntlet ? { foldReturns: testResults.map((result) => result.metrics.totalReturn), foldBenchmarkReturns: testResults.map((result) => result.benchmark.buyAndHoldReturn) } : {}) };
      }
    }
    return { fullSample: fullSampleResult ? summarizeFullSample(fullSampleResult) : null, oos: oosResult, foldResults };
  };
  const prefersOos = request.evaluation.mode !== "FULL_SAMPLE";
  const selectedReturn = (candidate, condition = "BASE") => {
    const result = candidate.costResults[condition];
    return prefersOos ? (result.oos?.compoundedReturn ?? 0) : (result.fullSample?.totalReturn ?? 0);
  };
  const selectedBenchmarkExcess = (candidate) => prefersOos
    ? (candidate.costResults.BASE.oos?.benchmarkExcessReturn ?? 0)
    : (candidate.costResults.BASE.fullSample?.benchmarkExcessReturn ?? 0);
  let candidateResults;
  try {
    candidateResults = grid.map((candidate) => {
      const costResults = {};
      let baseFoldResults = null;
      for (const cost of request.costConditions) {
        const run = runCandidate(candidate, execConfigFor(cost), request.evaluation.oosWindows, cost.name);
        if (cost.name === "BASE") baseFoldResults = run.foldResults;
        costResults[cost.name] = { fullSample: run.fullSample, oos: run.oos };
      }
      const base = costResults.BASE;
      const eligible = prefersOos
        ? (base.oos?.totalTrades ?? 0) >= request.minimumTrades
        : (base.fullSample?.tradeCount ?? 0) >= request.minimumTrades;
      return { ...candidate, status: "EVALUATED", eligible, costResults, ...(request.gauntlet ? { _baseFoldResults: baseFoldResults } : {}) };
    });
  } catch (error) {
    if (request.gauntlet && error instanceof ParameterRobustnessTrialExecutionError) {
      return buildParameterRobustnessTrialFailureResult(request, candles, datasetContentSha256, requestSha256, protectedPlan, error);
    }
    throw error;
  }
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
  const publicCandidateResults = candidateResults.map(({ _baseFoldResults, ...candidate }) => candidate);
  let gauntletAssessment = null;
  const foldPlan = request.gauntlet ? protectedPlan.map((boundary) => ({ ...boundary })) : null;
  if (request.gauntlet) {
    const outcomes = new Map(candidateResults.map((candidate) => [candidate.candidateKey, candidate._baseFoldResults]));
    const baselineResults = candidateResults[0]._baseFoldResults;
    const buyAndHold = baselineResults.map((result) => result.benchmark.buyAndHoldReturn);
    const regimes = protectedPlan.map((boundary) => classifyRegime(
      points.slice(boundary.testStartIndex, boundary.testEndIndex + 1),
      request.gauntlet.regimeLookbackCandles,
      request.gauntlet.regimeThreshold
    ));
    gauntletAssessment = buildGauntletAssessment(grid, outcomes, {
      cash: baselineResults.map(() => 0),
      buyAndHold,
      equalWeightBasket: buyAndHold
    }, regimes, request.gauntlet, request.execution.initialCash, {
      trialRecords: trialState.records,
      additionalBlockers: trialState.persistedCount === trialState.records.length
        ? []
        : ["PARAMETER_ROBUSTNESS_LEDGER_PERSISTENCE_PENDING: the caller did not confirm durable append of every attempted trial"]
    });
    gauntletAssessment.totalBacktestRunCount = trialState.records.length;
    gauntletAssessment.costConditionNames = request.costConditions.map((condition) => condition.name);
    gauntletAssessment.trialLedgerPersistence = {
      status: trialState.persistedCount === trialState.records.length ? "ACKNOWLEDGED" : "PENDING",
      acknowledgedRecordCount: trialState.persistedCount
    };
  }
  const result = {
    schemaVersion: 1,
    requestId: request.id,
    status: request.gauntlet ? "P1_CORE_INCOMPLETE" : failures.length === 0 ? "PASS" : "FAIL",
    strategyFamily: request.strategyFamily,
    dataset: { market: request.market, candleCount: candles.length, datasetContentSha256 },
    referenceParameters: request.referenceParameters,
    candidateGrid: request.candidateGrid,
    costConditions: request.costConditions,
    references,
    candidates: publicCandidateResults,
    aggregate,
    warnings,
    failures,
    ...(request.gauntlet ? {
      stage: "EXPLORATION",
      promotionDecision: "NOT_ELIGIBLE",
      windowPlan: { ...request.evaluation.oosWindows, purgeCandles: request.gauntlet.purgeCandles, embargoCandles: request.gauntlet.embargoCandles, untouchedOosCandles: request.gauntlet.untouchedOosCandles, foldCount: foldPlan.length, folds: foldPlan },
      untouchedOos: { startIndex: candles.length, candleCount: request.gauntlet.untouchedOosCandles, accessed: false },
      gauntlet: gauntletAssessment
    } : {})
  };
  const finalRequestSha256 = request.gauntlet ? requestSha256 : canonicalHash(request);
  result.hashes = {
    requestSha256: finalRequestSha256,
    datasetContentSha256: result.dataset.datasetContentSha256,
    referenceParametersSha256: canonicalHash(request.referenceParameters),
    neighborhoodGridSha256: canonicalHash(request.candidateGrid),
    candidateResultsSha256: canonicalHash(publicCandidateResults),
    aggregateResultSha256: canonicalHash(aggregate),
    referencesSha256: canonicalHash(references),
    ...(request.gauntlet ? { foldPlanSha256: canonicalHash(foldPlan), gauntletResultSha256: canonicalHash(gauntletAssessment) } : {})
  };
  return result;
}

function runParameterRobustnessRequest(request, options = {}) {
  const repositoryRoot = options.repositoryRoot || path.resolve(__dirname, "..", "..");
  const modules = options.modules || loadProductionModules(repositoryRoot);

  const requestErrors = validateRequest(request, modules);
  if (requestErrors.length > 0) {
    return { schemaVersion: 1, requestId: request && request.id, status: "FAIL", references: [], candidates: [], aggregate: null, warnings: [], failures: requestErrors, hashes: null };
  }

  const reservedOosCandles = request.gauntlet?.untouchedOosCandles ?? 0;
  const candles = request.gauntlet ? request.candles.slice(0, request.candles.length - reservedOosCandles) : request.candles;
  const points = modules.researchDataset.candlesToBacktestPoints(candles);
  if (isGenericFamilyRequest(request)) return runGenericParameterRobustnessRequest(request, modules, candles, points, options);
  const trainingBound = request.evaluation.mode === "FULL_SAMPLE" ? candles.length : request.evaluation.oosWindows.trainingCandles;
  const grid = buildCandidateGrid(request.referenceParameters, request.neighborhood, trainingBound);
  const validCandidates = grid.filter((c) => c.valid);
  if (validCandidates.length === 0) {
    return { schemaVersion: 1, requestId: request.id, status: "FAIL", references: [], candidates: grid, aggregate: null, warnings: [], failures: ["no valid candidate could be constructed from the declared neighborhood"], hashes: null };
  }

  const execConfigFor = (cost) => ({ market: request.market, initialCash: request.execution.initialCash, feeRate: cost.feeRate, orderQuantity: request.execution.orderQuantity, riskPolicy: request.execution.riskPolicy, executionCosts: { spreadBps: request.execution.executionCosts?.spreadBps ?? 0, slippageBps: cost.slippageBps } });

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
      const oosResult = (request.evaluation.mode === "WALK_FORWARD_OOS_WINDOWS" || request.evaluation.mode === "BOTH") ? runOosFixed(modules, points, candidate, execConfig, request.evaluation.oosWindows) : null;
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

  const result = {
    schemaVersion: 1,
    requestId: request.id,
    status: overallStatus,
    dataset: { market: request.market, candleCount: candles.length, datasetContentSha256: modules.researchDataset.calculateCandleSha256(candles) },
    referenceParameters: request.referenceParameters,
    neighborhood: request.neighborhood,
    costConditions: request.costConditions,
    references,
    candidates: candidateResults,
    aggregate,
    warnings,
    failures
  };
  result.hashes = {
    requestSha256: canonicalHash(request),
    datasetContentSha256: result.dataset.datasetContentSha256,
    referenceParametersSha256: canonicalHash(request.referenceParameters),
    neighborhoodGridSha256: canonicalHash(grid.map((c) => ({ shortWindow: c.shortWindow, longWindow: c.longWindow, valid: c.valid }))),
    candidateResultsSha256: canonicalHash(candidateResults),
    aggregateResultSha256: canonicalHash(aggregate),
    referencesSha256: canonicalHash(references)
  };
  return result;
}

module.exports = { runParameterRobustnessRequest, validateRequest, buildCandidateGrid, findImmediateNeighbors };
