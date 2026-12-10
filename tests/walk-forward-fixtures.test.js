const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { runWalkForwardRequest } = require("../scripts/lib/walk-forward-runner.js");
const { verifyWalkForwardResult } = require("../scripts/lib/walk-forward-verifier.js");

const fixturesDir = path.join(__dirname, "fixtures", "walk-forward");
const fixtureFiles = fs.readdirSync(fixturesDir).filter((name) => name.endsWith(".json"));

test("at least one deterministic Walk-Forward fixture exists", () => {
  assert.ok(fixtureFiles.length > 0);
});

for (const fileName of fixtureFiles) {
  test(`fixture ${fileName} runs end to end and passes independent verification`, () => {
    const request = JSON.parse(fs.readFileSync(path.join(fixturesDir, fileName), "utf8"));
    const result = runWalkForwardRequest(request);
    assert.equal(result.status, "PASS", JSON.stringify(result.failures, null, 2));
    const verification = verifyWalkForwardResult(request, result);
    assert.equal(verification.status, "PASS", JSON.stringify(verification.errors, null, 2));
  });
}

test("a boundary gap is applied and independently verified in a complete run", () => {
  const request = JSON.parse(fs.readFileSync(path.join(fixturesDir, fixtureFiles[0]), "utf8"));
  request.windows.boundaryGapCandles = 3;
  request.windows.stepCandles = Math.max(request.windows.stepCandles, request.windows.testCandles + 3);
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.windowPlan.boundaryGapCandles, 3);
  for (const { boundaries } of result.windows) {
    if (boundaries.validationStartIndex !== null) {
      assert.equal(boundaries.validationStartIndex - boundaries.trainingEndIndex - 1, 3);
      assert.equal(boundaries.testStartIndex - boundaries.validationEndIndex - 1, 3);
    } else {
      assert.equal(boundaries.testStartIndex - boundaries.trainingEndIndex - 1, 3);
    }
  }
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));
});

test("label purge, separate embargo, and exploration-only disposition are verified in a complete run", () => {
  const request = JSON.parse(fs.readFileSync(path.join(fixturesDir, fixtureFiles[0]), "utf8"));
  request.windows.labelHorizonCandles = 2;
  request.windows.embargoCandles = 1;
  request.windows.requireLabelHorizon = true;
  request.windows.stepCandles = Math.max(request.windows.stepCandles, request.windows.testCandles + 3);
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.researchConclusion, "EXPLORATION_ONLY");
  assert.equal(result.promotionEligible, false);
  assert.equal(result.windowPlan.labelHorizonCandles, 2);
  assert.equal(result.windowPlan.purgeCandles, 2);
  assert.equal(result.windowPlan.embargoCandles, 1);
  assert.equal(result.windowPlan.effectiveGapCandles, 3);
  for (const { boundaries } of result.windows) {
    assert.ok(boundaries.trainingEndIndex + 2 < (boundaries.validationStartIndex ?? boundaries.testStartIndex));
    if (boundaries.validationEndIndex !== null) assert.ok(boundaries.validationEndIndex + 2 < boundaries.testStartIndex);
  }
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));
  const promoted = { ...result, researchConclusion: "PASS", promotionEligible: true };
  const rejected = verifyWalkForwardResult(request, promoted);
  assert.equal(rejected.status, "FAIL");
  assert.ok(rejected.errors.some((error) => error.includes("EXPLORATION_ONLY")));
  assert.ok(rejected.errors.some((error) => error.includes("promotionEligible")));
});

test("changing an untouched final OOS tail cannot change selection or outcomes", () => {
  const request = JSON.parse(fs.readFileSync(path.join(fixturesDir, fixtureFiles[0]), "utf8"));
  request.windows.labelHorizonCandles = 2;
  request.windows.embargoCandles = 1;
  request.windows.requireLabelHorizon = true;
  request.windows.stepCandles = Math.max(request.windows.stepCandles, request.windows.testCandles + 3);
  request.windows.untouchedOosTailCandles = 20;
  request.windows.requireUntouchedOosTail = true;
  const original = runWalkForwardRequest(request);
  assert.equal(original.status, "PASS", JSON.stringify(original.failures));
  const altered = structuredClone(request);
  for (const candle of altered.candles.slice(-20)) {
    for (const key of ["open", "high", "low", "close"]) candle[key] *= 2;
  }
  const result = runWalkForwardRequest(altered);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.notEqual(result.dataset.datasetContentSha256, original.dataset.datasetContentSha256);
  assert.deepEqual(result.windows, original.windows);
  assert.deepEqual(result.aggregate, original.aggregate);
  assert.equal(verifyWalkForwardResult(altered, result).status, "PASS");
});
