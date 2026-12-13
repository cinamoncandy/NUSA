"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildCandidateOosReturnMatrix,
  buildSearchAdjustment,
  exactOneSidedSignPValue,
  circularMovingBlockMeanSensitivity,
  perLookAlpha
} = require("../scripts/lib/alpha-gauntlet-search-adjustment.js");
const { compareExpectedAdjustment } = require("../scripts/lib/alpha-gauntlet-search-adjustment-verifier.js");
const searchAdjustedEvidence = require("../dist/apps/desktop/src/cloud/researchSearchAdjustedEvidence.js");

const pboModule = {
  estimateProbabilityBacktestOverfitting({ partitions, strategies }) {
    return {
      probabilityBacktestOverfitting: 0.5,
      strategyCount: strategies.length,
      observationCount: strategies[0].returns.length,
      partitions,
      splitCount: 6,
      overfitSplitCount: 3,
      medianLogit: 0
    };
  }
};

function matrixFor(series) {
  const indices = series[0].returns.map((_, index) => index);
  return buildCandidateOosReturnMatrix(series, indices, series.length);
}

test("cumulative alpha spending reports no exploratory signal for synthetic null candidates", () => {
  const returns = [0.01, -0.01, 0.02, -0.02, 0.01, -0.01, 0.02, -0.02];
  const matrix = matrixFor(Array.from({ length: 6 }, (_, index) => ({ candidateId: `null-${index}`, returns })));
  const result = buildSearchAdjustment({ matrix, priorDeclaredLookCount: 0, currentDeclaredLookCount: 6, runStatus: "PASS", pboModule });

  assert.equal(result.status, "COMPUTED_EXPLORATORY_DIAGNOSTIC");
  assert.equal(result.priorLookCountSource, "CALLER_SUPPLIED_PRIOR_LOOK_COUNT");
  assert.deepEqual(result.familywise.statisticalSignals, []);
  assert.equal(result.familywise.candidateTests.length, 6);
  assert.ok(result.familywise.candidateTests.every((candidate) => candidate.pValue > candidate.alphaThreshold));
  assert.equal(result.pbo.status, "AVAILABLE_EXPLORATORY_DIAGNOSTIC");
  assert.equal(result.inferenceUse, "EXPLORATORY_ONLY_NOT_CONFIRMATORY_NOT_PROMOTION_ELIGIBLE");
});

test("conditional sign-test evidence is not emitted as a signal while window independence is unverified", () => {
  const matrix = matrixFor([
    { candidateId: "planted", returns: [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08] },
    { candidateId: "null", returns: [0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01] }
  ]);
  const result = buildSearchAdjustment({ matrix, priorDeclaredLookCount: 0, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule });

  assert.ok(Math.abs(result.familywise.candidateTests[0].pValue - 1 / 256) < 1e-15);
  assert.equal(result.familywise.candidateTests[0].pValueMethod, "EXACT_ONE_SIDED_SIGN_TEST_CONDITIONAL_ON_IID_OOS_WINDOW_SIGNS");
  assert.ok(result.familywise.candidateTests[0].pValue <= perLookAlpha(1));
  assert.equal(result.familywise.candidateTests[0].signalEligibility, "BLOCKED_UNVERIFIED_IID_OOS_WINDOW_SIGNS");
  assert.equal(result.familywise.signalEligibility, "BLOCKED_UNVERIFIED_IID_OOS_WINDOW_SIGNS");
  assert.deepEqual(result.familywise.statisticalSignals, []);

  const afterPriorSearch = buildSearchAdjustment({ matrix, priorDeclaredLookCount: 20, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule });
  assert.equal(afterPriorSearch.familywise.candidateTests[0].lookOrdinal, 21);
  assert.equal(afterPriorSearch.familywise.candidateTests[1].lookOrdinal, 22);
  assert.equal(afterPriorSearch.priorLookCountSource, "CALLER_SUPPLIED_PRIOR_LOOK_COUNT");
  assert.ok(afterPriorSearch.familywise.candidateTests[0].alphaThreshold < result.familywise.candidateTests[0].alphaThreshold);
  assert.deepEqual(afterPriorSearch.familywise.statisticalSignals, []);
});

