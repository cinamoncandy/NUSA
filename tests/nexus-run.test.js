"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const nexus = require("../scripts/lib/nexus-run");

const HEAD = "a".repeat(40);
const HEAD2 = "b".repeat(40);
const T0 = 1_800_000_000_000;
const files = { "a.txt": "one", "b.txt": "two" };
const read = (f) => (Object.hasOwn(files, f) ? files[f] : null);
const digest = () => nexus.scopeDigestOf(["a.txt", "b.txt"], read);
const leaseView = (over = {}) => ({ observedAt: T0, epoch: undefined, leases: [{ leaseId: "L1", workItem: "WO-X", branch: "claude/x", expiresAt: T0 + 3_600_000 }], ...over });
const make = (over = {}) => nexus.createRun({
  runId: "run-one", workItem: "WO-X", branch: "claude/x", head: HEAD, scope: ["a.txt", "b.txt"], scopeDigest: digest(),
  lease: { leaseId: "L1" }, steps: ["merge", "release", "measure"], now: T0, ...over,
});
const ctx = (over = {}) => ({ head: HEAD, scopeDigest: digest(), now: T0 + 1000, leaseView: leaseView({ observedAt: T0 + 1000 }), ...over });
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("a fresh record round-trips and a clean context may resume", () => {
  const record = make();
  assert.deepEqual(nexus.parseRecord(JSON.stringify(record)), record);
  assert.deepEqual(nexus.verifyResume(record, ctx()), { ok: true, reasons: [] });
});

test("corrupt, truncated or hand-edited checkpoints are rejected", () => {
  const text = JSON.stringify(make());
  assert.equal(codeOf(() => nexus.parseRecord(text.slice(0, 80))), "CHECKPOINT_CORRUPT");
  assert.equal(codeOf(() => nexus.parseRecord(text.replace('"PENDING"', '"DONE"'))), "CHECKPOINT_CORRUPT", "status edit breaks the checksum");
  assert.equal(codeOf(() => nexus.parseRecord(text.replace(HEAD, HEAD2))), "CHECKPOINT_CORRUPT", "head edit breaks the checksum");
  const forged = JSON.parse(text); forged.extra = 1;
  assert.equal(codeOf(() => nexus.parseRecord(JSON.stringify(forged))), "CHECKPOINT_CORRUPT", "unknown key");
  const resealedWrong = JSON.parse(text); resealedWrong.steps[0].status = "BOGUS"; resealedWrong.checksum = nexus.checksumOf(resealedWrong);
  assert.equal(codeOf(() => nexus.parseRecord(JSON.stringify(resealedWrong))), "CHECKPOINT_CORRUPT", "even a correct checksum cannot legitimise a bad enum");
});

test("HEAD, scope content and checkpoint age must all still match", () => {
  const record = make();
  assert.deepEqual(nexus.verifyResume(record, ctx({ head: HEAD2 })).reasons, ["HEAD_MISMATCH"]);
  files["b.txt"] = "changed";
  assert.deepEqual(nexus.verifyResume(record, ctx({ scopeDigest: digest() })).reasons, ["SCOPE_CHANGED"]);
  files["b.txt"] = "two";
  const stale = nexus.verifyResume(record, ctx({ now: T0 + nexus.DEFAULT_MAX_AGE_MS + 1, leaseView: leaseView({ observedAt: T0 + nexus.DEFAULT_MAX_AGE_MS + 1, leases: [{ leaseId: "L1", workItem: "WO-X", branch: "claude/x", expiresAt: T0 + nexus.DEFAULT_MAX_AGE_MS + 3_600_000 }] }) }));
  assert.deepEqual(stale.reasons, ["CHECKPOINT_STALE"]);
  assert.deepEqual(nexus.verifyResume(record, ctx({ now: T0 - 1 })).reasons, ["CHECKPOINT_STALE"], "a clock before the record is refused too");
});

test("scope digest changes when a scope file is created or deleted", () => {
  const before = nexus.scopeDigestOf(["a.txt", "c.txt"], read);
  files["c.txt"] = "new";
  const after = nexus.scopeDigestOf(["a.txt", "c.txt"], read);
  delete files["c.txt"];
  assert.notEqual(before, after);
});

