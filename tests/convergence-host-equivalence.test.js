"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const { evaluateHostEquivalence, MAX_FILES } = require("../scripts/lib/host-equivalence");

const HOST = "a".repeat(40); const EXPECTED = "b".repeat(40);
const deploy = (over = {}) => ({ runId: 7, headSha: HOST, backupSucceeded: true, releaseSucceeded: true, ...over });
const cmp = (files, status = "ahead") => ({ status, files });

test("the exact released SHA is trivially equivalent and needs no comparison", () => {
  assert.deepEqual(evaluateHostEquivalence({ expectedSha: HOST, latestDeploy: deploy(), compare: null }), { equivalent: true, reason: "EXACT_SHA_DEPLOYED", hostSha: HOST, hostRunId: 7, changedFiles: 0 });
});

test("only files the host does not run since the deployed SHA: equivalent", () => {
  const r = evaluateHostEquivalence({ expectedSha: EXPECTED, latestDeploy: deploy(), compare: cmp(["docs/x.md", ".aipos/work-orders/WO-1.yaml", "tests/a.test.js", "apps/mobile/src/learningView.tsx", "scripts/nexus-ship.js"]) });
  assert.equal(r.equivalent, true);
  assert.equal(r.reason, "ONLY_NON_HOST_FILES_CHANGED");
  assert.equal(r.changedFiles, 5);
});

test("anything the host runs, anything unknown, and any dependency change is NOT equivalent", () => {
  for (const [file, reason] of [["apps/cloud/src/runtime.ts", "HOST_RUNS_CHANGED_CODE_RELEASE_REQUIRED"], ["packages/storage/src/index.ts", "HOST_RUNS_CHANGED_CODE_RELEASE_REQUIRED"], ["deploy/oracle/nusa-release-step.sh", "HOST_RUNS_CHANGED_CODE_RELEASE_REQUIRED"], ["scripts/sqlite-backup.js", "HOST_RUNS_CHANGED_CODE_RELEASE_REQUIRED"], ["somewhere/new-file.txt", "HOST_RUNS_CHANGED_CODE_RELEASE_REQUIRED"], ["package.json", "HOST_RUNS_CHANGED_CODE_DEPENDENCY_REVIEW"], [".github/workflows/paper-host-release.yml", "HOST_RUNS_CHANGED_CODE_RELEASE_REQUIRED"]]) {
    const r = evaluateHostEquivalence({ expectedSha: EXPECTED, latestDeploy: deploy(), compare: cmp(["docs/x.md", file]) });
    assert.equal(r.equivalent, false, file);
    assert.equal(r.reason, reason, file);
  }
});

test("every missing or doubtful fact means not equivalent", () => {
  const ok = { expectedSha: EXPECTED, latestDeploy: deploy(), compare: cmp(["docs/x.md"]) };
  assert.equal(evaluateHostEquivalence(ok).equivalent, true);
  assert.equal(evaluateHostEquivalence({ ...ok, expectedSha: "main" }).reason, "EXPECTED_SHA_INVALID");
  assert.equal(evaluateHostEquivalence({ ...ok, latestDeploy: null }).reason, "NO_SUCCESSFUL_HOST_DEPLOYMENT");
  assert.equal(evaluateHostEquivalence({ ...ok, latestDeploy: deploy({ headSha: "zz" }) }).reason, "HOST_SHA_INVALID");
  assert.equal(evaluateHostEquivalence({ ...ok, latestDeploy: deploy({ backupSucceeded: false }) }).reason, "LATEST_RUN_DID_NOT_DEPLOY", "a stage-only run (backup skipped) is not a deployment");
  assert.equal(evaluateHostEquivalence({ ...ok, latestDeploy: deploy({ releaseSucceeded: false }) }).reason, "LATEST_RUN_DID_NOT_DEPLOY");
  assert.equal(evaluateHostEquivalence({ ...ok, compare: null }).reason, "COMPARE_UNAVAILABLE");
  assert.equal(evaluateHostEquivalence({ ...ok, compare: cmp(["docs/x.md"], "behind") }).reason, "HOST_NOT_ANCESTOR_OF_EXPECTED");
  assert.equal(evaluateHostEquivalence({ ...ok, compare: cmp(["docs/x.md"], "diverged") }).reason, "HOST_NOT_ANCESTOR_OF_EXPECTED");
  assert.equal(evaluateHostEquivalence({ ...ok, compare: cmp(Array.from({ length: MAX_FILES }, (_, i) => `docs/f${i}.md`)) }).reason, "FILE_LIST_MAY_BE_TRUNCATED");
});

