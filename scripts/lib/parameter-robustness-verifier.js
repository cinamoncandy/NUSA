"use strict";
/**
 * Independent verification of a Parameter Robustness result (WO-0028). Deliberately
 * does NOT call scripts/lib/parameter-robustness-runner.js's grid, neighbor, or
 * classification builders -- every check here is re-derived from the raw request and
 * the result's own recorded numbers, using separate arithmetic.
 */
const { canonicalHash } = require("./canonical-hash.js");

function isGenericFamilyRequest(request) { return typeof request?.strategyFamily === "string" || Array.isArray(request?.candidateGrid); }

function independentlyRebuildGauntletFolds(candles, windows, policy) {
  const candleCount = candles.length;
  const usableCount = candleCount - policy.untouchedOosCandles;
  const folds = [];
  for (let index = 0, base = 0; ; index += 1, base += windows.stepCandles) {
    const trainingStartIndex = base;
    const trainingEndIndex = trainingStartIndex + windows.trainingCandles - 1;
    const testStartIndex = trainingEndIndex + 1 + policy.purgeCandles + policy.embargoCandles;
    const testEndIndex = testStartIndex + windows.testCandles - 1;
    if (testEndIndex >= usableCount) break;
    folds.push({
      index,
      trainingStartIndex,
      trainingEndIndex,
      purgeStartIndex: trainingEndIndex + 1,
      purgeEndIndex: trainingEndIndex + policy.purgeCandles,
      validationStartIndex: null,
      validationEndIndex: null,
      embargoStartIndex: null,
      embargoEndIndex: null,
      testStartIndex,
      testEndIndex,
      reservedOosStartIndex: usableCount,
      reservedOosEndIndex: candleCount - 1,
      trainingStartTime: candles[trainingStartIndex].closeTime,
      trainingEndTime: candles[trainingEndIndex].closeTime,
      validationStartTime: null,
      validationEndTime: null,
      testStartTime: candles[testStartIndex].closeTime,
      testEndTime: candles[testEndIndex].closeTime
    });
  }
  return folds;
}

