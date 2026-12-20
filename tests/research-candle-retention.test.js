"use strict";
// Retention must keep exactly the newest N candles per market and interval, as the earlier NOT IN (SELECT ... LIMIT N) delete did, without rebuilding an N-row set on every page.
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { SqliteDatabase, SqliteResearchCandleStore } = require("../dist/packages/storage/src/index.js");

const M = 60_000; const BASE = Math.floor(Date.UTC(2026, 9, 1) / M) * M;
const candle = (i) => ({ closeTimeMs: BASE + (i + 1) * M, open: 100 + (i % 7), high: 110, low: 90, close: 101, volume: 1 + (i % 3) });
const MAT = { source: "UPBIT_PUBLIC_CANDLES", sourceFingerprint: "f", evidenceFingerprintSha256: "a".repeat(64), missingBuckets: 0, incompleteBuckets: 0, rejectedObservations: 0 };

function withStore(max, work) {
  const dir = mkdtempSync(join(tmpdir(), "nusa-retention-"));
  const db = new SqliteDatabase(join(dir, "state.db"));
  try { return work(new SqliteResearchCandleStore(db, max), db); } finally { db.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the handle a moment */ } }
}
const closes = (cs, market, from = 0, to = Number.MAX_SAFE_INTEGER) => cs.read(market, M, from || BASE, to === Number.MAX_SAFE_INTEGER ? BASE + 10_000 * M : to).map((c) => c.closeTimeMs);

test("random old, new and overlapping batches leave exactly the newest N, same as a reference model", () => {
  withStore(50, (cs) => {
    const model = new Set(); let seed = 12345; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let round = 0; round < 60; round += 1) {
      const start = rnd(400); const len = 1 + rnd(40);
      const batch = Array.from({ length: len }, (_, k) => candle(start + k));
      if (round % 2 === 0) cs.append("KRW-BTC", M, batch); else cs.appendWithMaterial("KRW-BTC", M, batch, { ...MAT, evidenceFingerprintSha256: String(round).padStart(64, "c") });
      for (const c of batch) model.add(c.closeTimeMs);
      const expected = [...model].sort((a, b) => b - a).slice(0, 50); // the reference: newest N of everything ever written
      model.clear(); for (const x of expected) model.add(x);
      assert.deepEqual(closes(cs, "KRW-BTC"), [...expected].sort((a, b) => a - b), `round ${round}`);
    }
  });
});

test("below the limit nothing is deleted, exactly at the limit nothing is deleted, one over drops only the oldest", () => {
  withStore(5, (cs) => {
    cs.append("KRW-ETH", M, [0, 1, 2, 3].map(candle)); assert.equal(closes(cs, "KRW-ETH").length, 4);
    cs.append("KRW-ETH", M, [4].map(candle)); assert.deepEqual(closes(cs, "KRW-ETH"), [0, 1, 2, 3, 4].map((i) => candle(i).closeTimeMs));
    cs.append("KRW-ETH", M, [5].map(candle)); assert.deepEqual(closes(cs, "KRW-ETH"), [1, 2, 3, 4, 5].map((i) => candle(i).closeTimeMs));
  });
});

test("an old page written when the store is full is dropped at once and never evicts newer rows", () => {
  withStore(5, (cs) => {
    cs.append("KRW-SOL", M, [10, 11, 12, 13, 14].map(candle));
    cs.appendWithMaterial("KRW-SOL", M, [0, 1, 2].map(candle), MAT);
    assert.deepEqual(closes(cs, "KRW-SOL"), [10, 11, 12, 13, 14].map((i) => candle(i).closeTimeMs));
  });
});

test("markets and intervals are trimmed independently", () => {
  withStore(3, (cs) => {
    cs.append("KRW-BTC", M, [0, 1, 2, 3, 4].map(candle));
    cs.append("KRW-XRP", M, [0, 1].map(candle));
    assert.equal(closes(cs, "KRW-BTC").length, 3); assert.equal(closes(cs, "KRW-XRP").length, 2);
  });
});