const receipt = fs.readFileSync(path.join(__dirname, "..", ".github/workflows/deployment-convergence-receipt.yml"), "utf8").replace(/\r\n/g, "\n");

test("the receipt keeps the exact-release field, adds the equivalence basis, and still never claims Release completion", () => {
  assert.match(receipt, /oracle_paper_release: \{ pass: \$paper_host_ok, run_id: \$paper_host_run_id \}/, "schema v2 field unchanged");
  assert.match(receipt, /oracle_paper_release_equivalence: \$host_equivalence/);
  assert.match(receipt, /convergence_basis: \$convergence_basis/);
  assert.match(receipt, /CONVERGENCE_BASIS=EQUIVALENT_HOST_RELEASE/);
  assert.match(receipt, /\$paper_ok && \$paper_host_effective && \$android_ok && \$windows_ok/, "every other exact-main proof is still required");
  assert.doesNotMatch(receipt, /RELEASE_STATUS=RELEASE_COMPLETE/);
  assert.match(receipt, /ref: main/, "the classifier is read from protected main");
  assert.match(receipt, /if \[ -z "\$PAPER_HOST_RUN_ID" \]; then/, "equivalence is only evaluated when there is no exact-SHA release");
});

test("the receipt step turns the equivalence answer into the right basis and gate (the workflow's own lines, run with a stubbed classifier)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-equiv-"));
  try {
    const lines = receipt.split("\n").map((l) => l.replace(/^ {10}/, ""));
    const start = lines.findIndex((l) => l.startsWith("HOST_EQUIVALENCE='"));
    const end = lines.findIndex((l, i) => i > start && l === "fi");
    assert.ok(start >= 0 && end > start, "evaluation block present");
    const evalBlock = lines.slice(start, end + 1).join("\n");
    const gate = ["paper_host_ok=false", "host_equivalent=false", "paper_host_effective=false", '[ -n "$PAPER_HOST_RUN_ID" ] && paper_host_ok=true',
      "[ \"$(printf '%s' \"$HOST_EQUIVALENCE\" | jq -r '.equivalent')\" = \"true\" ] && host_equivalent=true", "if $paper_host_ok || $host_equivalent; then paper_host_effective=true; fi",
      "CONVERGENCE_BASIS=EXACT_HOST_RELEASE", "if ! $paper_host_ok && $host_equivalent; then CONVERGENCE_BASIS=EQUIVALENT_HOST_RELEASE; fi"];
    for (const line of gate) assert.ok(lines.includes(line), `workflow line present: ${line}`);
    const harness = (answer, exactRunId) => {
      fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
      fs.writeFileSync(path.join(dir, "scripts/convergence-host-equivalence.js"), `console.log(${JSON.stringify(JSON.stringify(answer))});`);
      return `set -euo pipefail\ncd '${dir.replace(/\\/g, "/")}'\nEXPECTED_SHA=${"c".repeat(40)}\nPAPER_HOST_RUN_ID='${exactRunId}'\n${evalBlock}\n${gate.join("\n")}\necho "$paper_host_ok $host_equivalent $paper_host_effective $CONVERGENCE_BASIS"`;
    };
    const out = (answer, exactRunId) => { const r = spawnSync("bash", ["-c", harness(answer, exactRunId)], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    assert.equal(out({ equivalent: true, reason: "ONLY_NON_HOST_FILES_CHANGED" }, ""), "false true true EQUIVALENT_HOST_RELEASE");
    assert.equal(out({ equivalent: false, reason: "HOST_RUNS_CHANGED_CODE_RELEASE_REQUIRED" }, ""), "false false false EXACT_HOST_RELEASE");
    assert.equal(out({ equivalent: true }, "123"), "true false true EXACT_HOST_RELEASE", "an exact-SHA release is not re-evaluated and keeps the exact basis");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
