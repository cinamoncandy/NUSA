"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SqliteDatabase, SqliteResearchCandleStore, classifyCandleCoverage } = require("../dist/packages/storage/src/index.js");

const M = 60_000, T0 = 1_797_000_000_000 - (1_797_000_000_000 % M);
const candle = (i, volume) => ({ closeTimeMs: T0 + i * M, open: 1, high: 1, low: 1, close: 1, ...(volume === undefined ? {} : { volume }) });
const run = (first, last) => ({ market: "KRW-BTC", intervalMs: M, firstAbsentCloseMs: T0 + first * M, lastAbsentCloseMs: T0 + last * M, beforeCloseMs: T0 + (first - 1) * M, afterCloseMs: T0 + (last + 1) * M, evidenceFingerprintSha256: "a".repeat(64), observedAt: "2026-12-12T00:00:00.000Z" });

test("contract: a stored candle is PRESENT; a proven exchange omission is NO_TRADE; anything else is UNKNOWN, never zero", () => {
  const c = classifyCandleCoverage({ intervalMs: M, fromCloseMs: T0, toCloseMs: T0 + 7 * M,
    candles: [{ closeTimeMs: T0, volume: 2.5 }, { closeTimeMs: T0 + M, volume: 0 }, { closeTimeMs: T0 + 4 * M, volume: null }, { closeTimeMs: T0 + 7 * M, volume: 1 }],
    absences: [{ firstAbsentCloseMs: T0 + 2 * M, lastAbsentCloseMs: T0 + 3 * M }] });
  assert.equal(c.buckets, 8);
  assert.equal(c.present, 4);
  assert.equal(c.noTrade, 2);
  assert.equal(c.unknown, 2);
  assert.equal(c.volumeKnown, 3, "a null volume is unknown, not zero");
  assert.equal(c.volumeZero, 1, "a reported 0 is a real zero");
  assert.deepEqual(c.unknownRuns, [{ firstCloseMs: T0 + 5 * M, lastCloseMs: T0 + 6 * M }]);
});

test("the window must be aligned; a misaligned or reversed window is refused", () => {
  assert.throws(() => classifyCandleCoverage({ intervalMs: M, fromCloseMs: T0 + 1, toCloseMs: T0 + M, candles: [], absences: [] }), /aligned/);
  assert.throws(() => classifyCandleCoverage({ intervalMs: M, fromCloseMs: T0 + M, toCloseMs: T0, candles: [], absences: [] }), /aligned/);
});

test("store.coverage reads candles and verified absence runs; a run voided by a later candle is no longer trusted", () => {
  const store = new SqliteResearchCandleStore(new SqliteDatabase(":memory:"));
  store.append("KRW-BTC", M, [candle(0, 1), candle(1), candle(4, 0)]);
  assert.equal(store.recordAbsence(run(2, 3)), true);
  const c = store.coverage("KRW-BTC", M, T0, T0 + 5 * M);
  assert.deepEqual({ present: c.present, noTrade: c.noTrade, unknown: c.unknown, volumeKnown: c.volumeKnown, volumeZero: c.volumeZero }, { present: 3, noTrade: 2, unknown: 1, volumeKnown: 2, volumeZero: 1 });
  store.append("KRW-BTC", M, [candle(2, 3)]);
  const after = store.coverage("KRW-BTC", M, T0, T0 + 5 * M);
  assert.deepEqual({ present: after.present, noTrade: after.noTrade, unknown: after.unknown }, { present: 4, noTrade: 0, unknown: 2 }, "the voided run's other minute becomes unknown, not no-trade");
});

test("listAbsence checks every run's bounds with one close-time query (no per-run candle read)", () => {
  const src = require("node:fs").readFileSync("packages/storage/src/researchCandleStore.ts", "utf8");
  const body = src.slice(src.indexOf("public listAbsence("), src.indexOf("public coverage("));
  assert.doesNotMatch(body, /this\.read\(/, "no per-run read");
  assert.match(body, /SELECT close_time_ms AS t FROM/);
  const store = new SqliteResearchCandleStore(new SqliteDatabase(":memory:"));
  const k = (i) => candle(i, 1);
  store.append("KRW-BTC", M, [k(0), k(2), k(4), k(6), k(9)]);
  for (const [a, b] of [[1, 1], [3, 3], [5, 5], [7, 8]]) assert.equal(store.recordAbsence(run(a, b)), true);
  assert.deepEqual(store.listAbsence("KRW-BTC", M, T0, T0 + 9 * M).map((r) => (r.firstAbsentCloseMs - T0) / M), [1, 3, 5, 7]);
});
