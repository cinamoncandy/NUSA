"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { absenceConfigSha256, verifyConfirmedAbsence } = require("../dist/apps/cloud/src/researchAbsenceVerification.js");

const MIN = 60_000;
const BAR = 15 * MIN;
const FP = "a".repeat(64);
const OTHER_FP = "b".repeat(64);
const T = 1000 * BAR; // a target close
const minutesOf = (target, interval = BAR) => Array.from({ length: interval / MIN }, (_, i) => target - interval + MIN + i * MIN);

// A consistent input: bar T is missing its first three minutes and one confirmed-absence run covers exactly those minutes.
function valid(over = {}) {
  const gap = minutesOf(T).slice(0, 3);
  const run = { firstAbsentCloseMs: gap[0], lastAbsentCloseMs: gap[2], evidenceFingerprintSha256: FP };
  return {
    missingTargetCloses: [T],
    targetIntervalMs: BAR,
    readSourceCloses: () => minutesOf(T).slice(3),
    listAbsence: () => [run],
    expectedConfigSha256: absenceConfigSha256(BAR, [run]),
    rawSourceIdentitySha256s: [FP],
    gap,
    run,
    ...over,
  };
}
const verify = (input) => { const { gap, run, ...rest } = input; return verifyConfirmedAbsence(rest); };
const reason = (input) => { const out = verify(input); assert.equal(out.ok, false, "must refuse"); return out.reason; };
const UNVERIFIED = "DATASET_MANIFEST_ABSENCE_UNVERIFIED";
const MISMATCH = "DATASET_MANIFEST_CONTENT_MISMATCH";

test("a missing bar whose source minutes are all confirmed absent is the only thing honoured, and it is excluded", () => {
  const out = verify(valid());
  assert.equal(out.ok, true);
  assert.deepEqual([...out.excludedCloses], [T]);
});

test("a 1m dataset (target = source) is verified the same way", () => {
  const run = { firstAbsentCloseMs: T, lastAbsentCloseMs: T, evidenceFingerprintSha256: FP };
  const out = verify({ missingTargetCloses: [T], targetIntervalMs: MIN, readSourceCloses: () => [], listAbsence: () => [run], expectedConfigSha256: absenceConfigSha256(MIN, [run]), rawSourceIdentitySha256s: [FP] });
  assert.equal(out.ok, true);
});

test("an unsupported interval or a missing verifier refuses without reading anything", () => {
  let reads = 0;
  const counting = { readSourceCloses: () => { reads += 1; return []; } };
  assert.equal(reason(valid({ targetIntervalMs: 5 * MIN, ...counting })), UNVERIFIED);
  assert.equal(reason(valid({ listAbsence: undefined, ...counting })), UNVERIFIED);
  assert.equal(reads, 0);
});

test("a source read that throws, or an absence lookup that throws, refuses", () => {
  assert.equal(reason(valid({ readSourceCloses: () => { throw new Error("db"); } })), UNVERIFIED);
  assert.equal(reason(valid({ listAbsence: () => { throw new Error("db"); } })), UNVERIFIED);
});

test("a failed source read is never treated as 'no source rows': even a run that would cover the whole bar does not rescue it", () => {
  const all = minutesOf(T);
  const wide = { firstAbsentCloseMs: all[0], lastAbsentCloseMs: all[all.length - 1], evidenceFingerprintSha256: FP };
  const input = valid({ readSourceCloses: () => { throw new Error("db"); }, listAbsence: () => [wide], expectedConfigSha256: absenceConfigSha256(BAR, [wide]) });
  assert.equal(reason(input), UNVERIFIED);
  // control: with the read working and the same wide run, the bar has all minutes absent and is honoured
  assert.equal(verify({ ...input, readSourceCloses: () => [] }).ok, true);
});

test("a missing target bar with no missing source minute (no evidence of absence) refuses", () => {
  assert.equal(reason(valid({ readSourceCloses: () => minutesOf(T) })), UNVERIFIED);
});

test("one unexplained bar among several refuses even when the others are proven", () => {
  const T2 = T + BAR;
  const gap = minutesOf(T).slice(0, 3);
  const run = { firstAbsentCloseMs: gap[0], lastAbsentCloseMs: gap[2], evidenceFingerprintSha256: FP };
  const input = {
    missingTargetCloses: [T, T2],
    targetIntervalMs: BAR,
    readSourceCloses: (_first, close) => (close === T ? minutesOf(T).slice(3) : minutesOf(T2)),
    listAbsence: () => [run],
    expectedConfigSha256: absenceConfigSha256(BAR, [run]),
    rawSourceIdentitySha256s: [FP],
  };
  assert.equal(verifyConfirmedAbsence(input).reason, UNVERIFIED);
});

test("source rows that are duplicated, out of range or off the minute grid are a content mismatch", () => {
  const base = minutesOf(T).slice(3);
  assert.equal(reason(valid({ readSourceCloses: () => [...base, base[0]] })), MISMATCH);
  assert.equal(reason(valid({ readSourceCloses: () => [...base, T + MIN] })), MISMATCH);
  assert.equal(reason(valid({ readSourceCloses: () => [...base, T - BAR] })), MISMATCH);
  assert.equal(reason(valid({ readSourceCloses: () => [...base, base[0] + 1] })), MISMATCH);
  assert.equal(reason(valid({ readSourceCloses: () => [...base, Number.NaN] })), MISMATCH);
});

test("the absence runs must hash to the manifest's recorded transformation config", () => {
  assert.equal(reason(valid({ expectedConfigSha256: "0".repeat(64) })), UNVERIFIED);
  const v = valid();
  assert.equal(reason(valid({ listAbsence: () => [] })), UNVERIFIED, "an empty proof refuses");
  assert.equal(reason({ ...v, listAbsence: () => [{ ...v.run, evidenceFingerprintSha256: OTHER_FP }] }), UNVERIFIED);
});

test("every absence run's evidence must be one of the manifest's raw source identities (hash consistent, fingerprint foreign)", () => {
  const v = valid();
  const foreign = { ...v.run, evidenceFingerprintSha256: OTHER_FP };
  assert.equal(reason({ ...v, listAbsence: () => [foreign], expectedConfigSha256: absenceConfigSha256(BAR, [foreign]) }), UNVERIFIED);
});

test("every missing source minute must lie inside a confirmed absence run (hash and fingerprint consistent, coverage short)", () => {
  const v = valid();
  const short = { ...v.run, lastAbsentCloseMs: v.gap[1] }; // leaves the third missing minute uncovered
  assert.equal(reason({ ...v, listAbsence: () => [short], expectedConfigSha256: absenceConfigSha256(BAR, [short]) }), UNVERIFIED);
  const late = { ...v.run, firstAbsentCloseMs: v.gap[1] }; // leaves the first missing minute uncovered
  assert.equal(reason({ ...v, listAbsence: () => [late], expectedConfigSha256: absenceConfigSha256(BAR, [late]) }), UNVERIFIED);
});

test("an empty list of missing bars proves nothing and refuses", () => {
  assert.equal(reason(valid({ missingTargetCloses: [] })), UNVERIFIED);
});
