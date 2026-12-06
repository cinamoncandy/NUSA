"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildCandidateOosReturnMatrix,
  buildSearchAdjustment,
  exactOneSidedSignPValue,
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
  assert.deepEqual(result.familywise.statisticalSignals, []);
  assert.equal(result.familywise.candidateTests.length, 6);
  assert.ok(result.familywise.candidateTests.every((candidate) => candidate.pValue > candidate.alphaThreshold));
  assert.equal(result.pbo.status, "AVAILABLE_EXPLORATORY_DIAGNOSTIC");
  assert.equal(result.inferenceUse, "EXPLORATORY_ONLY_NOT_CONFIRMATORY_NOT_PROMOTION_ELIGIBLE");
});

test("a planted positive control is detected only at its cumulative alpha-spending ordinal", () => {
  const matrix = matrixFor([
    { candidateId: "planted", returns: Array(8).fill(0.01) },
    { candidateId: "null", returns: [0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01] }
  ]);
  const result = buildSearchAdjustment({ matrix, priorDeclaredLookCount: 0, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule });

  assert.ok(Math.abs(result.familywise.candidateTests[0].pValue - 1 / 256) < 1e-15);
  assert.ok(result.familywise.candidateTests[0].pValue <= perLookAlpha(1));
  assert.deepEqual(result.familywise.statisticalSignals, ["planted"]);

  const afterPriorSearch = buildSearchAdjustment({ matrix, priorDeclaredLookCount: 10, currentDeclaredLookCount: 2, runStatus: "PASS", pboModule });
  assert.equal(afterPriorSearch.familywise.candidateTests[0].lookOrdinal, 11);
  assert.equal(afterPriorSearch.familywise.candidateTests[1].lookOrdinal, 12);
  assert.ok(afterPriorSearch.familywise.candidateTests[0].alphaThreshold < result.familywise.candidateTests[0].alphaThreshold);
  assert.deepEqual(afterPriorSearch.familywise.statisticalSignals, []);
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
