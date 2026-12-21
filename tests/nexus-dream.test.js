"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { collect, dream, renderStubFile } = require("../scripts/lib/nexus-dream");
const { validate } = require("../scripts/lib/nexus-registry");

const record = { workItem: "WO-X", steps: [{ id: "release", status: "FAILED", errorClass: "SOURCE_SHA_MISMATCH", attempts: 3 }, { id: "merge", status: "DONE", errorClass: null, attempts: 1 }, { id: "measure", status: "FAILED", errorClass: "lower", attempts: 1 }] };
const loop = { runId: "run-one", attempts: [{ outcome: "TEST_FAILED" }, { outcome: "TEST_FAILED" }, { outcome: "OK" }, { outcome: "LEASE_LOST" }] };

test("collect reads failed steps and non-OK loop outcomes; malformed codes are skipped", () => {
  const events = collect([record], [loop]);
  assert.deepEqual(events.map((e) => [e.source, e.code, e.count]), [["RUN_STEP", "SOURCE_SHA_MISMATCH", 3], ["LOOP", "TEST_FAILED", 2], ["LOOP", "LEASE_LOST", 1]]);
  assert.deepEqual(collect(undefined, undefined), []);
});

test("only repeated failures become candidates, and everything is marked unverified", () => {
  const result = dream(collect([record], [loop]));
  assert.equal(result.status, "UNVERIFIED_CANDIDATES");
  assert.deepEqual(result.candidates.map((c) => c.code), ["SOURCE_SHA_MISMATCH", "TEST_FAILED"], "LEASE_LOST seen once stays below the threshold");
  assert.ok(result.candidates.every((c) => c.improvement.reviewRequired === true));
});

test("a dream registry entry is a DREAMING CANDIDATE and passes the registry validator, but can never be VERIFIED", () => {
  const entries = dream(collect([record], [loop])).candidates.map((c) => c.registryEntry);
  assert.deepEqual(validate({ schema_version: 1, entries }, () => false), { ok: true, errors: [] });
  const promoted = entries.map((e) => ({ ...e, status: "VERIFIED", evidence: [{ path: "a" }], proof: "node --test x" }));
  assert.ok(validate({ schema_version: 1, entries: promoted }, () => true).errors.every((e) => /DREAMING_CANNOT_SELF_VERIFY/.test(e)));
});

test("non-retryable classes are never given a retry suggestion", () => {
  const result = dream([{ source: "LOOP", code: "LEASE_LOST", where: "r", count: 2 }]);
  assert.equal(result.candidates[0].safetyRelevant, true);
  assert.equal(result.candidates[0].improvement.suggestion, "REPORT_TO_OWNER_NO_AUTOMATIC_RETRY");
  assert.match(result.candidates[0].registryEntry.guidance, /do not add retries/);
});

test("regression stubs are test.todo only, deterministic, and the stub file contains no passing assertion", () => {
  const events = collect([record], [loop]);
  assert.deepEqual(dream(events), dream(events));
  const text = renderStubFile(dream(events));
  assert.match(text, /test\.todo\("regression: SOURCE_SHA_MISMATCH/);
  assert.doesNotMatch(text, /assert|test\(/);
  assert.doesNotThrow(() => new Function("require", text)(() => ({ test: Object.assign(() => {}, { todo() {} }) })));
});
