"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const b = require("../scripts/lib/nexus-budget");

const T0 = 1_800_000_000_000;
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const make = (limits = { tokens: 1000, minutes: 60, retries: 3 }) => b.createLedger({ runId: "run-one", limits, now: T0 });

test("fresh ledger allows; unreported dimensions are UNMEASURED, never zero", () => {
  const result = b.check(make(), T0 + 60_000);
  assert.equal(result.verdict, "ALLOW");
  assert.deepEqual(result.unmeasured.sort(), ["retries", "tokens"]);
  assert.equal(result.usage.minutes, 1);
});

test("WARN at 80% and STOP at the limit, for each dimension", () => {
  assert.equal(b.check(b.charge(make(), { tokens: 800 }), T0).verdict, "WARN");
  const stop = b.check(b.charge(make(), { tokens: 1000 }), T0);
  assert.deepEqual([stop.verdict, stop.reasons], ["STOP", ["TOKENS_LIMIT_REACHED"]]);
  assert.deepEqual(b.check(make(), T0 + 60 * 60_000).reasons, ["MINUTES_LIMIT_REACHED"]);
  assert.deepEqual(b.check(b.charge(make(), { retries: 3 }), T0).reasons, ["RETRIES_LIMIT_REACHED"]);
});

test("charges accumulate and are sealed; edits and bad shapes are rejected", () => {
  const ledger = b.charge(b.charge(make(), { tokens: 100, credits: 1 }), { tokens: 50 });
  assert.equal(ledger.used.tokens, 150);
  assert.equal(ledger.charges, 2);
  const text = JSON.stringify(ledger);
  assert.deepEqual(b.parseLedger(text), ledger);
  assert.equal(codeOf(() => b.parseLedger(text.replace('"tokens":1000', '"tokens":999999'))), "LEDGER_CORRUPT", "raising a limit by hand breaks the seal");
  assert.equal(codeOf(() => b.parseLedger(text.replace('"tokens":150', '"tokens":0'))), "LEDGER_CORRUPT", "lowering usage by hand breaks the seal");
  assert.equal(codeOf(() => b.parseLedger("{")), "LEDGER_CORRUPT");
});

test("invalid limits, charges and clocks fail closed", () => {
  assert.equal(codeOf(() => make({})), "LIMITS_INVALID");
  assert.equal(codeOf(() => make({ tokens: 0 })), "LIMITS_INVALID");
  assert.equal(codeOf(() => make({ dollars: 5 })), "LIMITS_INVALID");
  assert.equal(codeOf(() => b.charge(make(), { tokens: -1 })), "CHARGE_INVALID");
  assert.equal(codeOf(() => b.charge(make(), { tokens: NaN })), "CHARGE_INVALID");
  assert.equal(codeOf(() => b.charge(make(), { minutes: 5 })), "CHARGE_INVALID", "minutes come from the clock, not from a caller");
  assert.equal(b.check(make(), T0 - 1).verdict, "STOP", "a clock before the start is not trusted");
});
