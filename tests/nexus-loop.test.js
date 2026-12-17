"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const loop = require("../scripts/lib/nexus-loop");

const T0 = 1_800_000_000_000;
const W1 = "1".repeat(16); const W2 = "2".repeat(16); const W3 = "3".repeat(16);
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const run = (attempts, opts = {}) => attempts.reduce((s, a) => loop.record(s, a, T0), loop.createLoop({ runId: "run-one", now: T0, ...opts }));

test("a fresh loop and a success both continue", () => {
  assert.equal(loop.decide(run([])).decision, "CONTINUE");
  assert.equal(loop.decide(run([{ workspace: W1, outcome: "TEST_FAILED" }, { workspace: W1, outcome: "OK" }])).reason, "LAST_ATTEMPT_OK");
});

test("the same attempt repeated stallLimit times in a row stops (no progress)", () => {
  const same = { workspace: W1, outcome: "TEST_FAILED" };
  assert.equal(loop.decide(run([same, same])).decision, "CONTINUE", "two is still allowed");
  assert.deepEqual(loop.decide(run([same, same, same])), { decision: "STOP", reason: "NO_PROGRESS_SAME_SIGNATURE", iterations: 3 });
  assert.equal(loop.decide(run([same, same, same, same], { stallLimit: 4 })).decision, "STOP");
});

test("the same failure on a changed workspace means change approach, not stop", () => {
  const verdict = loop.decide(run([{ workspace: W1, outcome: "TEST_FAILED" }, { workspace: W2, outcome: "TEST_FAILED" }]));
  assert.deepEqual([verdict.decision, verdict.failure], ["CHANGE_APPROACH", "TEST_FAILED"]);
  assert.equal(loop.decide(run([{ workspace: W1, outcome: "TEST_FAILED" }, { workspace: W2, outcome: "LINT_FAILED" }])).decision, "CONTINUE", "a different failure is progress");
});

test("a changed workspace between identical outcomes resets the no-progress count", () => {
  const f = (w) => ({ workspace: w, outcome: "TEST_FAILED" });
  assert.notEqual(loop.decide(run([f(W1), f(W1), f(W2), f(W2)])).decision, "STOP");
});

test("max iterations stops even with changing attempts", () => {
  const attempts = Array.from({ length: 4 }, (_, i) => ({ workspace: String(i).repeat(16), outcome: `FAIL_${i}` }));
  assert.deepEqual(loop.decide(run(attempts, { stallLimit: 2, maxIterations: 4 })), { decision: "STOP", reason: "MAX_ITERATIONS", iterations: 4 });
});

test("history is sealed; bad attempts and limits fail closed", () => {
  const state = run([{ workspace: W1, outcome: "TEST_FAILED" }, { workspace: W1, outcome: "TEST_FAILED" }]);
  const text = JSON.stringify(state);
  assert.deepEqual(loop.parseLoop(text), state);
  assert.equal(codeOf(() => loop.parseLoop(text.replace(/\{"at":[^}]*\},?/, ""))), "LOOP_CORRUPT", "trimming the history breaks the seal");
  assert.equal(codeOf(() => loop.parseLoop("{")), "LOOP_CORRUPT");
  assert.equal(codeOf(() => loop.record(state, { workspace: "zz", outcome: "OK" }, T0)), "ATTEMPT_INVALID");
  assert.equal(codeOf(() => loop.record(state, { workspace: W3, outcome: "lower" }, T0)), "ATTEMPT_INVALID");
  assert.equal(codeOf(() => loop.createLoop({ runId: "run-one", stallLimit: 1, now: T0 })), "LIMITS_INVALID");
});
