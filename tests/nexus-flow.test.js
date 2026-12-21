"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const flow = require("../scripts/nexus-flow");
const runRecord = require("../scripts/lib/nexus-run");

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-flow-"));
  fs.mkdirSync(path.join(root, ".aipos/work-orders"), { recursive: true });
  fs.mkdirSync(path.join(root, ".aipos/nexus"), { recursive: true });
  fs.writeFileSync(path.join(root, "src.txt"), "v1");
  fs.writeFileSync(path.join(root, ".aipos/work-orders/WO-T-1-demo.yaml"), "schema_version: 1\nid: WO-T-1\ntitle: Demo release check\nchange: check the release sha\nscope:\n  - src.txt\n");
  fs.writeFileSync(path.join(root, ".aipos/nexus/registry.yaml"), "schema_version: 1\nentries:\n  - id: release-sha-lesson\n    kind: LESSON\n    status: CANDIDATE\n    origin: MANUAL\n    trigger: release check sha mismatch seen\n    guidance: read the sha from the log not the ref\n    evidence: []\n");
  const state = { head: "c".repeat(40), calls: [], statuses: [] };
  const git = (args) => (args.includes("--abbrev-ref") ? "claude/demo" : args[0] === "rev-parse" ? state.head : "");
  const exec = (cmd, args) => { state.calls.push([cmd, ...args]); const next = state.statuses.shift(); if (next === "THROW") throw new Error("killed"); return { status: next ?? 0 }; };
  const run = (argv, extra = {}) => { try { return flow.main(argv, { root, git, exec, now: Date.now(), ...extra }); } catch (error) { return { exit: 99, out: { thrown: error.message } }; } };
  const start = (extra = []) => run(["start", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "build,release", "--no-lease", "--retries", "5", "--minutes", "60", ...extra]);
  return { root, state, run, start, file: (suffix) => path.join(root, ".aipos/runs", `demo-run${suffix}`) };
}
const step = (s, name, ...cmd) => s.run(["step", "--run", "demo-run", "--step", name, "--", ...cmd]);

