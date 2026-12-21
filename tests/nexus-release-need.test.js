"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { judge, classify } = require("../scripts/lib/nexus-release-need");

test("docs, work orders, tests, mobile and NEXUS tooling alone do not need a host release", () => {
  const r = judge(["docs/NEXUS.md", ".aipos/state.yaml", "tests/a.test.js", "apps/mobile/src/x.tsx", "scripts/nexus-flow.js", "scripts/lib/nexus-seal.js", "scripts/validate-aipos-yaml.js"]);
  assert.equal(r.verdict, "NOT_REQUIRED");
});

test("any file the host runs makes a release required", () => {
  for (const f of ["apps/cloud/src/runtime.ts", "packages/storage/src/x.ts", "deploy/unit.service", "tsconfig.base.json", ".github/workflows/paper-host-release.yml"]) {
    assert.equal(judge(["docs/a.md", f]).verdict, "RELEASE_REQUIRED", f);
  }
});

test("dependency files alone need a human look, not a silent pass", () => {
  const r = judge(["pnpm-lock.yaml", "pnpm-workspace.yaml", "docs/a.md"]);
  assert.deepEqual([r.verdict, r.dependencyFiles], ["DEPENDENCY_REVIEW", ["pnpm-lock.yaml", "pnpm-workspace.yaml"]]);
});

test("an unrecognised file is never assumed safe", () => {
  assert.equal(classify("scripts/some-host-job.js"), "UNKNOWN");
  assert.equal(judge(["scripts/some-host-job.js", "docs/a.md"]).verdict, "RELEASE_REQUIRED");
});

test("nothing changed means nothing to release; bad input is ignored", () => {
  assert.equal(judge([]).verdict, "NOT_REQUIRED");
  assert.equal(judge([null, "", 5, "docs/a.md"]).counts.NOT_HOST, 1);
});
