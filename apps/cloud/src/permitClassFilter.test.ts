import assert from "node:assert/strict";
import test from "node:test";
import { LEGACY_UNTAGGED_UNTIL, isStrategyEvidence, rowTimeOf, strategyEvidenceOnly } from "./permitClassFilter";

const BEFORE = Date.parse("2026-12-02T12:00:00Z");
const CUTOFF = Date.parse(LEGACY_UNTAGGED_UNTIL);
const AFTER = CUTOFF + 1;
const fill = (extra: Record<string, unknown>) => ({ id: "f1", orderId: "o1", market: "KRW-BTC", filledAt: BEFORE, ...extra });
const counts = (row: unknown) => isStrategyEvidence(row, rowTimeOf.fill);

test("the cutoff is the fixed UTC instant of the work order", () => {
  assert.equal(LEGACY_UNTAGGED_UNTIL, "2026-12-03T00:00:00Z");
});

test("COMMISSIONING never counts, STRATEGY counts, whatever the time", () => {
  assert.equal(counts(fill({ permitClass: "COMMISSIONING" })), false);
  assert.equal(counts(fill({ permitClass: "COMMISSIONING", filledAt: 0 })), false);
  assert.equal(counts(fill({ permitClass: "STRATEGY" })), true);
  assert.equal(counts(fill({ permitClass: "STRATEGY", filledAt: AFTER })), true);
  assert.equal(counts(fill({ permitClass: "STRATEGY", filledAt: undefined })), true, "a STRATEGY row with a missing time is counted");
  assert.equal(counts({ permitClass: "STRATEGY" }), true);
});

test("an unknown, null or wrongly typed class is dropped (fail closed)", () => {
  for (const bad of ["strategy", "Commissioning", "", "PERMIT", null, 0, 1, true, false, {}, [], ["STRATEGY"], Symbol("x")]) {
    assert.equal(counts(fill({ permitClass: bad })), false, String(bad));
  }
});

test("an absent class counts only as a legacy row: strictly before the cutoff and with a readable time", () => {
  assert.equal(counts(fill({})), true, "an existing row before the cutoff keeps counting");
  assert.equal(counts(fill({ filledAt: CUTOFF - 1 })), true);
  assert.equal(counts(fill({ filledAt: CUTOFF })), false, "exactly at the cutoff instant: dropped");
  assert.equal(counts(fill({ filledAt: AFTER })), false);
  assert.equal(counts(fill({ filledAt: undefined })), false, "missing time");
  assert.equal(counts(fill({ filledAt: null })), false);
  assert.equal(counts(fill({ filledAt: "not a time" })), false, "unparsable time");
  assert.equal(counts(fill({ filledAt: -1 })), false);
  assert.equal(counts(fill({ filledAt: Number.NaN })), false);
  assert.equal(counts(fill({ filledAt: Number.POSITIVE_INFINITY })), false);
  assert.equal(counts(fill({ filledAt: 1.5 })), false);
  assert.equal(counts(fill({ filledAt: "2026-12-02" })), false, "a date without a time of day is not an instant");
  assert.equal(counts(fill({ filledAt: "2026-12-02T12:00:00+09:00" })), false, "only UTC (Z) strings are read");
});

test("ISO-8601 UTC strings and epoch milliseconds are both read, with the same boundary", () => {
  assert.equal(isStrategyEvidence({ decidedAt: "2026-12-02T23:59:59Z" }, rowTimeOf.decision), true);
  assert.equal(isStrategyEvidence({ decidedAt: "2026-12-02T23:59:59.999Z" }, rowTimeOf.decision), true);
  assert.equal(isStrategyEvidence({ decidedAt: "2026-12-03T00:00:00Z" }, rowTimeOf.decision), false);
  assert.equal(isStrategyEvidence({ decidedAt: "2026-12-03T00:00:00.000Z" }, rowTimeOf.decision), false);
  assert.equal(isStrategyEvidence({ decidedAt: CUTOFF - 1 }, rowTimeOf.decision), true);
  assert.equal(isStrategyEvidence({ decidedAt: CUTOFF }, rowTimeOf.decision), false);
});

test("the per-type time accessors read the existing field of each type", () => {
  assert.equal(isStrategyEvidence({ occurredAt: BEFORE }, rowTimeOf.journalEntry), true);
  assert.equal(isStrategyEvidence({ occurredAt: AFTER }, rowTimeOf.journalEntry), false);
  assert.equal(isStrategyEvidence({ submittedAt: BEFORE }, rowTimeOf.order), true);
  assert.equal(isStrategyEvidence({ updatedAt: AFTER }, rowTimeOf.order), false);
  assert.equal(isStrategyEvidence({ filledAt: BEFORE }, rowTimeOf.decision), false, "a fill field is not a decision time");
});

test("anything that is not a plain object is dropped", () => {
  for (const bad of [null, undefined, 0, "row", true, [], [fill({})], () => 1]) assert.equal(counts(bad), false, String(bad));
});

test("a getter, a Proxy or a time reader that throws is dropped, never an exception", () => {
  const getter = { get permitClass(): string { throw new Error("hostile"); } };
  assert.equal(counts(getter), false);
  assert.equal(counts(new Proxy({}, { get() { throw new Error("hostile"); } })), false);
  assert.equal(isStrategyEvidence({}, () => { throw new Error("hostile"); }), false);
  const flipping = { get permitClass(): string { return "STRATEGY"; } };
  assert.equal(counts(flipping), true);
});

test("strategyEvidenceOnly keeps order, drops commissioning, tolerates bad input", () => {
  const rows = [fill({ id: "a" }), fill({ id: "b", permitClass: "COMMISSIONING" }), fill({ id: "c", permitClass: "STRATEGY" }), fill({ id: "d", filledAt: AFTER })];
  assert.deepEqual(strategyEvidenceOnly(rows, rowTimeOf.fill).map((row) => row.id), ["a", "c"]);
  assert.deepEqual(strategyEvidenceOnly(null, rowTimeOf.fill), []);
  assert.deepEqual(strategyEvidenceOnly(undefined, rowTimeOf.fill), []);
  assert.deepEqual(strategyEvidenceOnly("rows" as unknown as never[], rowTimeOf.fill), []);
  assert.equal(strategyEvidenceOnly(rows, rowTimeOf.fill) !== rows, true);
});
