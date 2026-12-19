"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { decide, ship, SETTLE_MS, NO_AUDIT_GRACE_MS } = require("../scripts/lib/nexus-ship");

const H1 = "1".repeat(40); const H2 = "2".repeat(40); const MERGE = "m".repeat(40);
const base = (over = {}) => ({
  pr: { state: "open", merged: false, draft: true, head: H1, mergeSha: null },
  checks: { total: 17, pending: 0, failed: 0 }, ciCompleted: 1, audits: [], mainCi: null, sinceCiMs: SETTLE_MS + 1, ...over,
});
const withPr = (pr, over = {}) => base({ pr: { ...base().pr, ...pr }, ...over });

test("waits while checks run or the completed-run listing is not there yet, stops on a failed check", () => {
  assert.deepEqual(decide(base({ checks: { total: 17, pending: 3, failed: 0 } }), { ready: true }).reason, "CI_RUNNING");
  assert.deepEqual(decide(base({ ciCompleted: 0 }), { ready: true }).reason, "CI_LISTING");
  assert.deepEqual(decide(base({ checks: { total: 17, pending: 0, failed: 1 } }), { ready: true }), { action: "STOP", reason: "CI_FAILED" });
  assert.equal(decide(base({ ciCompleted: 2 }), { ready: true }).reason, "CI_RUNS_AMBIGUOUS");
});

test("Ready is only taken on request, only after the settle time, and only when no audit exists for the head", () => {
  assert.equal(decide(base(), {}).reason, "NEEDS_READY");
  assert.equal(decide(base({ sinceCiMs: SETTLE_MS - 1 }), { ready: true }).reason, "SETTLING");
  assert.equal(decide(base(), { ready: true }).action, "READY");
  assert.equal(decide(base({ audits: [{ id: 9, status: "in_progress", conclusion: null, attempt: 1 }] }), { ready: true }).reason, "AUDIT_RUNNING");
});

test("an audit that started by itself is never interrupted, even when recover is asked for (the 2026-12-19 incident)", () => {
  const running = { id: 7, status: "in_progress", conclusion: null, attempt: 1 };
  const notDraft = withPr({ draft: false }, { audits: [running], sinceCiMs: NO_AUDIT_GRACE_MS + 1 });
  assert.deepEqual(decide(notDraft, { ready: true, recover: true }), { action: "WAIT", reason: "AUDIT_RUNNING" });
});

test("no audit after the grace period: stop with the reason, or recover once when asked", () => {
  const quiet = withPr({ draft: false }, { sinceCiMs: NO_AUDIT_GRACE_MS + 1 });
  assert.equal(decide(withPr({ draft: false }, { sinceCiMs: 5_000 }), {}).reason, "AUDIT_STARTING");
  assert.deepEqual(decide(quiet, {}), { action: "STOP", reason: "NO_AUDIT_STARTED" });
  assert.equal(decide(quiet, { recover: true }).action, "RECOVER");
});

test("a failed first-attempt audit is rerun once on request; a second failure stops", () => {
  const failed = (attempt) => withPr({ draft: false }, { audits: [{ id: 5, status: "completed", conclusion: "failure", attempt }] });
  assert.deepEqual(decide(failed(1), { rerunAudit: true }), { action: "RERUN_AUDIT", reason: "AUDIT_FAILED_FIRST_ATTEMPT", runId: 5 });
  assert.equal(decide(failed(1), {}).reason, "AUDIT_FAILED");
  assert.equal(decide(failed(2), { rerunAudit: true }).reason, "AUDIT_FAILED");
});

test("after the merge the release SHA is ready as soon as ci.yml on main succeeded, not when every other check is finished", () => {
  const merged = (mainCi) => withPr({ merged: true, state: "closed", mergeSha: MERGE }, { mainCi });
  assert.equal(decide(merged(null)).reason, "MAIN_CI_RUNNING");
  assert.equal(decide(merged({ status: "in_progress", conclusion: null })).reason, "MAIN_CI_RUNNING");
  assert.deepEqual(decide(merged({ status: "completed", conclusion: "success" })), { action: "DONE", reason: "RELEASE_SHA_READY", releaseSha: MERGE });
  assert.equal(decide(merged({ status: "completed", conclusion: "failure" })).reason, "MAIN_CI_FAILED");
});