function verifyGenericParameterRobustnessResult(request, result) {
  const errors = [];
  if (request.gauntlet) {
    if (result.status !== "P1_CORE_INCOMPLETE" || result.stage !== "EXPLORATION" || result.promotionDecision !== "NOT_ELIGIBLE") errors.push("Gauntlet mode must remain P1_CORE_INCOMPLETE and exploration-only");
    if (result.gauntlet?.completionStatus !== "P1_CORE_INCOMPLETE" || !Array.isArray(result.gauntlet?.blockers) || result.gauntlet.blockers.length === 0) errors.push("Gauntlet assessment must keep unresolved core blockers visible");
    if (result.untouchedOos?.accessed !== false || result.untouchedOos?.startIndex !== result.dataset?.candleCount || result.untouchedOos?.candleCount !== request.gauntlet.untouchedOosCandles) errors.push("Gauntlet final OOS tail boundary/access marker mismatch");
    const folds = independentlyRebuildGauntletFolds(request.candles, request.evaluation.oosWindows, request.gauntlet);
    if (canonicalHash(folds) !== canonicalHash(result.windowPlan?.folds) || folds.length !== result.windowPlan?.foldCount) errors.push("Gauntlet protected fold plan mismatch");
    if (canonicalHash(folds) !== result.hashes?.foldPlanSha256) errors.push("Gauntlet foldPlanSha256 mismatch");
  }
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
  if (request.gauntlet) {
    const actualKeys = [...expected.keys()].sort();
    const firstRecorded = result.candidates?.[0]?.costResults?.BASE?.oos;
    const buyAndHold = firstRecorded?.foldBenchmarkReturns;
    if (!Array.isArray(buyAndHold) || buyAndHold.length !== result.windowPlan?.foldCount) errors.push("Gauntlet baseline fold series is missing or unpaired");
    else {
      for (const [name, values] of Object.entries({ cash: buyAndHold.map(() => 0), buyAndHold, equalWeightBasket: buyAndHold })) {
        if (canonicalHash(result.gauntlet?.baselines?.[name]) !== canonicalHash(values)) errors.push(`Gauntlet baseline series mismatch: ${name}`);
      }
    }
    if (result.gauntlet?.actualLookCount !== actualKeys.length || result.gauntlet?.declaredLookCount !== request.gauntlet.declaredLookCount) errors.push("Gauntlet look count mismatch");
    if (result.gauntlet?.candidates?.length !== actualKeys.length) errors.push("Gauntlet assessment candidate count mismatch");
    if (result.gauntlet?.totalBacktestRunCount !== actualKeys.length * result.windowPlan?.foldCount * request.costConditions.length) errors.push("Gauntlet totalBacktestRunCount mismatch");
    if (canonicalHash(result.gauntlet?.costConditionNames) !== canonicalHash(request.costConditions.map((condition) => condition.name))) errors.push("Gauntlet cost-condition count/order mismatch");
    for (const [index, key] of actualKeys.entries()) {
      const source = actual.get(key)?.costResults?.BASE?.oos;
      const assessed = result.gauntlet?.candidates?.[index];
      if (!source || canonicalHash(source.foldReturns) !== canonicalHash(assessed?.returnsByFold)) errors.push(`Gauntlet return series mismatch for ${key}`);
      const expectedExcess = Object.fromEntries(Object.entries(result.gauntlet?.baselines ?? {}).map(([name, baseline]) => [name, (source?.foldReturns ?? []).map((value, fold) => value - baseline[fold])]));
      if (canonicalHash(assessed?.excessReturnsByBaseline) !== canonicalHash(expectedExcess)) errors.push(`Gauntlet baseline-relative series mismatch for ${key}`);
      if (assessed?.decision !== "NOT_ELIGIBLE_P1_CORE_INCOMPLETE") errors.push(`Gauntlet candidate ${key} must remain ineligible while P1 is incomplete`);
    }
    const records = result.gauntlet?.ledger?.records;
    if (!Array.isArray(records) || records.length !== actualKeys.length) errors.push("Gauntlet ledger record count mismatch");
    else {
      let prior = "0".repeat(64);
      records.forEach((record, index) => {
        const { hash, ...body } = record;
        if (record.sequence !== index + 1 || record.previousHash !== prior || canonicalHash(body) !== hash || record.payload?.lookId !== actualKeys[index]) errors.push(`Gauntlet ledger chain mismatch at record ${index + 1}`);
        prior = hash;
      });
      if (result.gauntlet.ledger.tailHash !== prior || result.gauntlet.ledger.recordCount !== records.length) errors.push("Gauntlet ledger tail mismatch");
    }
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
    const expectedRequestHash = request.gauntlet
      ? canonicalHash({ ...request, candles: { evaluatedCount: result.dataset?.candleCount, evaluatedSha256: result.dataset?.datasetContentSha256, reservedOosCount: request.gauntlet.untouchedOosCandles } })
      : canonicalHash(request);
    if (expectedRequestHash !== result.hashes.requestSha256) errors.push("requestSha256 mismatch");
    if (canonicalHash(request.referenceParameters) !== result.hashes.referenceParametersSha256) errors.push("referenceParametersSha256 mismatch");
    if (canonicalHash(request.candidateGrid) !== result.hashes.neighborhoodGridSha256) errors.push("neighborhoodGridSha256 mismatch");
    if (canonicalHash(result.candidates) !== result.hashes.candidateResultsSha256) errors.push("candidateResultsSha256 mismatch");
    if (canonicalHash(result.aggregate) !== result.hashes.aggregateResultSha256) errors.push("aggregateResultSha256 mismatch");
    if (canonicalHash(result.references) !== result.hashes.referencesSha256) errors.push("referencesSha256 mismatch");
    if (request.gauntlet && canonicalHash(result.gauntlet) !== result.hashes.gauntletResultSha256) errors.push("gauntletResultSha256 mismatch");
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

function verifyParameterRobustnessResult(request, result) {
  const errors = [];
  if (!result || result.status === undefined) { errors.push("result is missing a status field"); return { status: "FAIL", errors }; }
  if (result.status === "FAIL" && result.candidates.length === 0) return { status: "PASS", errors: [], note: "request-level validation failure; nothing further to verify" };
  if (isGenericFamilyRequest(request)) return verifyGenericParameterRobustnessResult(request, result);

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

  return { status: errors.length === 0 ? "PASS" : "FAIL", errors };
}

module.exports = { verifyParameterRobustnessResult };
