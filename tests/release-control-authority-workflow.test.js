"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const ROOT = path.join(__dirname, "..");
const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/autopilot-deterministic-audit-release.yml"), "utf8").replace(/\r\n/g, "\n");
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

function runBlock(stepName, tempRoot, extraEnv = {}) {
  const marker = `- name: ${stepName}`;
  const start = workflow.indexOf(marker);
  assert.ok(start >= 0, `missing workflow step: ${stepName}`);
  const runStart = workflow.indexOf("        run: |\n", start);
  assert.ok(runStart > start, `missing run block: ${stepName}`);
  const bodyStart = runStart + "        run: |\n".length;
  const nextStep = workflow.indexOf("\n      - name:", bodyStart);
  assert.ok(nextStep > bodyStart, `missing next step after: ${stepName}`);
  const script = workflow.slice(bodyStart, nextStep).split(/\r?\n/).map((line) => line.startsWith("          ") ? line.slice(10) : line).join("\n");
  const file = path.join(tempRoot, "step.sh");
  fs.writeFileSync(file, script);
  const result = spawnSync("bash", [file], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${path.join(tempRoot, "bin")}:${process.env.PATH}`,
      RUNNER_TEMP: tempRoot,
      GITHUB_REPOSITORY: "owner/repo",
      PR_NUMBER: "17",
      EXPECTED_HEAD: HEAD,
      AUDITED_BASE: BASE,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_API_URL: "https://api.github.com",
      GITHUB_RUN_ID: "321",
      GH_STUB_ROOT: ROOT,
      GH_STUB_LOG: path.join(tempRoot, "gh.log"),
      ...extraEnv
    }
  });
  return { ...result, script };
}

function setup() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "release-control-workflow-"));
  fs.mkdirSync(path.join(tempRoot, "bin"));
  fs.writeFileSync(path.join(tempRoot, "bin", "gh"), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$GH_STUB_LOG"
case "$*" in
  *"contents/config/release-control.json?ref=$AUDITED_BASE"*) if [ "\${GH_STUB_FAIL_CONFIG_READ:-}" = "true" ]; then exit 22; fi; cat "$GH_STUB_ROOT/config/release-control.json" ;;
  *"contents/scripts/release-control-check.js?ref=$AUDITED_BASE"*) cat "$GH_STUB_ROOT/scripts/release-control-check.js" ;;
  *"contents/scripts/release-control-gate.js?ref=$AUDITED_BASE"*) cat "$GH_STUB_ROOT/scripts/release-control-gate.js" ;;
  *"branches/main"*) printf '%s\\n' "$GH_STUB_MAIN_SHA" ;;
  *"--method POST"*"/statuses/$EXPECTED_HEAD"*) cat "$GH_STUB_STATUS_JSON" ;;
  *"/commits/$EXPECTED_HEAD/statuses?per_page=100"*) cat "$GH_STUB_STATUS_JSON" ;;
  *) echo "unexpected synthetic gh route" >&2; exit 94 ;;
esac
`);
  fs.chmodSync(path.join(tempRoot, "bin", "gh"), 0o755);
  return tempRoot;
}

test("the extracted first gate executes the real helper against two audited-base reads and ignores an unavailable Worker", () => {
  const dir = setup();
  try {
    const result = runBlock("Enforce authoritative release-control gate 1 from audited base", dir, { WORKER_DECISION: "UNAVAILABLE", GH_STUB_MAIN_SHA: BASE });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /decision=CLEAR code=RELEASE_CONTROL_CLEAR worker=WORKER_UNREACHABLE/);
    const routes = fs.readFileSync(path.join(dir, "gh.log"), "utf8");
    assert.equal((routes.match(/contents\/config\/release-control\.json\?ref=/g) || []).length, 2);
    assert.match(routes, /contents\/scripts\/release-control-gate\.js\?ref=/);
    const refs = routes.match(/\?ref=[a-f0-9]{40}/g) || [];
    assert.ok(refs.length >= 4);
    assert.ok(refs.every((ref) => ref === `?ref=${BASE}`));
    assert.ok(routes.lastIndexOf("contents/config/release-control.json") < routes.indexOf("branches/main"), "main is read after both control-file reads");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the extracted authoritative gate fails closed if either audited-base control-file read fails", () => {
  const dir = setup();
  try {
    const result = runBlock("Enforce authoritative release-control gate 1 from audited base", dir, {
      WORKER_DECISION: "UNAVAILABLE",
      GH_STUB_MAIN_SHA: BASE,
      GH_STUB_FAIL_CONFIG_READ: "true"
    });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /decision=CLEAR/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the extracted gate rejects a moved main head and a validated Worker refusal", () => {
  for (const [decision, mainSha, expectedCode] of [
    ["UNAVAILABLE", "c".repeat(40), "STALE_BASE"],
    ["BLOCK", BASE, "WORKER_DISAGREES_BLOCK"]
  ]) {
    const dir = setup();
    try {
      const result = runBlock("Enforce authoritative release-control gate 1 from audited base", dir, { WORKER_DECISION: decision, GH_STUB_MAIN_SHA: mainSha });
      assert.equal(result.status, 1);
      assert.match(result.stdout, new RegExp(`decision=BLOCK code=${expectedCode}`));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("the exact workflow status invalidation and cleanup blocks read back their failure status id", () => {
  for (const stepName of [
    "Revoke any prior same-head release authorization before gates",
    "Revoke authorization unless exact-head merge is verified"
  ]) {
    const dir = setup();
    try {
      const status = {
        id: 99,
        state: "failure",
        context: "nusa/release-authorized",
        target_url: "https://github.com/owner/repo/actions/runs/321",
        url: `https://api.github.com/repos/owner/repo/statuses/${HEAD}`,
        creator: { login: "nusa-release-authority[bot]" }
      };
      const statusPath = path.join(dir, "status.json");
      fs.writeFileSync(statusPath, JSON.stringify(status));
      const result = runBlock(stepName, dir, {
        AUTH_CONTEXT: "nusa/release-authorized",
        AUTH_GH_TOKEN: "synthetic-token",
        GH_STUB_STATUS_JSON: statusPath
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /invalidated and re-read|Invalidated .* because the audited exact-head merge did not verify/);
      const routes = fs.readFileSync(path.join(dir, "gh.log"), "utf8");
      assert.equal(routes.split(/\r?\n/).filter((line) => line.includes("/statuses/") || line.includes("/statuses?")).length, 2, stepName);
      assert.match(routes, new RegExp(`/commits/${HEAD}/statuses\\?per_page=100`));
      assert.doesNotMatch(result.stdout, /synthetic-token/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("release runs are serialized by dispatch identity or merge-group SHA and unverified admission is revoked", () => {
  assert.match(workflow, /group: deterministic-audit-release-\$\{\{ github\.event\.merge_group\.head_sha \|\| github\.event\.client_payload\.dedupe_key \|\| github\.run_id \}\}\s+cancel-in-progress: false/);
  assert.match(workflow, /group: deterministic-release-main\s+cancel-in-progress: false/);
  assert.match(workflow, /if: \$\{\{ always\(\) && steps\.authorize\.outputs\.authorization_attempted == 'true' && steps\.merge\.outputs\.merged_main == '' \}\}/);
  assert.match(workflow, /Enqueue audited PR into GitHub merge queue/);
  assert.match(workflow, /merge_group_authorization:/);
});