// Scripted replay of PR 3632 on 2026-12-19: Ready, an automatic merge of main creates a new head, CI reruns, the audit starts by itself.
test("replay: a new head after Ready restarts the wait, the audit that starts by itself is left alone, and the loop ends with the release SHA", async () => {
  let t = 0; const acts = []; const log = [];
  const frames = [
    () => withPr({ head: H1 }, { checks: { total: 17, pending: 4, failed: 0 }, ciCompleted: 0 }),
    () => withPr({ head: H1 }),                                           // CI complete on H1, still draft
    () => withPr({ head: H1 }),                                           // 15 s later: still settling
    () => withPr({ head: H1 }),                                           // 30 s later: settled, Ready is taken
    () => withPr({ head: H2, draft: false }, { checks: { total: 17, pending: 5, failed: 0 }, ciCompleted: 0 }), // main merged into the branch: new head
    () => withPr({ head: H2, draft: false }),                             // CI complete on H2
    () => withPr({ head: H2, draft: false }, { audits: [{ id: 3, status: "in_progress", conclusion: null, attempt: 1 }] }),
    () => withPr({ head: H2, draft: false }, { audits: [{ id: 3, status: "completed", conclusion: "success", attempt: 1 }] }),
    () => withPr({ head: H2, draft: false, merged: true, state: "closed", mergeSha: MERGE }, { mainCi: { status: "in_progress", conclusion: null } }),
    () => withPr({ head: H2, draft: false, merged: true, state: "closed", mergeSha: MERGE }, { mainCi: { status: "completed", conclusion: "success" } }),
  ];
  let i = 0;
  const deps = { read: async () => frames[Math.min(i++, frames.length - 1)](), now: () => t, sleep: async (ms) => { t += ms; }, log: (line) => log.push(line), act: async (name) => { acts.push(name); } };
  const result = await ship({ prNumber: 3632, opts: { ready: true, recover: true, rerunAudit: true }, pollMs: 15_000, maxMs: 3_600_000, deps });
  assert.deepEqual(acts, ["ready"], "Ready once; no draft toggle, no audit rerun, while an audit exists for the head");
  assert.deepEqual([result.action, result.releaseSha, result.head], ["DONE", MERGE, H2]);
});

test("the loop returns STILL_WAITING at the time limit so the caller can call again", async () => {
  let t = 0;
  const deps = { read: async () => withPr({ head: H1 }, { checks: { total: 17, pending: 2, failed: 0 }, ciCompleted: 0 }), now: () => t, sleep: async (ms) => { t += ms; }, log: () => undefined, act: async () => undefined };
  const result = await ship({ prNumber: 1, opts: {}, pollMs: 15_000, maxMs: 60_000, deps });
  assert.deepEqual([result.action, result.reason], ["WAIT", "STILL_WAITING"]);
});

test("nothing is marked Ready or recovered while a host release runs, because a merge would make the release skip (2026-12-19)", async () => {
  assert.deepEqual(decide(base({ releaseRunning: true }), { ready: true }), { action: "WAIT", reason: "RELEASE_IN_PROGRESS" });
  const quiet = withPr({ draft: false }, { releaseRunning: true, sinceCiMs: NO_AUDIT_GRACE_MS + 1 });
  assert.deepEqual(decide(quiet, { recover: true }), { action: "WAIT", reason: "RELEASE_IN_PROGRESS" });
  assert.equal(decide(base({ releaseRunning: false }), { ready: true }).action, "READY", "no release running: unchanged");
  // an audit that already started is left alone either way, and waiting is not blocked by the release
  const running = { id: 7, status: "in_progress", conclusion: null, attempt: 1 };
  assert.equal(decide(withPr({ draft: false }, { releaseRunning: true, audits: [running] }), { ready: true }).reason, "AUDIT_RUNNING");
  let t = 0; const acts = [];
  const deps = { read: async () => base({ releaseRunning: true }), now: () => t, sleep: async (ms) => { t += ms; }, log: () => undefined, act: async (n) => { acts.push(n); } };
  const result = await ship({ prNumber: 1, opts: { ready: true }, pollMs: 15_000, maxMs: 120_000, deps });
  assert.deepEqual([acts.length, result.reason], [0, "STILL_WAITING"], "waits out the release without acting");
});