test("caller-supplied provenance strings cannot forge a verified ledger source", () => {
  const matrix = matrixFor([
    { candidateId: "a", returns: [0.01, -0.01, 0.02, -0.02, 0.01, -0.01, 0.02, -0.02] },
    { candidateId: "b", returns: [-0.01, 0.01, -0.02, 0.02, -0.01, 0.01, -0.02, 0.02] }
  ]);
  const result = buildSearchAdjustment({
    matrix,
    priorDeclaredLookCount: 20,
    currentDeclaredLookCount: 2,
    runStatus: "PASS",
    priorLookCountSource: "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER",
    pboModule
  });
  const errors = compareExpectedAdjustment({
    actual: result,
    matrix,
    declaredCount: 2,
    runStatus: "PASS",
    priorDeclaredLookCount: 20,
    priorLookCountFallbackRows: 0,
    priorLookCountSource: "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER",
    pboModule
  });
  assert.equal(result.priorLookCountSource, "CALLER_SUPPLIED_PRIOR_LOOK_COUNT");
  assert.deepEqual(errors, []);
  assert.ok(compareExpectedAdjustment({
    actual: { ...result, priorLookCountSource: "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER" },
    matrix,
    declaredCount: 2,
    runStatus: "PASS",
    priorDeclaredLookCount: 20,
    priorLookCountFallbackRows: 0,
    priorLookCountSource: "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER",
    pboModule
  }).some((message) => message.includes("searchAdjustment")));
});

test("degenerate candidate returns do not expose a sign-test p-value", () => {
  const matrix = matrixFor([
    { candidateId: "constant-positive", returns: Array(8).fill(0.1) },
    { candidateId: "variable", returns: [0.02, -0.01, 0.03, -0.02, 0.01, -0.03, 0.04, -0.01] }
  ]);
  const result = buildSearchAdjustment({ matrix, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule });
  const candidate = result.familywise.candidateTests[0];
  assert.equal(candidate.dependenceSensitivity.status, "NOT_ESTIMABLE_DEGENERATE_SERIES");
  assert.equal(candidate.pValue, null);
  assert.equal(candidate.belowSpendThreshold, false);
  assert.equal(candidate.status, "NOT_ESTIMABLE_DEGENERATE_SERIES");
  assert.equal(result.familywise.testedCandidateCount, 1);
  assert.deepEqual(compareExpectedAdjustment({
    actual: result,
    matrix,
    declaredCount: 2,
    runStatus: "PASS",
    priorDeclaredLookCount: 0,
    priorLookCountFallbackRows: 0,
    pboModule
  }), []);
});

test("block-bootstrap sensitivity uses ordered windows and exposes dependence assumptions", () => {
  const clusteredNull = [0.01, 0.01, 0.01, 0.01, -0.01, -0.01, -0.01, -0.01];
  const sensitivity = circularMovingBlockMeanSensitivity(clusteredNull, 1);
  assert.equal(sensitivity.status, "COMPUTED_EXPLORATORY_SENSITIVITY");
  assert.deepEqual(sensitivity.blockLengths, [1, 2, 4]);
  assert.equal(sensitivity.replicateCount, 5000);
  assert.ok(sensitivity.maximumTailFraction > 0.05);

  const matrix = matrixFor([
    { candidateId: "clustered-null", returns: clusteredNull },
    { candidateId: "null-copy", returns: clusteredNull }
  ]);
  const result = buildSearchAdjustment({ matrix, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule });
  assert.match(result.familywise.method, /EXACT_ONE_SIDED_SIGN_TEST/);
  assert.ok(result.assumptions.some((assumption) => assumption.includes("INDEPENDENT_OOS_WINDOW_SIGNS")));
  assert.ok(result.assumptions.some((assumption) => assumption.includes("LOCAL_STATIONARITY")));
  assert.ok(result.assumptions.some((assumption) => assumption.includes("SENSITIVITY_ENVELOPE")));
  assert.deepEqual(result.familywise.statisticalSignals, []);
});

