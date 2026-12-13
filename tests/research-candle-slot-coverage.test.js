"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { SqliteDatabase, SqliteResearchCandleStore, ResearchCandleStoreError, classifyCandleSlots, CANDLE_SLOT_KINDS } = require("../dist/packages/storage/src/index.js");

const M = 60_000;
const c = (n, volume) => ({ closeTimeMs: n * M, open: 100, high: 110, low: 95, close: 105, ...(volume === undefined ? {} : { volume }) });

test("every slot is exactly one of five kinds: traded, real zero volume, volume not stored, confirmed no trades, unknown missing", () => {
  const candles = [c(10, 5), c(11, 0), c(12), c(15, 2)];
  const cov = classifyCandleSlots(M, 10 * M, 16 * M, candles, [{ firstAbsentCloseMs: 13 * M, lastAbsentCloseMs: 14 * M }]);
  assert.equal(cov.slots, 7);
  assert.deepEqual(cov.counts, { TRADED: 2, ZERO_VOLUME: 1, VOLUME_NOT_STORED: 1, CONFIRMED_NO_TRADES: 2, UNKNOWN_MISSING: 1 });
  assert.equal(Object.values(cov.counts).reduce((a, b) => a + b, 0), cov.slots, "the kinds add up to the slots");
  assert.deepEqual(cov.unknownSample, [16 * M], "the one slot we cannot explain is named");
  assert.deepEqual(CANDLE_SLOT_KINDS, ["TRADED", "ZERO_VOLUME", "VOLUME_NOT_STORED", "CONFIRMED_NO_TRADES", "UNKNOWN_MISSING"]);
});

test("a missing candle without exchange confirmation is unknown, never zero volume; a stored candle without a volume is not zero either", () => {
  const cov = classifyCandleSlots(M, 10 * M, 12 * M, [c(10)], []);
  assert.deepEqual(cov.counts, { TRADED: 0, ZERO_VOLUME: 0, VOLUME_NOT_STORED: 1, CONFIRMED_NO_TRADES: 0, UNKNOWN_MISSING: 2 });
});

test("the unknown sample is capped and says so", () => {
  const cov = classifyCandleSlots(M, 0, 99 * M, [], []);
  assert.equal(cov.counts.UNKNOWN_MISSING, 100);
  assert.equal(cov.unknownSample.length, 20);
  assert.equal(cov.unknownSampleTruncated, true);
});

test("a bad window is refused", () => {
  for (const args of [[M, 10 * M, 9 * M], [M, 10 * M + 1, 12 * M], [500, 0, 1000], [M, 0, 2_000_000 * M]]) {
    assert.throws(() => classifyCandleSlots(args[0], args[1], args[2], [], []), (e) => e instanceof ResearchCandleStoreError && e.code === "INVALID_WINDOW");
  }
});

test("the store reports coverage from its own candles and exchange-confirmed absence runs", () => {
  const db = new SqliteDatabase(join(mkdtempSync(join(tmpdir(), "nusa-cov-")), "c.db"));
  const store = new SqliteResearchCandleStore(db);
  store.append("KRW-BTC", M, [c(10, 3), c(13, 0), c(15, 1)]);
  assert.equal(store.recordAbsence({ market: "KRW-BTC", intervalMs: M, firstAbsentCloseMs: 11 * M, lastAbsentCloseMs: 12 * M, beforeCloseMs: 10 * M, afterCloseMs: 13 * M, evidenceFingerprintSha256: "a".repeat(64), observedAt: "2026-12-12T00:00:00.000Z" }), true);
  const cov = store.slotCoverage("KRW-BTC", M, 10 * M, 15 * M);
  assert.deepEqual(cov.counts, { TRADED: 2, ZERO_VOLUME: 1, VOLUME_NOT_STORED: 0, CONFIRMED_NO_TRADES: 2, UNKNOWN_MISSING: 1 });
  assert.deepEqual(cov.unknownSample, [14 * M], "close 14 has no candle and no confirmation");
  db.close();
});
