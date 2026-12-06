"use strict";

const { canonicalHash } = require("./canonical-hash.js");

const CONTRACT_ID = "ALPHA_GAUNTLET_CUMULATIVE_SEARCH_ADJUSTMENT_V1";
const MATRIX_ID = "ALPHA_GAUNTLET_CANDIDATE_OOS_RETURN_MATRIX_V1";
const ALPHA = 0.05;
const MIN_WINDOWS = 8;
const PARTITIONS = [16, 14, 12, 10, 8, 6, 4];

function logBinomial(n, k) {
  let value = 0;
  const terms = Math.min(k, n - k);
  for (let index = 1; index <= terms; index += 1) value += Math.log(n - terms + index) - Math.log(index);
  return value;
}

function recomputeSignPValue(values) {
  if (!Array.isArray(values) || values.length < MIN_WINDOWS
    || values.some((value) => typeof value !== "number" || !Number.isFinite(value))) return null;
  let positive = 0;
  for (const value of values) {
    if (value > 0) positive += 1;
  }
  const sampleCount = values.length;
  if (positive === 0) return 1;
  let logProbability = logBinomial(sampleCount, positive) - sampleCount * Math.LN2;
  let logTail = -Infinity;
  for (let successes = positive; successes <= sampleCount; successes += 1) {
    if (logTail === -Infinity) logTail = logProbability;
    else {
      const maximum = Math.max(logTail, logProbability);
      logTail = maximum + Math.log(Math.exp(logTail - maximum) + Math.exp(logProbability - maximum));
    }
    if (successes < sampleCount) logProbability += Math.log(sampleCount - successes) - Math.log(successes + 1);
  }
  return Math.min(1, Math.exp(logTail));
}

function expectedPbo(matrix, module) {
  const fallback = (reason) => ({
    method: "EXISTING_CSCV_PBO_ON_CANDIDATE_OOS_WINDOW_RETURNS_V1",
    status: "UNAVAILABLE",
    reason,
    probabilityBacktestOverfitting: null,
    strategyCount: matrix?.candidates?.length ?? 0,
    observationCount: matrix?.windowIndices?.length ?? 0,
    partitions: null,
    splitCount: 0,
    overfitSplitCount: null,
    medianLogit: null
  });
  if (matrix == null) return fallback("OOS_RETURN_MATRIX_UNAVAILABLE");
  if (matrix.candidates.length < 2) return fallback("INSUFFICIENT_CANDIDATES");
  if (matrix.windowIndices.length < MIN_WINDOWS) return fallback("INSUFFICIENT_OOS_WINDOWS");
  const partitionCount = PARTITIONS.find((count) => matrix.windowIndices.length % count === 0
    && matrix.windowIndices.length / count >= 2);
  if (partitionCount == null) return fallback("NO_SYMMETRIC_CSCV_PARTITION");
  if (typeof module?.estimateProbabilityBacktestOverfitting !== "function") return fallback("PBO_IMPLEMENTATION_UNAVAILABLE");
  try {
    const evidence = module.estimateProbabilityBacktestOverfitting({
      partitions: partitionCount,
      strategies: matrix.candidates.map(({ candidateId, netWindowReturns }) => ({ strategyId: candidateId, returns: netWindowReturns }))
    });
    return {
      method: "EXISTING_CSCV_PBO_ON_CANDIDATE_OOS_WINDOW_RETURNS_V1",
      status: "AVAILABLE_EXPLORATORY_DIAGNOSTIC",
      reason: null,
      probabilityBacktestOverfitting: evidence.probabilityBacktestOverfitting,
      strategyCount: evidence.strategyCount,
      observationCount: evidence.observationCount,
      partitions: evidence.partitions,
      splitCount: evidence.splitCount,
      overfitSplitCount: evidence.overfitSplitCount,
      medianLogit: evidence.medianLogit
    };
  } catch (error) {
    return fallback(typeof error?.code === "string" ? error.code : "PBO_EVALUATION_FAILED");
  }
}

function makeMatrix(candidateRows, windowIndices, declaredCount) {
  if (!Array.isArray(candidateRows) || candidateRows.length !== declaredCount || candidateRows.length < 2
    || !Array.isArray(windowIndices) || windowIndices.length === 0
    || windowIndices.some((index, position) => !Number.isSafeInteger(index) || index < 0
      || (position > 0 && index <= windowIndices[position - 1]))) return null;
  const seen = new Set();
  const candidates = [];
  for (const row of candidateRows) {
    if (!row || typeof row.candidateId !== "string" || !row.candidateId || seen.has(row.candidateId)
      || !Array.isArray(row.returns) || row.returns.length !== windowIndices.length
      || row.returns.some((value) => typeof value !== "number" || !Number.isFinite(value))) return null;
    seen.add(row.candidateId);
    candidates.push({ candidateId: row.candidateId, netWindowReturns: [...row.returns] });
  }
  return {
    contractId: MATRIX_ID,
    observationBasis: "NON_OVERLAPPING_FIXED_LENGTH_OOS_TEST_WINDOW_NET_MARK_TO_MARKET_RETURN",
    windowIndices: [...windowIndices],
    candidates
  };
}