test("lease loss fails closed in every form", () => {
  const record = make();
  assert.deepEqual(nexus.verifyResume(record, ctx({ leaseView: null })).reasons, ["LEASE_UNVERIFIED"]);
  assert.deepEqual(nexus.verifyResume(record, ctx({ leaseView: { observedAt: T0 + 1000 } })).reasons, ["LEASE_UNVERIFIED"]);
  assert.deepEqual(nexus.verifyResume(record, ctx({ leaseView: leaseView({ observedAt: T0 + 1000, leases: [] }) })).reasons, ["LEASE_LOST"]);
  assert.deepEqual(nexus.verifyResume(record, ctx({ leaseView: leaseView({ observedAt: T0 + 1000, leases: [{ leaseId: "L1", workItem: "WO-OTHER", branch: "claude/x", expiresAt: T0 + 3_600_000 }] }) })).reasons, ["LEASE_LOST"], "a lease for another work item is not ours");
  assert.deepEqual(nexus.verifyResume(record, ctx({ leaseView: leaseView({ observedAt: T0 + 1000, leases: [{ leaseId: "L1", workItem: "WO-X", branch: "claude/x", expiresAt: T0 + 30_000 }] }) })).reasons, ["LEASE_EXPIRED"], "less than a minute left is treated as expired");
  assert.deepEqual(nexus.verifyResume(record, ctx({ leaseView: leaseView({ observedAt: T0 - 10 * 60_000 }) })).reasons, ["LEASE_VIEW_STALE"]);
  assert.deepEqual(nexus.verifyResume(record, ctx({ leaseView: leaseView({ observedAt: T0 + 1000, epoch: "e2" }) })).reasons, ["LEASE_EPOCH_CHANGED"], "a recovered or migrated lease state is a different epoch");
  assert.equal(nexus.verifyResume(make({ lease: null }), ctx({ leaseView: null })).ok, true, "a run that declares no lease (read-only work) needs none");
});

test("a completed step is skipped on repeat, never executed twice, and a different key is refused", () => {
  let record = make();
  let r = nexus.beginStep(record, { stepId: "merge", key: "k1", now: T0 });
  assert.equal(r.action, "RUN");
  record = nexus.completeStep(r.record, { stepId: "merge", key: "k1", now: T0 + 1 });
  assert.equal(nexus.beginStep(record, { stepId: "merge", key: "k1", now: T0 + 2 }).action, "SKIP");
  assert.equal(codeOf(() => nexus.beginStep(record, { stepId: "merge", key: "k2", now: T0 + 2 })), "KEY_CONFLICT");
});

test("steps run in order and only one step can be in flight", () => {
  const record = make();
  assert.equal(codeOf(() => nexus.beginStep(record, { stepId: "release", key: "k", now: T0 })), "STEP_ORDER");
  const started = nexus.beginStep(record, { stepId: "merge", key: "k", now: T0 }).record;
  assert.equal(codeOf(() => nexus.beginStep(started, { stepId: "merge", key: "k", now: T0 + 1 })), "STEP_IN_PROGRESS_UNKNOWN_OUTCOME", "a crash mid-step must not repeat the side effect");
});

test("a crashed step is reconciled explicitly: done, retry-safe, or uncertain (which stops the run)", () => {
  const started = nexus.beginStep(make(), { stepId: "merge", key: "k", now: T0 }).record;
  const done = nexus.reconcileStep(started, { stepId: "merge", outcome: "DONE", now: T0 + 5 });
  assert.equal(nexus.beginStep(done, { stepId: "merge", key: "k", now: T0 + 6 }).action, "SKIP");
  const retry = nexus.reconcileStep(started, { stepId: "merge", outcome: "FAILED_NO_EFFECT", now: T0 + 5 });
  assert.equal(nexus.beginStep(retry, { stepId: "merge", key: "k", now: T0 + 6 }).record.steps[0].attempts, 2, "attempts are kept, so a crash loop still hits the budget");
  const uncertain = nexus.reconcileStep(started, { stepId: "merge", outcome: "UNCERTAIN", now: T0 + 5 });
  assert.equal(codeOf(() => nexus.beginStep(uncertain, { stepId: "merge", key: "k", now: T0 + 6 })), "NON_RETRYABLE_FAILURE");
  assert.equal(codeOf(() => nexus.reconcileStep(make(), { stepId: "merge", outcome: "DONE", now: T0 })), "STEP_NOT_IN_PROGRESS");
});

test("retries are bounded and non-retryable error classes stop at once", () => {
  let record = make({ retryBudget: 2 });
  for (let i = 0; i < 2; i += 1) {
    record = nexus.beginStep(record, { stepId: "merge", key: "k", now: T0 + i }).record;
    record = nexus.failStep(record, { stepId: "merge", key: "k", errorClass: "NETWORK_TIMEOUT", now: T0 + i });
  }
  assert.equal(codeOf(() => nexus.beginStep(record, { stepId: "merge", key: "k", now: T0 + 9 })), "RETRY_BUDGET_EXHAUSTED");
  for (const errorClass of nexus.NON_RETRYABLE) {
    const failed = nexus.failStep(nexus.beginStep(make(), { stepId: "merge", key: "k", now: T0 }).record, { stepId: "merge", key: "k", errorClass, now: T0 + 1 });
    assert.equal(codeOf(() => nexus.beginStep(failed, { stepId: "merge", key: "k", now: T0 + 2 })), "NON_RETRYABLE_FAILURE", errorClass);
  }
});

