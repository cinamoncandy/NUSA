const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(
  path.join(__dirname, "..", "scripts", "lib", "parameter-robustness-runner.js"),
  "utf8"
);

test("parameter robustness OOS uses only each window's training segment for warm-up", () => {
  const helper = source.match(/function runScoredOosBacktest\([\s\S]*?\n\}/)?.[0];
  assert.ok(helper, "the shared OOS backtest helper must exist");
  assert.match(
    helper,
    /warmupPoints:\s*points\.slice\(boundary\.trainingStartIndex,\s*boundary\.trainingEndIndex \+ 1\)/
  );
  assert.doesNotMatch(
    helper,
    /warmupPoints:\s*points\.slice\(0,\s*boundary\.testStartIndex\)/,
    "purge and embargo gaps must not be fed into the warm-up"
  );

  const callSites = source.match(
    /plan\.map\(\(boundary\) => runScoredOosBacktest\(modules,\s*(?:evaluationPoints|points),\s*boundary,\s*factory,\s*execConfig\)\)/g
  ) ?? [];
  assert.equal(callSites.length, 2, "legacy SMA and generic family OOS paths must share the planned-window helper");
  assert.match(
    source,
    /const evaluationPoints = oosWindowPlan\s*\?\s*points\.slice\(0,\s*oosWindowPlan\.evaluationCandleCount\)\s*:\s*points/,
    "the reserved untouched tail must be excluded from all OOS candidate evaluation"
  );
});