test("start creates the record with both guards, the ledger, the loop, the context and the matching lessons in one call", () => {
  const s = sandbox();
  try {
    const started = s.start();
    assert.equal(started.exit, 0);
    assert.deepEqual(started.out.guards, ["budget", "loop"]);
    assert.deepEqual(started.out.lessons, [{ id: "release-sha-lesson", status: "CANDIDATE" }]);
    for (const f of [".json", ".budget.json", ".loop.json", ".context.json"]) assert.ok(fs.existsSync(s.file(f)), f);
    assert.equal(JSON.parse(fs.readFileSync(s.file(".json"), "utf8")).guards.join(), "budget,loop");
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("normal run: a step executes once, is recorded, and a repeat is skipped without running the command", () => {
  const s = sandbox();
  try {
    s.start();
    const first = step(s, "build", "make", "all");
    assert.deepEqual([first.exit, first.out.ran, first.out.outcome, first.out.budget, first.out.loop.decision], [0, true, "OK", "ALLOW", "CONTINUE"]);
    const again = step(s, "build", "make", "all");
    assert.deepEqual([again.exit, again.out.ran, again.out.action], [0, false, "SKIP"]);
    assert.equal(s.state.calls.length, 1, "the command ran exactly once");
    assert.equal(s.run(["report", "--run", "demo-run"]).out.run.next, "release");
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("a failing step is recorded, charges a retry, and identical failures are stopped before the command runs again", () => {
  const s = sandbox();
  try {
    s.start(["--stall-limit", "2"]);
    s.state.statuses.push(3, 3);
    const one = step(s, "build", "make", "all");
    assert.deepEqual([one.exit, one.out.outcome, one.out.loop.decision], [2, "EXIT_3", "CONTINUE"]);
    const two = step(s, "build", "make", "all");
    assert.equal(two.out.loop.decision, "STOP");
    const blocked = step(s, "build", "make", "all");
    assert.deepEqual([blocked.exit, blocked.out.ran, blocked.out.reasons], [2, false, ["LOOP_STOP", "NO_PROGRESS_SAME_SIGNATURE"]]);
    assert.equal(s.state.calls.length, 2, "the third attempt never reached the command");
    assert.equal(JSON.parse(fs.readFileSync(s.file(".budget.json"), "utf8")).used.retries, 2);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("budget STOP blocks the next step", () => {
  const s = sandbox();
  try {
    s.run(["start", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "build,release", "--no-lease", "--retries", "1"]);
    s.state.statuses.push(1);
    assert.equal(step(s, "build", "make").out.budget, "STOP");
    const blocked = step(s, "release", "deploy");
    assert.deepEqual([blocked.exit, blocked.out.ran, blocked.out.reasons[0]], [2, false, "BUDGET_STOP"]);
    assert.equal(s.state.calls.length, 1);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("bypass: deleting a guard file does not switch the guard off", () => {
  for (const suffix of [".budget.json", ".loop.json"]) {
    const s = sandbox();
    try {
      s.start();
      fs.rmSync(s.file(suffix));
      const blocked = step(s, "build", "make");
      assert.deepEqual([blocked.exit, blocked.out.ran, blocked.out.reasons], [2, false, ["GUARD_MISSING", suffix.slice(1, -5)]]);
      assert.equal(s.state.calls.length, 0);
    } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
  }
});

test("bypass: flow step refuses a valid lower-level run record without both guards before executing the command", () => {
  const s = sandbox();
  try {
    const scope = ["src.txt"];
    const scopeDigest = runRecord.scopeDigestOf(scope, (file) => fs.readFileSync(path.join(s.root, file), "utf8"));
    const record = runRecord.createRun({
      runId: "demo-run", workItem: "WO-T-1", branch: "claude/demo", head: "c".repeat(40), scope, scopeDigest,
      lease: null, steps: ["build"], guards: [], now: Date.now(),
    });
    fs.mkdirSync(path.dirname(s.file(".json")), { recursive: true });
    fs.writeFileSync(s.file(".json"), JSON.stringify(record));

    const blocked = step(s, "build", "make", "all");
    assert.deepEqual([blocked.exit, blocked.out.ran, blocked.out.code, blocked.out.missingGuards], [2, false, "FLOW_GUARDS_REQUIRED", ["budget", "loop"]]);
    assert.equal(s.state.calls.length, 0, "the command is never reached without both execution guards");
    assert.equal(runRecord.parseRecord(fs.readFileSync(s.file(".json"), "utf8")).steps[0].status, "PENDING");
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("bypass: a hand-edited ledger or record is refused, not trusted", () => {
  const s = sandbox();
  try {
    s.start();
    const ledger = JSON.parse(fs.readFileSync(s.file(".budget.json"), "utf8")); ledger.limits.retries = 999;
    fs.writeFileSync(s.file(".budget.json"), JSON.stringify(ledger));
    assert.deepEqual(step(s, "build", "make").out.reasons, ["BUDGET_STOP", "LEDGER_CORRUPT"]);
    const record = JSON.parse(fs.readFileSync(s.file(".json"), "utf8")); record.guards = [];
    fs.writeFileSync(s.file(".json"), JSON.stringify(record));
    assert.equal(step(s, "build", "make").out.code, "CHECKPOINT_CORRUPT", "removing the guards from the record breaks its seal");
    assert.equal(s.state.calls.length, 0);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("leased flow step forwards its lease view to the resume gate and fails closed when the lease is absent", () => {
  const s = sandbox();
  try {
    const started = s.run(["start", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "build", "--lease-id", "L1", "--retries", "2"]);
    assert.equal(started.exit, 0);
    const view = path.join(s.root, "lease.json");
    fs.writeFileSync(view, JSON.stringify({ observedAt: Date.now(), leases: [{ leaseId: "L1", workItem: "WO-T-1", branch: "claude/demo", expiresAt: Date.now() + 3_600_000 }] }));
    const ran = s.run(["step", "--run", "demo-run", "--step", "build", "--lease-view", view, "--", "make", "all"]);
    assert.deepEqual([ran.exit, ran.out.ran], [0, true]);
    assert.equal(s.state.calls.length, 1);

    const missing = s.run(["step", "--run", "demo-run", "--step", "build", "--", "make", "all"]);
    assert.deepEqual([missing.exit, missing.out.ran, missing.out.reasons], [2, false, ["LEASE_UNVERIFIED"]]);
    assert.equal(s.state.calls.length, 1, "missing lease evidence never runs the command");
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("interruption: a step killed mid-run is never re-run blindly", () => {
  const s = sandbox();
  try {
    s.start();
    s.state.statuses.push("THROW");
    assert.deepEqual([step(s, "build", "make").exit], [2], "an exception inside the command is a refusal, never a success");
    const resumed = step(s, "build", "make");
    assert.deepEqual([resumed.exit, resumed.out.ran, resumed.out.code], [2, false, "STEP_IN_PROGRESS_UNKNOWN_OUTCOME"]);
    assert.equal(s.state.calls.length, 1);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("report --append writes one measurement line that separates measured from estimated and keeps unknown as null", () => {
  const s = sandbox();
  try {
    s.start();
    step(s, "build", "make", "all");
    s.state.statuses.push(2);
    step(s, "release", "deploy");
    assert.equal(s.run(["report", "--run", "demo-run", "--append", "true"]).exit, 0);
    const lines = fs.readFileSync(path.join(s.root, ".aipos/nexus/measurements.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    const m = lines[0];
    assert.deepEqual([m.stepsDone, m.stepsTotal, m.measured_failedAttempts, m.measured_attemptsTotal], [1, 2, 1, 2]);
    assert.equal(m.measured_tokensReported, null, "tokens nobody reported are null, not zero");
    assert.ok(Number.isFinite(m.estimate_contextTokensWholeScope) && m.estimate_contextReductionPercent !== undefined);
    assert.equal(s.run(["report", "--run", "demo-run"]).exit, 0);
    assert.equal(fs.readFileSync(path.join(s.root, ".aipos/nexus/measurements.jsonl"), "utf8").trim().split("\n").length, 1, "report without --append writes nothing");
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("regression (found in real use): editing your own scope file is refused until you rebase, and the rebase is recorded", () => {
  const s = sandbox();
  try {
    s.start();
    fs.writeFileSync(path.join(s.root, "src.txt"), "v2 edited by the holder of the run");
    const refused = step(s, "build", "make");
    assert.deepEqual([refused.exit, refused.out.ran, refused.out.reasons], [2, false, ["SCOPE_CHANGED"]]);
    assert.equal(s.run(["rebase", "--run", "demo-run", "--reason", "edited src.txt as part of the work"]).out.rebases, 1);
    assert.equal(step(s, "build", "make").out.ran, true, "after the recorded rebase the step runs");
    const record = JSON.parse(fs.readFileSync(s.file(".json"), "utf8"));
    assert.equal(record.rebases.length, 1);
    assert.match(record.rebases[0].reason, /edited src.txt/);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("rebase is refused while a step has an unknown outcome and needs a reason", () => {
  const s = sandbox();
  try {
    s.start();
    s.state.statuses.push("THROW");
    step(s, "build", "make");
    assert.equal(s.run(["rebase", "--run", "demo-run", "--reason", "trying to hide it"]).out.code, "REBASE_WHILE_IN_PROGRESS");
    assert.equal(s.run(["rebase", "--run", "demo-run"]).out.code, "REBASE_REASON_INVALID");
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test("usage errors fail closed", () => {
  const s = sandbox();
  try {
    assert.equal(s.run(["start", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "a", "--no-lease"]).exit, 1, "no limits given");
    assert.equal(s.run(["step", "--run", "demo-run", "--step", "build"]).exit, 1, "no command given");
    assert.equal(s.run(["step", "--run", "BAD", "--step", "build", "--", "x"]).exit, 1);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});