test("the existing CSCV implementation produces a bounded PBO diagnostic from the candidate matrix", () => {
  const matrix = matrixFor([
    { candidateId: "steady", returns: [0.01, -0.005, 0.012, -0.004, 0.008, -0.003, 0.011, -0.002] },
    { candidateId: "volatile", returns: [-0.02, 0.04, -0.03, 0.05, -0.02, 0.04, -0.03, 0.05] }
  ]);
  const result = buildSearchAdjustment({ matrix, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule: searchAdjustedEvidence });
  assert.equal(result.pbo.status, "AVAILABLE_EXPLORATORY_DIAGNOSTIC");
  assert.ok(result.pbo.probabilityBacktestOverfitting >= 0 && result.pbo.probabilityBacktestOverfitting <= 1);
  assert.equal(result.pbo.strategyCount, 2);
  assert.equal(result.pbo.observationCount, 8);
});

test("incomplete matrices and short OOS histories fail closed without p-values", () => {
  const incomplete = buildCandidateOosReturnMatrix([
    { candidateId: "a", returns: [0.1, 0.2] },
    { candidateId: "b", returns: [0.1] }
  ], [0, 1], 2);
  assert.equal(incomplete, null);
  const shortMatrix = matrixFor([
    { candidateId: "a", returns: Array(7).fill(0.1) },
    { candidateId: "b", returns: Array(7).fill(-0.1) }
  ]);
  const result = buildSearchAdjustment({ matrix: shortMatrix, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule });
  assert.equal(result.status, "NOT_ESTIMABLE_INSUFFICIENT_WINDOWS");
  assert.ok(result.familywise.candidateTests.every((candidate) => candidate.pValue === null));
  assert.deepEqual(result.familywise.statisticalSignals, []);
});

test("independent adjustment verifier rejects an altered return matrix or prior look count", () => {
  const matrix = matrixFor([
    { candidateId: "a", returns: Array(8).fill(0.01) },
    { candidateId: "b", returns: Array(8).fill(-0.01) }
  ]);
  const result = buildSearchAdjustment({ matrix, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule });
  const verify = (candidateMatrix, prior = 0) => compareExpectedAdjustment({
    actual: result,
    matrix: candidateMatrix,
    declaredCount: 2,
    runStatus: "PASS",
    priorDeclaredLookCount: prior,
    priorLookCountFallbackRows: 0,
    pboModule
  });
  assert.deepEqual(verify(matrix), []);
  const altered = structuredClone(matrix);
  altered.candidates[0].netWindowReturns[0] = 0.5;
  assert.ok(verify(altered).some((message) => message.includes("searchAdjustment")));
  assert.ok(verify(matrix, 3).some((message) => message.includes("searchAdjustment")));
});

test("sign-test keeps zero-return ties in the non-positive side of the null", () => {
  assert.equal(exactOneSidedSignPValue(Array(7).fill(0.1)), null);
  assert.equal(exactOneSidedSignPValue([0, 0, 0, 0, 0, 0, 0, 0]), 1);
  assert.ok(Math.abs(exactOneSidedSignPValue([1, 1, 1, 1, 1, 1, 1, 0]) - 9 / 256) < 1e-15);
  assert.ok(Math.abs(exactOneSidedSignPValue([1, 1, 1, 1, 1, 1, 1, 1]) - 1 / 256) < 1e-15);
  assert.equal(exactOneSidedSignPValue([1, 1, 1, 1, 1, 1, 1, "bad"]), null);
});

test("block-bootstrap sensitivity fails closed on invalid or degenerate series", () => {
  assert.equal(circularMovingBlockMeanSensitivity(Array(7).fill(0.1), 1), null);
  assert.equal(circularMovingBlockMeanSensitivity([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, "bad"], 1), null);
  assert.equal(circularMovingBlockMeanSensitivity(Array(8).fill(0.1), 0), null);
  const degenerate = circularMovingBlockMeanSensitivity(Array(8).fill(0.1), 1);
  assert.equal(degenerate.status, "NOT_ESTIMABLE_DEGENERATE_SERIES");
  assert.equal(degenerate.maximumTailFraction, null);
});