function compareExpectedAdjustment({ actual, matrix, declaredCount, runStatus, priorDeclaredLookCount, priorLookCountFallbackRows, pboModule }) {
  const errors = [];
  if (!Number.isSafeInteger(priorDeclaredLookCount) || priorDeclaredLookCount < 0) errors.push("verified prior family-wise look count is invalid");
  if (!Number.isSafeInteger(priorLookCountFallbackRows) || priorLookCountFallbackRows < 0) errors.push("prior look-count fallback row count is invalid");
  if (!Number.isSafeInteger(declaredCount) || declaredCount < 0) errors.push("declared family-wise look count is invalid");
  if (errors.length) return errors;
  const cumulative = priorDeclaredLookCount + declaredCount;
  if (!Number.isSafeInteger(cumulative)) return ["cumulative family-wise look count exceeds the safe integer range"];
  const complete = matrix != null && matrix.candidates.length === declaredCount && matrix.candidates.length >= 2;
  const canCalculate = runStatus === "PASS" && complete && matrix.windowIndices.length >= MIN_WINDOWS;
  const candidateTests = complete ? matrix.candidates.map((candidate, index) => {
    const ordinal = priorDeclaredLookCount + index + 1;
    const pValue = canCalculate ? recomputeSignPValue(candidate.netWindowReturns) : null;
    const nonZero = candidate.netWindowReturns.filter((value) => value !== 0).length;
    return {
      candidateId: candidate.candidateId,
      lookOrdinal: ordinal,
      observationCount: candidate.netWindowReturns.length,
      positiveWindowCount: candidate.netWindowReturns.filter((value) => value > 0).length,
      nonZeroWindowCount: nonZero,
      pValue,
      alphaThreshold: (ALPHA * 6 / (Math.PI * Math.PI)) / ordinal / ordinal,
      belowSpendThreshold: pValue != null && pValue <= (ALPHA * 6 / (Math.PI * Math.PI)) / ordinal / ordinal,
      status: !canCalculate ? "NOT_ESTIMABLE"
        : pValue == null ? "NOT_ESTIMABLE_INVALID_SAMPLE"
          : "COMPUTED_EXPLORATORY_DIAGNOSTIC"
    };
  }) : [];
  const status = !complete ? "NOT_ESTIMABLE_MATRIX_INCOMPLETE"
    : runStatus !== "PASS" ? "NOT_ESTIMABLE_RUN_FAILED"
      : matrix.windowIndices.length < MIN_WINDOWS ? "NOT_ESTIMABLE_INSUFFICIENT_WINDOWS"
        : "COMPUTED_EXPLORATORY_DIAGNOSTIC";
  const expected = {
    contractId: CONTRACT_ID,
    status,
    inferenceUse: "EXPLORATORY_ONLY_NOT_CONFIRMATORY_NOT_PROMOTION_ELIGIBLE",
    assumptions: ["OOS_WINDOW_SIGNS_ARE_INDEPENDENT_FOR_SIGN_TEST_P_VALUES", "LOOK_ORDINALS_FOLLOW_CANONICAL_PREDECLARED_CANDIDATE_ORDER"],
    historicalCoverage: "VERIFIED_LEDGERED_WALK_FORWARD_AND_PARAMETER_ROBUSTNESS_ATTEMPTS_ONLY; PRE_LEDGER_SEARCH_HISTORY_NOT_CENSUSED",
    priorLookCountSource: priorDeclaredLookCount > 0 ? "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER" : "ZERO_PRIOR_LEDGERED_LOOKS",
    priorLookCountFallbackRows,
    familywise: {
      method: "EXACT_ONE_SIDED_SIGN_TEST_WITH_LIFETIME_BONFERRONI_ALPHA_SPENDING_6_OVER_PI2_K2",
      nullHypothesis: "MEDIAN_NET_OOS_WINDOW_RETURN_LESS_THAN_OR_EQUAL_TO_ZERO",
      familywiseAlpha: ALPHA,
      minimumOosWindows: MIN_WINDOWS,
      priorDeclaredLookCount,
      currentDeclaredLookCount: declaredCount,
      cumulativeDeclaredLookCount: cumulative,
      testedCandidateCount: candidateTests.filter((candidate) => candidate.pValue != null).length,
      candidateTests,
      statisticalSignals: status === "COMPUTED_EXPLORATORY_DIAGNOSTIC"
        ? candidateTests.filter((candidate) => candidate.belowSpendThreshold).map((candidate) => candidate.candidateId)
        : []
    },
    pbo: expectedPbo(matrix, pboModule),
    candidateOosReturnMatrixSha256: matrix == null ? null : canonicalHash(matrix)
  };
  if (actual == null || canonicalHash(actual) !== canonicalHash(expected)) errors.push("searchAdjustment does not match independently reconstructed OOS matrix and cumulative correction");
  return errors;
}

module.exports = { makeMatrix, compareExpectedAdjustment };
