"use strict";
// A7: static checks of .github/workflows/research-alpha-lab-status-publisher.yml (parsed YAML plus the text of the bash steps). Each assertion fails when the
// property it names is removed from the file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("js-yaml");

const ROOT = path.resolve(__dirname, "..");
const FILE = ".github/workflows/research-alpha-lab-status-publisher.yml";
// Normalised: a Windows checkout is CRLF and these assertions match patterns that contain a literal newline.
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const text = read(FILE);
const doc = yaml.load(text);
const on = doc.on ?? doc[true];
const recorder = yaml.load(read(".github/workflows/research-alpha-lab-cohort1.yml"));
const steps = (job) => doc.jobs[job].steps;
const bashSteps = Object.values(doc.jobs).flatMap((job) => job.steps).filter((step) => typeof step.run === "string");

test("the only trigger is workflow_run completed for the recorder workflow, whose name is the one the recorder file declares", () => {
  assert.deepEqual(Object.keys(on), ["workflow_run"]);
  assert.deepEqual(on.workflow_run, { workflows: [recorder.name], types: ["completed"] });
  assert.equal(recorder.name, "Alpha Lab cohort 1 recorder");
  assert.doesNotMatch(text, /workflow_dispatch|pull_request|pull_request_target|^\s+schedule:|repository_dispatch|push:/m);
});

