"use strict";

const { canonicalHash } = require("./canonical-hash.js");
const { getVerifiedFamilywiseLookCounts } = require("./alpha-gauntlet-verified-look-counts.js");

const CANDIDATE_OOS_MATRIX_ID = "ALPHA_GAUNTLET_CANDIDATE_OOS_RETURN_MATRIX_V1";
const SEARCH_ADJUSTMENT_ID = "ALPHA_GAUNTLET_CUMULATIVE_SEARCH_ADJUSTMENT_V1";
const FAMILYWISE_ALPHA = 0.05;
const MINIMUM_INFERENCE_WINDOWS = 8;
const PBO_PARTITION_PREFERENCE = [16, 14, 12, 10, 8, 6, 4];
const BOOTSTRAP_METHOD = "CIRCULAR_MOVING_BLOCK_NULL_CENTERED_MEAN_TAIL_SENSITIVITY_V1";
const BOOTSTRAP_BLOCK_LENGTHS = Object.freeze([1, 2, 4]);
const BOOTSTRAP_REPLICATES = 5000;
const BOOTSTRAP_SEED = 20261206;

function buildCandidateOosReturnMatrix(rows, windowIndices, expectedCandidateCount) {
  if (!Array.isArray(rows) || rows.length < 2 || !Array.isArray(windowIndices)
    || windowIndices.length === 0 || !Number.isSafeInteger(expectedCandidateCount)
    || rows.length !== expectedCandidateCount) return null;
  if (windowIndices.some((index, position) => !Number.isSafeInteger(index) || index < 0
    || (position > 0 && index <= windowIndices[position - 1]))) return null;
  const seen = new Set();
  const candidates = [];
  for (const row of rows) {
    if (row == null || typeof row.candidateId !== "string" || row.candidateId.length === 0
      || seen.has(row.candidateId) || !Array.isArray(row.returns) || row.returns.length !== windowIndices.length
      || row.returns.some((value) => typeof value !== "number" || !Number.isFinite(value))) return null;
    seen.add(row.candidateId);
    candidates.push({ candidateId: row.candidateId, netWindowReturns: [...row.returns] });
  }
  return {
    contractId: CANDIDATE_OOS_MATRIX_ID,
    observationBasis: "NON_OVERLAPPING_FIXED_LENGTH_OOS_TEST_WINDOW_NET_MARK_TO_MARKET_RETURN",
    windowIndices: [...windowIndices],
    candidates
  };
}

function logChoose(n, k) {
  let result = 0;
  const count = Math.min(k, n - k);
  for (let index = 1; index <= count; index += 1) result += Math.log(n - count + index) - Math.log(index);
  return result;
}

function exactOneSidedSignPValue(returns) {
  if (!Array.isArray(returns) || returns.some((value) => typeof value !== "number" || !Number.isFinite(value))) return null;
  if (returns.length < MINIMUM_INFERENCE_WINDOWS) return null;
  // Ties are counted as non-positive outcomes. Dropping zero returns would make
  // the sign test anti-conservative when the null distribution has mass at zero.
  const positive = returns.filter((value) => value > 0).length;
  const n = returns.length;
  if (positive === 0) return 1;
  let logProbability = logChoose(n, positive) - n * Math.LN2;
  let logTail = -Infinity;
  for (let successes = positive; successes <= n; successes += 1) {
    if (logTail === -Infinity) logTail = logProbability;
    else {
      const maximum = Math.max(logTail, logProbability);
      logTail = maximum + Math.log(Math.exp(logTail - maximum) + Math.exp(logProbability - maximum));
    }
    if (successes < n) logProbability += Math.log(n - successes) - Math.log(successes + 1);
  }
  return Math.min(1, Math.exp(logTail));
}

