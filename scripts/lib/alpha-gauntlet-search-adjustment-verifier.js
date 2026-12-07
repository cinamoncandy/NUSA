"use strict";

const { canonicalHash } = require("./canonical-hash.js");
const { getVerifiedFamilywiseLookCounts } = require("./alpha-gauntlet-verified-look-counts.js");

const CONTRACT_ID = "ALPHA_GAUNTLET_CUMULATIVE_SEARCH_ADJUSTMENT_V1";
const MATRIX_ID = "ALPHA_GAUNTLET_CANDIDATE_OOS_RETURN_MATRIX_V1";
const ALPHA = 0.05;
const MIN_WINDOWS = 8;
const PARTITIONS = [16, 14, 12, 10, 8, 6, 4];
const BOOTSTRAP_METHOD = "CIRCULAR_MOVING_BLOCK_NULL_CENTERED_MEAN_TAIL_SENSITIVITY_V1";
const BOOTSTRAP_BLOCK_LENGTHS = [1, 2, 4];
const BOOTSTRAP_REPLICATES = 5000;
const BOOTSTRAP_SEED = 20261206;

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

function verifierMulberry32(seed) {
  let state = seed | 0;
  return function next() {
    state = (state + 0x6D2B79F5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function recomputeBlockBootstrapSensitivity(values, lookOrdinal) {
  if (!Array.isArray(values) || values.length < MIN_WINDOWS
    || values.some((value) => typeof value !== "number" || !Number.isFinite(value))
    || !Number.isSafeInteger(lookOrdinal) || lookOrdinal <= 0) return null;
  const n = values.length;
  const meanReturn = values.reduce((sum, value) => sum + value, 0) / n;
  const blockLengths = BOOTSTRAP_BLOCK_LENGTHS.filter((length) => length <= Math.floor(n / 2));
  if (blockLengths.length === 0) return null;
  const seed = (BOOTSTRAP_SEED + lookOrdinal) >>> 0;
  const sampleVariance = values.reduce((sum, value) => sum + ((value - meanReturn) ** 2), 0) / n;
  const scale = Math.max(1, Math.abs(meanReturn));
  if (!Number.isFinite(sampleVariance) || Math.sqrt(sampleVariance) <= 1e-12 * scale) {
    return {
      method: BOOTSTRAP_METHOD,
      status: "NOT_ESTIMABLE_DEGENERATE_SERIES",
      observedMean: meanReturn,
      blockLengths,
      replicateCount: BOOTSTRAP_REPLICATES,
      seed,
      blockLengthTailFractions: [],
      maximumTailFraction: null
    };
  }
  const blockLengthTailFractions = [];
  for (const blockLength of blockLengths) {
    const random = verifierMulberry32(seed);
    let exceedances = 0;
    for (let replicate = 0; replicate < BOOTSTRAP_REPLICATES; replicate += 1) {
      let sampled = 0;
      let centeredSum = 0;
      while (sampled < n) {
        const start = Math.floor(random() * n);
        const blockCount = Math.min(blockLength, n - sampled);
        for (let offset = 0; offset < blockCount; offset += 1) {
          centeredSum += values[(start + offset) % n] - meanReturn;
        }
        sampled += blockCount;
      }
      const bootstrapMean = centeredSum / n;
      const tolerance = 1e-15 * Math.max(1, Math.abs(meanReturn));
      if (bootstrapMean + tolerance >= meanReturn) exceedances += 1;
    }
    blockLengthTailFractions.push({ blockLength, tailFraction: (exceedances + 1) / (BOOTSTRAP_REPLICATES + 1) });
  }
  return {
    method: BOOTSTRAP_METHOD,
    status: "COMPUTED_EXPLORATORY_SENSITIVITY",
    observedMean: meanReturn,
    blockLengths: blockLengthTailFractions.map(({ blockLength }) => blockLength),
    replicateCount: BOOTSTRAP_REPLICATES,
    seed,
    blockLengthTailFractions,
    maximumTailFraction: Math.max(...blockLengthTailFractions.map(({ tailFraction }) => tailFraction))
  };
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

function compareExpectedAdjustment({ actual, matrix, declaredCount, runStatus, priorDeclaredLookCount = 0, priorLookCountFallbackRows = 0, verifiedFamilywiseLookCounts, pboModule }) {
  const errors = [];
  const verifiedContext = getVerifiedFamilywiseLookCounts(verifiedFamilywiseLookCounts);
  const effectivePriorDeclaredLookCount = verifiedContext?.priorDeclaredLookCount ?? priorDeclaredLookCount;
  const effectiveFallbackRows = verifiedContext?.priorLookCountFallbackRows ?? priorLookCountFallbackRows;
  const priorLookCountSource = verifiedContext == null
    ? "CALLER_SUPPLIED_PRIOR_LOOK_COUNT"
    : "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER";
  if (!Number.isSafeInteger(effectivePriorDeclaredLookCount) || effectivePriorDeclaredLookCount < 0) errors.push("prior family-wise look count is invalid");
  if (!Number.isSafeInteger(effectiveFallbackRows) || effectiveFallbackRows < 0) errors.push("prior look-count fallback row count is invalid");
  if (!Number.isSafeInteger(declaredCount) || declaredCount < 0) errors.push("declared family-wise look count is invalid");
  if (errors.length) return errors;
  const cumulative = effectivePriorDeclaredLookCount + declaredCount;
  if (!Number.isSafeInteger(cumulative)) return ["cumulative family-wise look count exceeds the safe integer range"];
  const complete = matrix != null && matrix.candidates.length === declaredCount && matrix.candidates.length >= 2;
  const canCalculate = runStatus === "PASS" && complete && matrix.windowIndices.length >= MIN_WINDOWS;
  const candidateTests = complete ? matrix.candidates.map((candidate, index) => {
    const ordinal = effectivePriorDeclaredLookCount + index + 1;
    const dependenceSensitivity = canCalculate ? recomputeBlockBootstrapSensitivity(candidate.netWindowReturns, ordinal) : null;
    const degenerateSeries = dependenceSensitivity?.status === "NOT_ESTIMABLE_DEGENERATE_SERIES";
    const pValue = canCalculate && !degenerateSeries ? recomputeSignPValue(candidate.netWindowReturns) : null;
    const nonZero = candidate.netWindowReturns.filter((value) => value !== 0).length;
    return {
      candidateId: candidate.candidateId,
      lookOrdinal: ordinal,
      observationCount: candidate.netWindowReturns.length,
      positiveWindowCount: candidate.netWindowReturns.filter((value) => value > 0).length,
      nonZeroWindowCount: nonZero,
      pValue,
      pValueMethod: "EXACT_ONE_SIDED_SIGN_TEST_CONDITIONAL_ON_IID_OOS_WINDOW_SIGNS",
      dependenceSensitivity,
      signTestAssumption: "INDEPENDENT_OOS_WINDOW_SIGNS",
      alphaThreshold: (ALPHA * 6 / (Math.PI * Math.PI)) / ordinal / ordinal,
      belowSpendThreshold: pValue != null && pValue <= (ALPHA * 6 / (Math.PI * Math.PI)) / ordinal / ordinal,
      signalEligibility: "BLOCKED_UNVERIFIED_IID_OOS_WINDOW_SIGNS",
      status: !canCalculate ? "NOT_ESTIMABLE"
        : degenerateSeries ? "NOT_ESTIMABLE_DEGENERATE_SERIES"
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
    assumptions: [
      "SIGN_TEST_P_VALUES_REQUIRE_INDEPENDENT_OOS_WINDOW_SIGNS; THIS_ASSUMPTION_IS_NOT_VERIFIED",
      "CIRCULAR_MOVING_BLOCK_TAIL_FRACTIONS_ARE_NONINFERENTIAL_SENSITIVITY_ONLY_AND_ASSUME_LOCAL_STATIONARITY",
      "MAXIMUM_TAIL_FRACTION_ACROSS_PREDECLARED_BLOCK_LENGTHS_IS_REPORTED_AS_A_SENSITIVITY_ENVELOPE",
      "LOOK_ORDINALS_FOLLOW_CANONICAL_PREDECLARED_CANDIDATE_ORDER"
    ],
    historicalCoverage: "VERIFIED_LEDGERED_WALK_FORWARD_AND_PARAMETER_ROBUSTNESS_ATTEMPTS_ONLY; PRE_LEDGER_SEARCH_HISTORY_NOT_CENSUSED",
    priorLookCountSource,
    priorLookCountFallbackRows: effectiveFallbackRows,
    familywise: {
      method: "EXACT_ONE_SIDED_SIGN_TEST_WITH_LIFETIME_BONFERRONI_ALPHA_SPENDING_6_OVER_PI2_K2_CONDITIONAL_ON_IID_OOS_WINDOW_SIGNS",
      nullHypothesis: "MEDIAN_NET_OOS_WINDOW_RETURN_LESS_THAN_OR_EQUAL_TO_ZERO",
      familywiseAlpha: ALPHA,
      minimumOosWindows: MIN_WINDOWS,
      dependenceSensitivity: {
        method: BOOTSTRAP_METHOD,
        blockLengths: BOOTSTRAP_BLOCK_LENGTHS.filter((length) => matrix?.windowIndices?.length >= length * 2),
        replicateCount: BOOTSTRAP_REPLICATES,
        seedPolicy: "FIXED_BASE_SEED_PLUS_LOOK_ORDINAL",
        summaryRule: "MAXIMUM_ONE_SIDED_NULL_CENTERED_CIRCULAR_MOVING_BLOCK_TAIL_FRACTION_ACROSS_DECLARED_BLOCK_LENGTHS",
        inferentialUse: "NONE; SHORT_SAMPLE_AND_LOCAL_STATIONARITY_ASSUMPTIONS_UNVERIFIED"
      },
      priorDeclaredLookCount: effectivePriorDeclaredLookCount,
      currentDeclaredLookCount: declaredCount,
      cumulativeDeclaredLookCount: cumulative,
      testedCandidateCount: candidateTests.filter((candidate) => candidate.pValue != null).length,
      candidateTests,
      statisticalSignals: [],
      signalEligibility: "BLOCKED_UNVERIFIED_IID_OOS_WINDOW_SIGNS"
    },
    pbo: expectedPbo(matrix, pboModule),
    candidateOosReturnMatrixSha256: matrix == null ? null : canonicalHash(matrix)
  };
  if (actual == null || canonicalHash(actual) !== canonicalHash(expected)) errors.push("searchAdjustment does not match independently reconstructed OOS matrix and cumulative correction");
  return errors;
}

module.exports = { makeMatrix, compareExpectedAdjustment };