test("permissions: top-level none, build reads only, publish writes contents only", () => {
  assert.deepEqual(doc.permissions, {});
  assert.deepEqual(doc.jobs.build.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(doc.jobs.publish.permissions, { contents: "write" });
  assert.deepEqual(Object.keys(doc.jobs).sort(), ["build", "publish"]);
  assert.equal(doc.jobs.publish.needs, "build");
});

test("guards: scheduled main runs of this repository only; one publisher at a time, never cancelled", () => {
  const guard = String(doc.jobs.build.if).replace(/\s+/g, " ");
  assert.match(guard, /github\.event\.workflow_run\.event == 'schedule'/);
  assert.match(guard, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(guard, /github\.event\.workflow_run\.repository\.full_name == github\.repository/);
  assert.match(guard, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.deepEqual(doc.concurrency, { group: "alpha-lab-status-publisher", "cancel-in-progress": false });
});

test("every action is pinned to a 40-hex commit sha, the same pins the recorder uses; no secrets, no continue-on-error, no ignored failure", () => {
  const recorderPins = new Set([...read(".github/workflows/research-alpha-lab-cohort1.yml").matchAll(/uses: (\S+@[0-9a-f]{40})/g)].map((m) => m[1]));
  const uses = [...text.matchAll(/^\s+uses: (\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length >= 7);
  for (const use of uses) {
    assert.match(use, /@[0-9a-f]{40}$/, use);
    assert.ok(recorderPins.has(use), `${use} is a pin the recorder already uses`);
  }
  assert.match(text, /# v4/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /continue-on-error/);
  assert.doesNotMatch(text, /\|\|\s*true/);
  assert.doesNotMatch(text, /\b(curl|wget)\b/);
});

test("every bash step starts with set -euo pipefail", () => {
  assert.ok(bashSteps.length >= 4);
  for (const step of bashSteps) {
    assert.equal(step.shell, "bash", step.name);
    assert.match(step.run.trimStart(), /^set -euo pipefail\n/, step.name);
  }
  assert.match(text, /^\s+set -euo pipefail\n\s+rm -rf "\$WORK_DIR"/m, "the generated push script too");
});

test("build checks out main without credentials; only publish keeps them, and only publish pushes", () => {
  const checkout = (job) => steps(job).find((step) => String(step.uses).startsWith("actions/checkout@"));
  assert.equal(checkout("build").with["persist-credentials"], false);
  assert.equal(checkout("build").with.ref, "main");
  assert.equal(checkout("build").with["fetch-depth"], 0, "history is needed for the schedule commit and the ancestry check");
  assert.notEqual(checkout("publish").with["persist-credentials"], false);
  const build = JSON.stringify(doc.jobs.build);
  assert.doesNotMatch(build, /git push|git commit/);
});

test("the only ref ever pushed is alpha-lab-status, fast-forward: no force, no tag, no release, nothing on main", () => {
  const pushes = [...text.matchAll(/git [^\n]*\bpush\b[^\n]*/g)].map((m) => m[0].trim());
  assert.deepEqual(pushes, ['git -C "$WORK_DIR" push origin HEAD:refs/heads/alpha-lab-status']);
  assert.doesNotMatch(text, /--force|--force-with-lease|push -f|git tag|gh release|git push origin main|HEAD:main|\+refs/);
  assert.match(text, /git -C "\$WORK_DIR" add status-v2\.json publication\.json/, "exactly the two files are added");
  assert.match(text, /checkout --orphan alpha-lab-status/, "created as an orphan branch when absent");
  assert.match(text, /test "\$\(ls "\$OUT_DIR" \| sort \| tr '\\n' ' '\)" = "publication\.json status-v2\.json "/, "the publish job handles exactly two files");
});

test("the publish job verifies the two files again with the script from main before it writes, and retries once", () => {
  const run = steps("publish").map((step) => step.run ?? "").join("\n");
  assert.match(run, /status-publisher\.js verify --status "\$OUT_DIR\/status-v2\.json" --publication "\$OUT_DIR\/publication\.json"/);
  assert.ok(run.indexOf("status-publisher.js verify") < run.indexOf("push-status.sh"));
  assert.match(run, /fetching the branch once and retrying once/);
  assert.equal((run.match(/bash "\$RUNNER_TEMP\/push-status\.sh"/g) ?? []).length, 2, "one attempt and one retry");
});

test("the build step runs the publisher script and the workflow holds no second copy of its checks", () => {
  const run = steps("build").map((step) => step.run ?? "").join("\n");
  assert.match(run, /node scripts\/alpha-lab\/status-publisher\.js build --in "\$IN_DIR" --out "\$OUT_DIR"/);
  assert.doesNotMatch(text, /REGISTRY_INCOMPLETE|COHORT1_CHECKPOINT \(|sha256sum/, "completeness and provenance live in the script only");
  const upload = steps("build").find((step) => String(step.uses).startsWith("actions/upload-artifact@"));
  assert.equal(upload.with["retention-days"], 1);
  assert.equal(upload.with["if-no-files-found"], "error");
});

test("trusted inputs only: the run event comes from the payload file, the registration bytes from the artifact's own commit, run metadata from the REST API", () => {
  assert.match(text, /jq '\.workflow_run \| \{id, conclusion, created_at, run_attempt, head_sha\}' "\$GITHUB_EVENT_PATH"/);
  assert.match(text, /git show "\$OBS_HEAD_SHA:docs\/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1\.md"/);
  assert.match(text, /gh api "repos\/\$GITHUB_REPOSITORY\/actions\/runs\/\$stored_id"/);
  assert.doesNotMatch(text, /unzip -d|tar -x|\beval\b|source "/, "the artifact is never extracted into a path the workflow chooses or executed");
});

test("no host, network or deployment setting is touched by this workflow", () => {
  assert.doesNotMatch(text, /ssh|scp|rsync|oracle|NUSA_|allow-list|allowlist|raw\.githubusercontent/i);
});

test("the committed workflow authority map declares exactly the publish job's contents write, and nothing wider, for this workflow", () => {
  const map = JSON.parse(read(".github/workflow-authority-map.json"));
  const mine = Object.entries(map.jobs).filter(([id]) => id.startsWith("research-alpha-lab-status-publisher.yml:"));
  assert.deepEqual(mine, [["research-alpha-lab-status-publisher.yml:publish", { write: ["contents"], secrets: false, environment: null }]],
    "the build job holds no write authority and so has no entry");
});
