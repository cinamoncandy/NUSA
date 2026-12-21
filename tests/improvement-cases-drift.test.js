"use strict";
// The app's copy of the improvement cases must be exactly what the registry says; editing the registry without regenerating fails here.
const test = require("node:test");
const assert = require("node:assert/strict");
const { main } = require("../scripts/export-improvement-cases");

test("apps/mobile/src/improvementCases.generated.ts is up to date with the registry", () => {
  assert.equal(main(["--check"]), 0, "run node scripts/export-improvement-cases.js");
});