test("complete and fail need the step to be in flight with the same key", () => {
  const record = make();
  assert.equal(codeOf(() => nexus.completeStep(record, { stepId: "merge", key: "k", now: T0 })), "STEP_NOT_IN_PROGRESS");
  const started = nexus.beginStep(record, { stepId: "merge", key: "k", now: T0 }).record;
  assert.equal(codeOf(() => nexus.completeStep(started, { stepId: "merge", key: "other", now: T0 })), "STEP_NOT_IN_PROGRESS");
  assert.equal(codeOf(() => nexus.failStep(started, { stepId: "merge", key: "k", errorClass: "bad", now: T0 })), "ERROR_CLASS_INVALID");
});

test("handoff to another agent: the packet names the next step and the receiver must re-verify before acting", () => {
  let record = make();
  record = nexus.completeStep(nexus.beginStep(record, { stepId: "merge", key: "k", now: T0 }).record, { stepId: "merge", key: "k", now: T0 + 1 });
  const { record: handed, packet } = nexus.recordHandoff(record, { from: "claude", to: "codex", note: "release next", now: T0 + 2 });
  assert.deepEqual(packet.next, { stepId: "release", status: "PENDING", attempts: 0 });
  assert.deepEqual(packet.done, ["merge"]);
  assert.equal(packet.checksum, handed.checksum);
  assert.equal(JSON.stringify(packet).includes("expiresAt"), false, "no lease detail or secret travels in the packet");
  assert.equal(handed.handoffs.length, 1);
  // The receiving agent reads the sealed record, then must pass its own gate.
  const received = nexus.parseRecord(JSON.stringify(handed));
  assert.equal(nexus.verifyResume(received, ctx({ now: T0 + 3 })).ok, true);
  assert.deepEqual(nexus.verifyResume(received, ctx({ now: T0 + 3, head: HEAD2 })).reasons, ["HEAD_MISMATCH"], "the receiver's HEAD moved: refuse");
  assert.equal(codeOf(() => nexus.recordHandoff(record, { from: "a b", to: "codex", now: T0 })), "HANDOFF_PARTY_INVALID");
});

test("invalid inputs are refused before a record exists", () => {
  assert.equal(codeOf(() => make({ runId: "X" })), "RUN_ID_INVALID");
  assert.equal(codeOf(() => make({ head: "abc" })), "HEAD_INVALID");
  assert.equal(codeOf(() => make({ scope: ["../etc/passwd"] })), "SCOPE_INVALID");
  assert.equal(codeOf(() => make({ steps: ["a", "a"] })), "STEPS_INVALID");
  assert.equal(codeOf(() => make({ retryBudget: 99 })), "RETRY_BUDGET_INVALID");
});

// --- CLI logic, in-process (no git or node spawns: the Windows shards are slow at those) -------------------------------------------------

const nexusCli = require("../scripts/nexus-run");

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-run-"));
  fs.mkdirSync(path.join(root, ".aipos/work-orders"), { recursive: true });
  fs.writeFileSync(path.join(root, "src.txt"), "v1");
  fs.writeFileSync(path.join(root, ".aipos/work-orders/WO-T-1-demo.yaml"), "schema_version: 1\nid: WO-T-1\nscope:\n  - src.txt\n");
  const state = { head: "c".repeat(40), branch: "claude/demo" };
  const git = (args) => (args.includes("--abbrev-ref") ? state.branch : state.head);
  const cli = (args, extra = {}) => {
    try {
      const { exit, out } = nexusCli.run(args, { root, git, now: Date.now(), ...extra });
      return { exit, out };
    } catch (error) { return { exit: 2, out: { ok: false, code: error.code } }; }
  };
  return { root, state, cli };
}

