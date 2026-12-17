"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { compile, render, estimateTokens, MAX_FILE_TOKENS } = require("../scripts/lib/nexus-context");

const wo = { id: "WO-X", title: "t", change: "c", safety: "PAPER_ONLY", ignored_long_field: "x".repeat(5000), scope: ["small.js", "mid.js", "big.js", "gone.js", "copy.js", "bin.dat"] };
const files = { "small.js": "a".repeat(40), "mid.js": "b".repeat(2000), "big.js": "c".repeat((MAX_FILE_TOKENS + 10) * 4), "copy.js": "a".repeat(40), "bin.dat": "x\u0000y" };
const readFile = (f) => (Object.hasOwn(files, f) ? files[f] : null);
const reasons = (r) => Object.fromEntries(r.excluded.map((e) => [e.file, e.reason]));

test("header keeps only the named WO fields; smaller files come first", () => {
  const r = compile({ workOrder: wo, readFile });
  assert.deepEqual(Object.keys(r.header), ["id", "title", "change", "safety"], "unrelated long fields are not carried");
  assert.deepEqual(r.included.map((f) => f.file), ["small.js", "mid.js"]);
});

test("every file left out has a reason: missing, binary, duplicate, too large", () => {
  assert.deepEqual(reasons(compile({ workOrder: wo, readFile })), { "bin.dat": "BINARY", "big.js": "TOO_LARGE_READ_BY_RANGE", "copy.js": "DUPLICATE_OF", "gone.js": "NEW_OR_MISSING" });
});

test("the budget is a hard ceiling and overflow is reported, not dropped silently", () => {
  const r = compile({ workOrder: wo, readFile, budgetTokens: 300 });
  assert.ok(r.usedTokensEstimate <= 300);
  assert.equal(reasons(r)["mid.js"], "OVER_BUDGET");
  assert.deepEqual(r.included.map((f) => f.file), ["small.js"]);
});

test("output is deterministic, and the count is labelled an estimate", () => {
  assert.deepEqual(compile({ workOrder: wo, readFile }), compile({ workOrder: wo, readFile }));
  assert.equal(compile({ workOrder: wo, readFile }).tokenCountIs, "ESTIMATE_CHARS_DIV_4");
  assert.equal(estimateTokens("abcde"), 2);
});

test("invalid budget or a work order without scope fails closed", () => {
  const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
  assert.equal(codeOf(() => compile({ workOrder: wo, readFile, budgetTokens: 10 })), "BUDGET_INVALID");
  assert.equal(codeOf(() => compile({ workOrder: { id: "x" }, readFile })), "WORK_ORDER_SCOPE_MISSING");
});

test("rendered bundle lists what was not inlined", () => {
  const text = render(compile({ workOrder: wo, readFile, budgetTokens: 300 }));
  assert.match(text, /--- small\.js/);
  assert.match(text, /mid\.js: OVER_BUDGET/);
  assert.doesNotMatch(text, /bbbb/);
});