test("a full-size store is trimmed in milliseconds, not by rebuilding the whole window each page", () => {
  withStore(100_000, (cs) => {
    for (let s = 0; s < 100_000; s += 5000) cs.append("KRW-BTC", M, Array.from({ length: 5000 }, (_, k) => candle(s + k)));
    const times = [];
    for (let p = 0; p < 20; p += 1) { const t = process.hrtime.bigint(); cs.appendWithMaterial("KRW-BTC", M, Array.from({ length: 200 }, (_, k) => candle(50_000 + p * 200 + k)), { ...MAT, evidenceFingerprintSha256: String(p).padStart(64, "d") }); times.push(Number(process.hrtime.bigint() - t) / 1e6); }
    times.sort((a, b) => a - b);
    // Before the fix the median was 52 ms on the same machine; a generous bound keeps this stable on slow CI.
    assert.ok(times[10] < 30, `median page write ${times[10]} ms`);
    assert.equal(cs.count("KRW-BTC", M), 100_000);
  });
});

// Added after the independent review of PR 3628 (Codex, non-blocking notes): pin interval isolation for the SAME market, and what a changed retention value does across a reopen.
const M5 = 5 * M;
const candle5 = (i) => ({ closeTimeMs: BASE + (i + 1) * M5, open: 100, high: 110, low: 90, close: 101, volume: 1 });
const closesAt = (cs, market, interval) => cs.read(market, interval, BASE, BASE + 10_000 * interval).map((c) => c.closeTimeMs);

test("the same market keeps separate retention per interval: trimming one interval never touches the other", () => {
  withStore(4, (cs) => {
    cs.append("KRW-BTC", M, [0, 1, 2, 3, 4, 5].map(candle));
    cs.append("KRW-BTC", M5, [0, 1, 2].map(candle5));
    assert.deepEqual(closesAt(cs, "KRW-BTC", M), [2, 3, 4, 5].map((i) => candle(i).closeTimeMs), "the 1-minute series is cut to its newest 4");
    assert.deepEqual(closesAt(cs, "KRW-BTC", M5), [0, 1, 2].map((i) => candle5(i).closeTimeMs), "the 5-minute series with 3 rows is untouched");
    cs.append("KRW-BTC", M5, [3, 4, 5, 6].map(candle5));
    assert.deepEqual(closesAt(cs, "KRW-BTC", M5), [3, 4, 5, 6].map((i) => candle5(i).closeTimeMs));
    assert.equal(closesAt(cs, "KRW-BTC", M).length, 4, "and the 1-minute series did not change");
  });
});

test("reopening with another retention value: a smaller one trims at the next write, a larger one keeps everything that is there", () => {
  const dir = mkdtempSync(join(tmpdir(), "nusa-retention-reopen-"));
  try {
    let db = new SqliteDatabase(join(dir, "state.db"));
    let cs = new SqliteResearchCandleStore(db, 6);
    cs.append("KRW-ETH", M, [0, 1, 2, 3, 4, 5, 6, 7].map(candle));
    assert.equal(cs.count("KRW-ETH", M), 6);
    db.close();
    db = new SqliteDatabase(join(dir, "state.db"));
    cs = new SqliteResearchCandleStore(db, 3);
    assert.equal(cs.count("KRW-ETH", M), 6, "nothing is deleted just by reopening");
    cs.append("KRW-ETH", M, [8].map(candle));
    assert.deepEqual(closes(cs, "KRW-ETH"), [6, 7, 8].map((i) => candle(i).closeTimeMs), "the next write trims to the new, smaller limit");
    db.close();
    db = new SqliteDatabase(join(dir, "state.db"));
    cs = new SqliteResearchCandleStore(db, 10);
    cs.append("KRW-ETH", M, [9, 10].map(candle));
    assert.equal(cs.count("KRW-ETH", M), 5, "a larger limit never restores deleted rows and deletes nothing");
    db.close();
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the handle a moment */ } }
});