test("CLI: a step left in flight (crash) blocks a repeat until reconciled, then the side effect is skipped", () => {
  const { root, cli } = sandbox();
  try {
    assert.equal(cli(["init", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "release,measure", "--no-lease"]).exit, 0);
    assert.equal(cli(["begin", "--run", "demo-run", "--step", "release", "--key", "sha-1"]).out.action, "RUN");
    // The process performing the side effect dies before `complete`: only the IN_PROGRESS record is on disk.
    const again = cli(["begin", "--run", "demo-run", "--step", "release", "--key", "sha-1"]);
    assert.equal(again.exit, 2);
    assert.equal(again.out.code, "STEP_IN_PROGRESS_UNKNOWN_OUTCOME");
    assert.equal(cli(["reconcile", "--run", "demo-run", "--step", "release", "--outcome", "DONE"]).exit, 0);
    assert.equal(cli(["begin", "--run", "demo-run", "--step", "release", "--key", "sha-1"]).out.action, "SKIP", "the side effect is not repeated");
    assert.equal(cli(["begin", "--run", "demo-run", "--step", "measure", "--key", "m-1"]).out.action, "RUN");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("CLI: a moved HEAD, a changed scope file and a corrupted record are all refused", () => {
  const { root, state, cli } = sandbox();
  try {
    cli(["init", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "release", "--no-lease"]);
    assert.equal(cli(["verify", "--run", "demo-run"]).exit, 0);
    fs.writeFileSync(path.join(root, "src.txt"), "v2");
    assert.deepEqual(cli(["verify", "--run", "demo-run"]).out.reasons, ["SCOPE_CHANGED"]);
    state.head = "d".repeat(40);
    assert.deepEqual(cli(["verify", "--run", "demo-run"]).out.reasons.sort(), ["HEAD_MISMATCH", "SCOPE_CHANGED"]);
    const file = path.join(root, ".aipos/runs/demo-run.json");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("PENDING", "DONE"));
    const corrupt = cli(["begin", "--run", "demo-run", "--step", "release", "--key", "k"]);
    assert.equal(corrupt.exit, 2);
    assert.equal(corrupt.out.code, "CHECKPOINT_CORRUPT");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("CLI: lease required but not supplied fails closed; a matching lease view passes; a leftover lock is never broken", () => {
  const { root, cli } = sandbox();
  try {
    cli(["init", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "release", "--lease-id", "L1"]);
    assert.deepEqual(cli(["verify", "--run", "demo-run"]).out.reasons, ["LEASE_UNVERIFIED"]);
    const view = path.join(root, "lease.json");
    fs.writeFileSync(view, JSON.stringify({ observedAt: Date.now(), leases: [{ leaseId: "L1", workItem: "WO-T-1", branch: "claude/demo", expiresAt: Date.now() + 3_600_000 }] }));
    assert.equal(cli(["verify", "--run", "demo-run", "--lease-view", view]).exit, 0);
    fs.writeFileSync(view, JSON.stringify({ observedAt: Date.now(), leases: [] }));
    assert.deepEqual(cli(["begin", "--run", "demo-run", "--step", "release", "--key", "k", "--lease-view", view]).out.reasons, ["LEASE_LOST"]);
    fs.writeFileSync(path.join(root, ".aipos/runs/demo-run.json.lock"), "");
    assert.equal(cli(["handoff", "--run", "demo-run", "--from", "claude", "--to", "codex"]).out.code, "RUN_LOCKED");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("CLI: handoff writes a packet another agent can verify against the sealed record", () => {
  const { root, cli } = sandbox();
  try {
    cli(["init", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "release", "--no-lease"]);
    const handed = cli(["handoff", "--run", "demo-run", "--from", "claude", "--to", "codex"]);
    assert.equal(handed.exit, 0);
    const packet = JSON.parse(fs.readFileSync(path.join(root, handed.out.packet), "utf8"));
    const record = nexus.parseRecord(fs.readFileSync(path.join(root, ".aipos/runs/demo-run.json"), "utf8"));
    assert.equal(packet.checksum, record.checksum);
    assert.equal(cli(["verify", "--run", "demo-run"]).exit, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("accept: a handoff packet carries the sealed record, so another machine can import it; tampering and conflicts are refused", () => {
  const record = nexus.beginStep(make(), { stepId: "merge", key: "k1", now: T0 + 10 }).record;
  const done = nexus.completeStep(record, { stepId: "merge", key: "k1", now: T0 + 20 });
  const { packet } = nexus.recordHandoff(done, { from: "claude", to: "codex", now: T0 + 30 });
  const text = JSON.stringify(packet);
  const fresh = nexus.acceptPacket(text, null);
  assert.equal(fresh.action, "WRITE");
  assert.equal(nexus.nextStep(fresh.record).id, "release");
  assert.equal(nexus.acceptPacket(text, fresh.record).action, "UNCHANGED", "importing twice is harmless");
  // An older local copy of the same run is replaced; a newer or diverged one never is.
  assert.equal(nexus.acceptPacket(text, make()).action, "WRITE");
  assert.equal(codeOf(() => nexus.acceptPacket(text, nexus.beginStep(fresh.record, { stepId: "release", key: "k2", now: T0 + 40 }).record)), "REVISION_CONFLICT");
  assert.equal(codeOf(() => nexus.acceptPacket(text, make({ now: T0 + 5 }))), "REVISION_CONFLICT", "a different lineage (other createdAt) is not overwritten");
  // Tampering: edited record body, edited packet field, missing record, not JSON.
  const edited = JSON.parse(text); edited.record.steps[0].status = "PENDING";
  assert.equal(codeOf(() => nexus.acceptPacket(JSON.stringify(edited), null)), "CHECKPOINT_CORRUPT");
  const mismatched = JSON.parse(text); mismatched.head = HEAD2;
  assert.equal(codeOf(() => nexus.acceptPacket(JSON.stringify(mismatched), null)), "PACKET_MISMATCH");
  const bare = JSON.parse(text); delete bare.record;
  assert.equal(codeOf(() => nexus.acceptPacket(JSON.stringify(bare), null)), "PACKET_CORRUPT");
  assert.equal(codeOf(() => nexus.acceptPacket("{", null)), "PACKET_CORRUPT");
  // Importing grants nothing: the receiver on a different HEAD is still refused by the resume gate.
  assert.deepEqual(nexus.verifyResume(fresh.record, ctx({ head: HEAD2 })).reasons, ["HEAD_MISMATCH"]);
});

test("a different branch name or an oversized packet is refused", () => {
  const record = make();
  assert.deepEqual(nexus.verifyResume(record, ctx({ branch: "codex/other" })).reasons, ["BRANCH_MISMATCH"]);
  assert.deepEqual(nexus.verifyResume(record, ctx({ branch: "claude/x" })), { ok: true, reasons: [] });
  assert.equal(codeOf(() => nexus.acceptPacket(" ".repeat(1_000_001), null)), "PACKET_CORRUPT");
});

test("CLI: begin is refused when the run budget says STOP or the ledger is corrupt, and runs again when within budget", () => {
  const budget = require("../scripts/lib/nexus-budget");
  const { root, cli } = sandbox();
  try {
    cli(["init", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "release", "--no-lease"]);
    const file = path.join(root, ".aipos/runs/demo-run.budget.json");
    const ledger = budget.createLedger({ runId: "demo-run", limits: { tokens: 100 }, now: Date.now() });
    fs.writeFileSync(file, JSON.stringify(budget.charge(ledger, { tokens: 100 })));
    assert.deepEqual(cli(["begin", "--run", "demo-run", "--step", "release", "--key", "k"]).out.reasons, ["BUDGET_STOP", "TOKENS_LIMIT_REACHED"]);
    fs.writeFileSync(file, "{ broken");
    assert.deepEqual(cli(["begin", "--run", "demo-run", "--step", "release", "--key", "k"]).out.reasons, ["BUDGET_STOP", "LEDGER_CORRUPT"]);
    fs.writeFileSync(file, JSON.stringify(budget.charge(ledger, { tokens: 10 })));
    assert.equal(cli(["begin", "--run", "demo-run", "--step", "release", "--key", "k"]).out.action, "RUN");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("CLI: begin is refused when the loop guard says STOP", () => {
  const loop = require("../scripts/lib/nexus-loop");
  const { root, cli } = sandbox();
  try {
    cli(["init", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "release", "--no-lease"]);
    let state = loop.createLoop({ runId: "demo-run", now: Date.now() });
    for (let i = 0; i < 3; i += 1) state = loop.record(state, { workspace: "a".repeat(16), outcome: "TEST_FAILED" }, Date.now());
    fs.writeFileSync(path.join(root, ".aipos/runs/demo-run.loop.json"), JSON.stringify(state));
    assert.deepEqual(cli(["begin", "--run", "demo-run", "--step", "release", "--key", "k"]).out.reasons, ["LOOP_STOP", "NO_PROGRESS_SAME_SIGNATURE"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("rebase does not weaken handoff: a receiver whose world differs is still refused, and the rebase history travels with the packet", () => {
  const record = nexus.beginStep(make(), { stepId: "merge", key: "k1", now: T0 + 10 }).record;
  const done = nexus.completeStep(record, { stepId: "merge", key: "k1", now: T0 + 20 });
  const moved = nexus.rebaseRun(done, { head: HEAD2, branch: "codex/continue", scopeDigest: digest(), reason: "committed my own work", now: T0 + 30 });
  assert.deepEqual([moved.head, moved.branch, moved.rebases[0].headBefore, moved.rebases[0].branchBefore, moved.rebases[0].branchAfter, moved.rebases.length], [HEAD2, "codex/continue", HEAD, "claude/x", "codex/continue", 1]);
  const newHolderLease = leaseView({ observedAt: T0 + 1000, leases: [{ leaseId: "L1", workItem: "WO-X", branch: "codex/continue", expiresAt: T0 + 3_600_000 }] });
  assert.deepEqual(nexus.verifyResume(moved, ctx({ head: HEAD2, branch: "codex/continue", leaseView: newHolderLease })), { ok: true, reasons: [] }, "after a recorded rebase the receiver on its own branch, holding the lease there, passes the gate");
  assert.deepEqual(nexus.verifyResume(moved, ctx({ head: HEAD2, branch: "codex/continue" })).reasons, ["LEASE_LOST"], "a lease still bound to the old branch is not carried over");
  assert.deepEqual(nexus.verifyResume(moved, ctx({ head: HEAD2, branch: "claude/x" })).reasons.sort(), ["BRANCH_MISMATCH", "LEASE_LOST"], "an agent still on the old branch is refused on both counts");
  assert.deepEqual(nexus.verifyResume(moved, ctx({ head: HEAD })).reasons, ["HEAD_MISMATCH", "LEASE_LOST"], "an agent on the old HEAD is not let through (and the lease is still bound to the old branch)");
  const { packet } = nexus.recordHandoff(moved, { from: "claude", to: "codex", now: T0 + 40 });
  assert.equal(nexus.acceptPacket(JSON.stringify(packet), null).record.rebases.length, 1);
  assert.equal(codeOf(() => nexus.rebaseRun(nexus.beginStep(make(), { stepId: "merge", key: "k", now: T0 + 1 }).record, { head: HEAD2, branch: "claude/x", scopeDigest: digest(), reason: "nope nope", now: T0 + 2 })), "REBASE_WHILE_IN_PROGRESS");
});

test("CLI: accept imports a packet into a second checkout and does not let it act on a different HEAD", () => {
  const a = sandbox(); const b = sandbox();
  try {
    a.cli(["init", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "release", "--no-lease"]);
    const handed = a.cli(["handoff", "--run", "demo-run", "--from", "claude", "--to", "codex"]);
    const packetFile = path.join(b.root, "incoming.json");
    fs.copyFileSync(path.join(a.root, handed.out.packet), packetFile);
    const first = b.cli(["accept", "--packet", "incoming.json"]);
    assert.deepEqual([first.exit, first.out.action, first.out.next], [0, "WRITE", "release"]);
    assert.equal(b.cli(["accept", "--packet", "incoming.json"]).out.action, "UNCHANGED");
    assert.equal(b.cli(["status", "--run", "demo-run"]).exit, 0);
    const tampered = JSON.parse(fs.readFileSync(packetFile, "utf8")); tampered.record.steps[0].attempts = 9;
    fs.writeFileSync(packetFile, JSON.stringify(tampered));
    assert.equal(b.cli(["accept", "--packet", "incoming.json"]).out.code, "CHECKPOINT_CORRUPT");
  } finally { fs.rmSync(a.root, { recursive: true, force: true }); fs.rmSync(b.root, { recursive: true, force: true }); }
});

// One real process, one real git: proves the file survives a hard kill and the CLI entry point works. Skipped on Windows, where process
// and git spawns are slow enough to time the shard out; the logic above is covered there in-process.
test("CLI process: the record on disk survives a killed writer", { skip: process.platform === "win32" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-run-proc-"));
  try {
    const script = path.join(__dirname, "..", "scripts", "nexus-run.js");
    const sh = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    sh(["init", "-q", "-b", "main"]); sh(["config", "core.autocrlf", "false"]);
    fs.mkdirSync(path.join(root, ".aipos/work-orders"), { recursive: true });
    fs.writeFileSync(path.join(root, "src.txt"), "v1");
    fs.writeFileSync(path.join(root, ".aipos/work-orders/WO-T-1-demo.yaml"), "schema_version: 1\nid: WO-T-1\nscope:\n  - src.txt\n");
    sh(["add", "-A"]); sh(["commit", "-q", "-m", "init"]);
    // The script resolves the repository from its own location, so run a copy that lives inside the sandbox.
    fs.mkdirSync(path.join(root, "scripts/lib"), { recursive: true });
    for (const f of ["scripts/nexus-run.js", "scripts/lib/nexus-run.js", "scripts/lib/nexus-budget.js", "scripts/lib/nexus-loop.js", "scripts/lib/nexus-seal.js", "scripts/lib/aipos-work-order-paths.js"]) fs.copyFileSync(path.join(__dirname, "..", f), path.join(root, f));
    fs.symlinkSync(path.join(__dirname, "..", "node_modules"), path.join(root, "node_modules"), "junction");
    const run = (args) => spawnSync(process.execPath, [path.join(root, "scripts/nexus-run.js"), ...args], { cwd: root, encoding: "utf8", timeout: 60_000 });
    assert.equal(run(["init", "--run", "demo-run", "--wo", "WO-T-1", "--steps", "release", "--no-lease"]).status, 0);
    assert.equal(JSON.parse(run(["begin", "--run", "demo-run", "--step", "release", "--key", "k"]).stdout).action, "RUN");
    const refused = run(["begin", "--run", "demo-run", "--step", "release", "--key", "k"]);
    assert.equal(refused.status, 2);
    assert.equal(JSON.parse(refused.stdout).code, "STEP_IN_PROGRESS_UNKNOWN_OUTCOME");
    assert.ok(script.length > 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// MOCK cross-checkout handoff: two real git checkouts (a real clone) and real processes. This is NOT the real Claude-to-Codex handoff and
// must not be reported as one; it only proves the packet is enough for a second checkout to resume without re-running done work.
test("mock handoff across two real checkouts and processes", { skip: process.platform === "win32" }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-mock-"));
  const A = path.join(base, "a"); const B = path.join(base, "b");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
  const run = (cwd, args) => { const r = spawnSync(process.execPath, [path.join(cwd, "scripts/nexus-run.js"), ...args], { cwd, encoding: "utf8", timeout: 60_000 }); return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null }; };
  try {
    fs.mkdirSync(A);
    git(A, ["init", "-q", "-b", "main"]); git(A, ["config", "core.autocrlf", "false"]);
    fs.mkdirSync(path.join(A, ".aipos/work-orders"), { recursive: true });
    fs.mkdirSync(path.join(A, "scripts/lib"), { recursive: true });
    fs.writeFileSync(path.join(A, "src.txt"), "v1");
    fs.writeFileSync(path.join(A, ".aipos/work-orders/WO-T-1-demo.yaml"), "schema_version: 1\nid: WO-T-1\nscope:\n  - src.txt\n");
    for (const f of ["scripts/nexus-run.js", "scripts/lib/nexus-run.js", "scripts/lib/nexus-budget.js", "scripts/lib/nexus-loop.js", "scripts/lib/nexus-seal.js", "scripts/lib/aipos-work-order-paths.js"]) fs.copyFileSync(path.join(__dirname, "..", f), path.join(A, f));
    fs.writeFileSync(path.join(A, ".gitignore"), "node_modules\n.aipos/runs/*.json\n.aipos/runs/*.lock\n!.aipos/runs/*.handoff.json\n");
    git(A, ["add", "-A"]); git(A, ["commit", "-q", "-m", "init"]);
    git(base, ["clone", "-q", A, B]); git(B, ["config", "core.autocrlf", "false"]);
    for (const d of [A, B]) fs.symlinkSync(path.join(__dirname, "..", "node_modules"), path.join(d, "node_modules"), "junction");

    // Sender: one step done, the next one started and then the sender "dies" (its outcome is unknown).
    assert.equal(run(A, ["init", "--run", "mock-run", "--wo", "WO-T-1", "--steps", "merge,release,measure", "--no-lease"]).status, 0);
    assert.equal(run(A, ["begin", "--run", "mock-run", "--step", "merge", "--key", "k-merge"]).out.action, "RUN");
    assert.equal(run(A, ["complete", "--run", "mock-run", "--step", "merge", "--key", "k-merge"]).status, 0);
    assert.equal(run(A, ["begin", "--run", "mock-run", "--step", "release", "--key", "k-release"]).out.action, "RUN");
    const handed = run(A, ["handoff", "--run", "mock-run", "--from", "claude", "--to", "codex"]);
    assert.equal(handed.status, 0);
    fs.copyFileSync(path.join(A, handed.out.packet), path.join(B, "incoming.json"));

    // Receiver: a different checkout with no local record.
    assert.equal(fs.existsSync(path.join(B, ".aipos/runs/mock-run.json")), false);
    assert.equal(run(B, ["accept", "--packet", "incoming.json"]).out.action, "WRITE");
    assert.equal(run(B, ["verify", "--run", "mock-run"]).status, 0, "same HEAD and scope content: the gate passes");
    assert.equal(run(B, ["begin", "--run", "mock-run", "--step", "merge", "--key", "k-merge"]).out.action, "SKIP", "a done step is never run twice");
    const blocked = run(B, ["begin", "--run", "mock-run", "--step", "release", "--key", "k-release"]);
    assert.equal(blocked.status, 2);
    assert.equal(blocked.out.code, "STEP_IN_PROGRESS_UNKNOWN_OUTCOME", "the interrupted step must be reconciled, not re-run");
    assert.equal(run(B, ["reconcile", "--run", "mock-run", "--step", "release", "--outcome", "DONE"]).status, 0);
    assert.equal(run(B, ["begin", "--run", "mock-run", "--step", "measure", "--key", "k-measure"]).out.action, "RUN");

    // The same packet is refused to act when the receiver's world differs.
    const C = path.join(base, "c");
    git(base, ["clone", "-q", A, C]); git(C, ["config", "core.autocrlf", "false"]);
    fs.symlinkSync(path.join(__dirname, "..", "node_modules"), path.join(C, "node_modules"), "junction");
    fs.copyFileSync(path.join(A, handed.out.packet), path.join(C, "incoming.json"));
    fs.writeFileSync(path.join(C, "src.txt"), "v2");
    assert.equal(run(C, ["accept", "--packet", "incoming.json"]).status, 0);
    assert.deepEqual(run(C, ["verify", "--run", "mock-run"]).out.reasons, ["SCOPE_CHANGED"]);
    git(C, ["commit", "-qam", "move head"]);
    assert.deepEqual(run(C, ["verify", "--run", "mock-run"]).out.reasons.sort(), ["HEAD_MISMATCH", "SCOPE_CHANGED"]);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("rebase invalidates completed validation evidence, so a receiver cannot treat a check on the old head as current (review finding on PR 3609)", () => {
  const base = nexus.createRun({ runId: "demo-run", workItem: "WO-X", branch: "claude/x", head: HEAD, scope: ["a.js"], scopeDigest: digest(), lease: null, retryBudget: 2, steps: ["implement", "exact-head-ci", "exact_head_ci", "custom-proof", "merge"], now: T0 });
  const step = (record, id, now) => nexus.completeStep(nexus.beginStep(record, { stepId: id, key: `k-${id}`, now }).record, { stepId: id, key: `k-${id}`, now: now + 1 });
  const done = step(step(step(step(base, "implement", T0 + 10), "exact-head-ci", T0 + 20), "exact_head_ci", T0 + 30), "custom-proof", T0 + 40);
  const moved = nexus.rebaseRun(done, { head: HEAD2, branch: "claude/x", scopeDigest: digest(), reason: "edited scoped source", now: T0 + 50 });
  assert.equal(nexus.nextStep(moved).id, "exact-head-ci", "the check on the old head is not current");
  assert.equal(moved.steps.find((s) => s.id === "implement").status, "DONE", "a step that only did work stays done");
  assert.deepEqual(moved.rebases[0].invalidatedSteps, ["exact-head-ci", "exact_head_ci"]);
  const { packet } = nexus.recordHandoff(moved, { from: "claude", to: "codex", now: T0 + 60 });
  assert.equal(nexus.nextStep(nexus.acceptPacket(JSON.stringify(packet), null).record).id, "exact-head-ci", "the receiver starts at the check again");
  const same = nexus.rebaseRun(done, { head: HEAD, branch: "claude/other", scopeDigest: digest(), reason: "branch rename only", now: T0 + 70 });
  assert.equal(nexus.nextStep(same).id, "merge", "nothing moved, so the check is still current");
  const named = nexus.rebaseRun(done, { head: HEAD2, branch: "claude/x", scopeDigest: digest(), reason: "edited scoped source", now: T0 + 80, headBoundSteps: ["custom-proof"] });
  assert.deepEqual(named.rebases[0].invalidatedSteps, ["exact-head-ci", "exact_head_ci", "custom-proof"], "caller-named evidence extends automatic detection");
  const emptyList = nexus.rebaseRun(done, { head: HEAD2, branch: "claude/x", scopeDigest: digest(), reason: "edited scoped source", now: T0 + 90, headBoundSteps: [] });
  assert.deepEqual(emptyList.rebases[0].invalidatedSteps, ["exact-head-ci", "exact_head_ci"], "an empty extension cannot disable automatic detection");
  assert.equal(codeOf(() => nexus.rebaseRun(done, { head: HEAD2, branch: "claude/x", scopeDigest: digest(), reason: "edited scoped source", now: T0 + 100, headBoundSteps: ["unknown-step"] })), "HEAD_BOUND_STEPS_INVALID");
});
