"use strict";
// The newest manifest for a market and interval must be the same one the earlier full scan found, found without loading or hashing the whole table.
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const { SqliteDatabase, SqliteResearchCandleStore, SqliteResearchDatasetManifestStore } = require("../dist/packages/storage/src/index.js");
const { materializeResearchDatasetManifest } = require("../dist/apps/cloud/src/researchDatasetManifestMaterializer.js");
const { UPBIT_CANDLE_SOURCE_FINGERPRINT } = require("../dist/apps/cloud/src/researchCandleBackfill.js");

const M = 60_000; const BASE = Math.floor(Date.UTC(2026, 10, 1) / M) * M;

function withStore(work) {
  const dir = mkdtempSync(join(tmpdir(), "nusa-manifest-latest-"));
  const db = new SqliteDatabase(join(dir, "state.db"));
  try {
    const cs = new SqliteResearchCandleStore(db);
    const rows = [];
    for (let i = 0; i < 400; i += 1) rows.push({ closeTimeMs: BASE + (i + 1) * M, open: 100, high: 101, low: 99, close: 100.5, volume: 1 });
    cs.appendWithMaterial("KRW-BTC", M, rows, { source: "UPBIT_PUBLIC_CANDLES", sourceFingerprint: UPBIT_CANDLE_SOURCE_FINGERPRINT, evidenceFingerprintSha256: "a".repeat(64), missingBuckets: 0, incompleteBuckets: 0, rejectedObservations: 0 });
    const ms = new SqliteResearchDatasetManifestStore(db);
    const base = materializeResearchDatasetManifest({ store: ms, candleStore: cs, market: "KRW-BTC", intervalMs: M, candles: cs.read("KRW-BTC", M, BASE + M, BASE + 400 * M), source: `upbit-1m-closed:KRW-BTC:${M}`, createdAt: "2026-11-17T00:00:00.000Z", sourceCommitSha: "a".repeat(40) });
    return work({ db, ms, base });
  } finally { db.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the handle a moment */ } }
}
const put = (ms, base, over) => { const m = { ...base, ...over }; ms.persist(m); return m.datasetId; };
// The earlier algorithm, kept here as the reference: load every row, newest first, verify each, return the first match.
function reference(db, market, interval) {
  const rows = db.connection.prepare("SELECT dataset_id AS d, manifest_json AS j, manifest_sha256 AS s FROM research_dataset_manifests ORDER BY rowid DESC").all();
  for (const row of rows) {
    const m = JSON.parse(row.j);
    if (createHash("sha256").update(JSON.stringify(m)).digest("hex") !== row.s) throw new Error("MANIFEST_CHECKSUM_MISMATCH");
    if (m.market === market && m.interval === interval) return m;
  }
  return undefined;
}

test("the newest match is the same one the full scan returns, across interleaved markets and intervals", () => withStore(({ db, ms, base }) => {
  const markets = ["KRW-BTC", "KRW-ETH", "KRW-SOL"]; const intervals = ["1m", "15m", "60m"];
  let n = 0;
  for (let cycle = 0; cycle < 6; cycle += 1) for (const market of markets) for (const interval of intervals) put(ms, base, { market, interval, datasetId: `ds-${market}-${interval}-${cycle}-${n++}` });
  for (const market of [...markets, "KRW-NEAR"]) for (const interval of [...intervals, "5m"]) {
    assert.deepEqual(ms.latest(market, interval), reference(db, market, interval), `${market} ${interval}`);
  }
  assert.equal(ms.latest("KRW-NEAR", "1m"), undefined);
  assert.match(ms.latest("KRW-ETH", "15m").datasetId, /-5-/, "the last cycle wins");
}));

test("a row that only mentions another market or interval in its text is not mistaken for a match", () => withStore(({ ms, base }) => {
  const real = put(ms, base, { market: "KRW-ETH", interval: "1m", datasetId: "ds-real-eth" });
  put(ms, base, { market: "KRW-BTC", interval: "15m", datasetId: "ds-decoy", note: { market: "KRW-ETH", interval: "1m" }, text: '"market":"KRW-ETH","interval":"1m"' });
  assert.equal(ms.latest("KRW-ETH", "1m").datasetId, real, "the newer decoy contains the needles but is not an ETH 1m manifest");
}));

test("what is returned is still fully verified, and an unrelated corrupt row no longer breaks the lookup", () => withStore(({ db, ms, base }) => {
  put(ms, base, { market: "KRW-BTC", interval: "1m", datasetId: "ds-btc-good" });
  put(ms, base, { market: "KRW-SOL", interval: "1m", datasetId: "ds-sol-corrupt" });
  db.connection.prepare("UPDATE research_dataset_manifests SET manifest_sha256 = ? WHERE dataset_id = 'ds-sol-corrupt'").run("0".repeat(64));
  assert.equal(ms.latest("KRW-BTC", "1m").datasetId, "ds-btc-good", "an unrelated corrupt row is skipped by the lookup (reading it by id still fails)");
  assert.throws(() => ms.latest("KRW-SOL", "1m"), (e) => e.code === "MANIFEST_CHECKSUM_MISMATCH", "the matching row is verified");
  assert.throws(() => ms.read("ds-sol-corrupt"), (e) => e.code === "MANIFEST_CHECKSUM_MISMATCH");
}));

test("malformed market or interval codes return nothing instead of reaching the query", () => withStore(({ ms, base }) => {
  put(ms, base, { market: "KRW-BTC", interval: "1m", datasetId: "ds-x" });
  for (const [m, i] of [["krw-btc", "1m"], ["KRW-BTC", "1 minute"], ['KRW-BTC"', "1m"], ["", ""]]) assert.equal(ms.latest(m, i), undefined);
}));