function mulberry32(seed) {
  let state = seed | 0;
  return function next() {
    state = (state + 0x6D2B79F5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Descriptive one-sided circular moving-block bootstrap sensitivity for
 * H0: mean net return <= 0. This is not a calibrated p-value: short OOS
 * histories and unverified stationarity/mixing assumptions preclude inference.
 */
function circularMovingBlockMeanSensitivity(returns, lookOrdinal) {
  if (!Array.isArray(returns) || returns.length < MINIMUM_INFERENCE_WINDOWS
    || returns.some((value) => typeof value !== "number" || !Number.isFinite(value))
    || !Number.isSafeInteger(lookOrdinal) || lookOrdinal <= 0) return null;
  const n = returns.length;
  const meanReturn = returns.reduce((sum, value) => sum + value, 0) / n;
  const blockLengths = BOOTSTRAP_BLOCK_LENGTHS.filter((length) => length <= Math.floor(n / 2));
  if (blockLengths.length === 0) return null;
  const seed = (BOOTSTRAP_SEED + lookOrdinal) >>> 0;
  const sampleVariance = returns.reduce((sum, value) => sum + ((value - meanReturn) ** 2), 0) / n;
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
    const random = mulberry32(seed);
    let exceedances = 0;
    for (let replicate = 0; replicate < BOOTSTRAP_REPLICATES; replicate += 1) {
      let sampled = 0;
      let centeredSum = 0;
      while (sampled < n) {
        const start = Math.floor(random() * n);
        const blockCount = Math.min(blockLength, n - sampled);
        for (let offset = 0; offset < blockCount; offset += 1) {
          centeredSum += returns[(start + offset) % n] - meanReturn;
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

function perLookAlpha(lookOrdinal) {
  if (!Number.isSafeInteger(lookOrdinal) || lookOrdinal <= 0) throw new Error("SEARCH_ADJUSTMENT_LOOK_ORDINAL_INVALID");
  return (FAMILYWISE_ALPHA * 6 / (Math.PI * Math.PI)) / lookOrdinal / lookOrdinal;
}

function choosePboPartitions(observationCount) {
  return PBO_PARTITION_PREFERENCE.find((partitionCount) => observationCount % partitionCount === 0
    && observationCount / partitionCount >= 2) ?? null;
}

function derivePbo(matrix, searchAdjustedEvidenceModule) {
  const unavailable = (reason) => ({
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
  if (matrix == null) return unavailable("OOS_RETURN_MATRIX_UNAVAILABLE");
  if (matrix.candidates.length < 2) return unavailable("INSUFFICIENT_CANDIDATES");
  if (matrix.windowIndices.length < MINIMUM_INFERENCE_WINDOWS) return unavailable("INSUFFICIENT_OOS_WINDOWS");
  const partitions = choosePboPartitions(matrix.windowIndices.length);
  if (partitions == null) return unavailable("NO_SYMMETRIC_CSCV_PARTITION");
  if (searchAdjustedEvidenceModule == null
    || typeof searchAdjustedEvidenceModule.estimateProbabilityBacktestOverfitting !== "function") {
    return unavailable("PBO_IMPLEMENTATION_UNAVAILABLE");
  }
  try {
    const evidence = searchAdjustedEvidenceModule.estimateProbabilityBacktestOverfitting({
      partitions,
      strategies: matrix.candidates.map((candidate) => ({ strategyId: candidate.candidateId, returns: candidate.netWindowReturns }))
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
    const reason = typeof error?.code === "string" ? error.code : "PBO_EVALUATION_FAILED";
    return unavailable(reason);
  }
}

function buildSearchAdjustment({ matrix, priorDeclaredLookCount = 0, currentDeclaredLookCount, runStatus, pboModule, priorLookCountFallbackRows = 0, verifiedFamilywiseLookCounts }) {
  const verifiedContext = getVerifiedFamilywiseLookCounts(verifiedFamilywiseLookCounts);
  const effectivePriorDeclaredLookCount = verifiedContext?.priorDeclaredLookCount ?? priorDeclaredLookCount;
  const effectiveFallbackRows = verifiedContext?.priorLookCountFallbackRows ?? priorLookCountFallbackRows;
  const priorLookCountSource = verifiedContext == null
    ? "CALLER_SUPPLIED_PRIOR_LOOK_COUNT"
    : "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER";
  if (!Number.isSafeInteger(effectivePriorDeclaredLookCount) || effectivePriorDeclaredLookCount < 0) throw new Error("SEARCH_ADJUSTMENT_PRIOR_LOOK_COUNT_INVALID");
  if (!Number.isSafeInteger(currentDeclaredLookCount) || currentDeclaredLookCount < 0) throw new Error("SEARCH_ADJUSTMENT_CURRENT_LOOK_COUNT_INVALID");
  if (!Number.isSafeInteger(effectiveFallbackRows) || effectiveFallbackRows < 0) throw new Error("SEARCH_ADJUSTMENT_FALLBACK_ROW_COUNT_INVALID");
  const cumulativeDeclaredLookCount = effectivePriorDeclaredLookCount + currentDeclaredLookCount;
  if (!Number.isSafeInteger(cumulativeDeclaredLookCount)) throw new Error("SEARCH_ADJUSTMENT_CUMULATIVE_LOOK_COUNT_INVALID");
  const matrixComplete = matrix != null && matrix.candidates.length === currentDeclaredLookCount
    && matrix.candidates.length >= 2
    && matrix.candidates.every((candidate) => candidate.netWindowReturns.length === matrix.windowIndices.length);
  const canTest = runStatus === "PASS" && matrixComplete && matrix.windowIndices.length >= MINIMUM_INFERENCE_WINDOWS;
  const candidateTests = matrixComplete ? matrix.candidates.map((candidate, index) => {
    const lookOrdinal = effectivePriorDeclaredLookCount + index + 1;
    const dependenceSensitivity = canTest ? circularMovingBlockMeanSensitivity(candidate.netWindowReturns, lookOrdinal) : null;
    const degenerateSeries = dependenceSensitivity?.status === "NOT_ESTIMABLE_DEGENERATE_SERIES";
    const pValue = canTest && !degenerateSeries ? exactOneSidedSignPValue(candidate.netWindowReturns) : null;
    const alphaThreshold = perLookAlpha(lookOrdinal);
    const nonZeroWindowCount = candidate.netWindowReturns.filter((value) => value !== 0).length;
    return {
      candidateId: candidate.candidateId,
      lookOrdinal,
      observationCount: candidate.netWindowReturns.length,
      positiveWindowCount: candidate.netWindowReturns.filter((value) => value > 0).length,
      nonZeroWindowCount,
      pValue,
      pValueMethod: "EXACT_ONE_SIDED_SIGN_TEST_CONDITIONAL_ON_IID_OOS_WINDOW_SIGNS",
      dependenceSensitivity,
      signTestAssumption: "INDEPENDENT_OOS_WINDOW_SIGNS",
      alphaThreshold,
      belowSpendThreshold: pValue != null && pValue <= alphaThreshold,
      signalEligibility: "BLOCKED_UNVERIFIED_IID_OOS_WINDOW_SIGNS",
      status: !canTest ? "NOT_ESTIMABLE"
        : degenerateSeries ? "NOT_ESTIMABLE_DEGENERATE_SERIES"
          : pValue == null ? "NOT_ESTIMABLE_INVALID_SAMPLE"
          : "COMPUTED_EXPLORATORY_DIAGNOSTIC"
    };
  }) : [];
  const familywiseStatus = !matrixComplete
    ? "NOT_ESTIMABLE_MATRIX_INCOMPLETE"
    : runStatus !== "PASS" ? "NOT_ESTIMABLE_RUN_FAILED"
      : matrix.windowIndices.length < MINIMUM_INFERENCE_WINDOWS ? "NOT_ESTIMABLE_INSUFFICIENT_WINDOWS"
        : "COMPUTED_EXPLORATORY_DIAGNOSTIC";
  return {
    contractId: SEARCH_ADJUSTMENT_ID,
    status: familywiseStatus,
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
      familywiseAlpha: FAMILYWISE_ALPHA,
      minimumOosWindows: MINIMUM_INFERENCE_WINDOWS,
      dependenceSensitivity: {
        method: BOOTSTRAP_METHOD,
        blockLengths: BOOTSTRAP_BLOCK_LENGTHS.filter((length) => matrix?.windowIndices?.length >= length * 2),
        replicateCount: BOOTSTRAP_REPLICATES,
        seedPolicy: "FIXED_BASE_SEED_PLUS_LOOK_ORDINAL",
        summaryRule: "MAXIMUM_ONE_SIDED_NULL_CENTERED_CIRCULAR_MOVING_BLOCK_TAIL_FRACTION_ACROSS_DECLARED_BLOCK_LENGTHS",
        inferentialUse: "NONE; SHORT_SAMPLE_AND_LOCAL_STATIONARITY_ASSUMPTIONS_UNVERIFIED"
      },
      priorDeclaredLookCount: effectivePriorDeclaredLookCount,
      currentDeclaredLookCount,
      cumulativeDeclaredLookCount,
      testedCandidateCount: candidateTests.filter((candidate) => candidate.pValue != null).length,
      candidateTests,
      statisticalSignals: [],
      signalEligibility: "BLOCKED_UNVERIFIED_IID_OOS_WINDOW_SIGNS"
    },
    pbo: derivePbo(matrix, pboModule),
    candidateOosReturnMatrixSha256: matrix == null ? null : canonicalHash(matrix)
  };
}

module.exports = {
  CANDIDATE_OOS_MATRIX_ID,
  SEARCH_ADJUSTMENT_ID,
  FAMILYWISE_ALPHA,
  MINIMUM_INFERENCE_WINDOWS,
  BOOTSTRAP_METHOD,
  BOOTSTRAP_BLOCK_LENGTHS,
  BOOTSTRAP_REPLICATES,
  buildCandidateOosReturnMatrix,
  buildSearchAdjustment,
  exactOneSidedSignPValue,
  circularMovingBlockMeanSensitivity,
  perLookAlpha,
  choosePboPartitions,
  derivePbo
};
