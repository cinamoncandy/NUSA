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

const newestManifestRow = (db, market) => db.connection.prepare("SELECT dataset_id AS d FROM research_dataset_manifests WHERE manifest_json LIKE ? ORDER BY rowid DESC LIMIT 1").get(`%"market":"${market}"%`).d;
const throwsCode = (fn) => { try { fn(); } catch (error) { return error.code; } return null; };

test("a damaged newer target row fails closed instead of being skipped (review finding on PR 3615)", () => withStore(({ db, ms, base }) => {
  put(ms, base, { market: "KRW-BTC", interval: "1m", datasetId: "ds-btc-old" });
  put(ms, base, { market: "KRW-BTC", interval: "1m", datasetId: "ds-btc-new" });
  assert.equal(ms.latest("KRW-BTC", "1m").datasetId, "ds-btc-new");
  // Damage the newer row's JSON so its market reads ETH, without touching its checksum: the old text-narrowed lookup silently returned ds-btc-old.
  const row = db.connection.prepare("SELECT manifest_json AS j FROM research_dataset_manifests WHERE dataset_id = 'ds-btc-new'").get().j;
  db.connection.prepare("UPDATE research_dataset_manifests SET manifest_json = ? WHERE dataset_id = 'ds-btc-new'").run(row.replace('"market":"KRW-BTC"', '"market":"KRW-ETH"'));
  assert.equal(throwsCode(() => ms.latest("KRW-BTC", "1m")), "MANIFEST_CHECKSUM_MISMATCH");
}));

test("an incomplete legacy index fails closed instead of skipping a damaged newer target row", () => withStore(({ db, ms, base }) => {
  put(ms, base, { market: "KRW-BTC", interval: "1m", datasetId: "ds-btc-old" });
  for (let i = 0; i < 24; i += 1) put(ms, base, { market: "KRW-ETH", interval: "1m", datasetId: `ds-eth-backlog-${i}` });
  put(ms, base, { market: "KRW-BTC", interval: "1m", datasetId: "ds-btc-new" });
  const row = db.connection.prepare("SELECT manifest_json AS j FROM research_dataset_manifests WHERE dataset_id = 'ds-btc-new'").get().j;
  db.connection.prepare("UPDATE research_dataset_manifests SET manifest_json = ? WHERE dataset_id = 'ds-btc-new'").run(row.replace('"market":"KRW-BTC"', '"market":"KRW-ETH"'));
  db.connection.exec("DELETE FROM research_dataset_manifest_lookup"); // Simulate an older database while background indexing is in progress.
  const upgrading = new SqliteResearchDatasetManifestStore(db);
  const indexOneSlice = upgrading.indexPending.bind(upgrading);
  upgrading.indexPending = () => indexOneSlice(0); // One 25-row slice leaves the two newest rows unindexed deterministically.
  assert.equal(throwsCode(() => upgrading.latest("KRW-BTC", "1m")), "MANIFEST_INDEX_INCOMPLETE");
}));

test("rows already stored before the index existed are verified and indexed, and the answer equals the full scan", () => withStore(({ db, ms, base }) => {
  const markets = ["KRW-BTC", "KRW-ETH"]; let n = 0;
  for (let cycle = 0; cycle < 4; cycle += 1) for (const market of markets) put(ms, base, { market, interval: "1m", datasetId: `ds-${market}-${cycle}-${n++}` });
  db.connection.exec("DELETE FROM research_dataset_manifest_lookup"); // as on a host upgraded from the earlier schema
  const upgraded = new SqliteResearchDatasetManifestStore(db);
  assert.deepEqual(upgraded.latest("KRW-BTC", "1m"), reference(db, "KRW-BTC", "1m"), "partly indexed: still the same answer");
  assert.equal(upgraded.indexPending(1e9).complete, true);
  assert.equal(db.connection.prepare("SELECT COUNT(*) AS n FROM research_dataset_manifest_lookup").get().n, db.connection.prepare("SELECT COUNT(*) AS n FROM research_dataset_manifests").get().n, "every manifest row is indexed");
  for (const market of [...markets, "KRW-SOL"]) assert.deepEqual(upgraded.latest(market, "1m"), reference(db, market, "1m"), market);
}));

test("a row persisted while older rows are still waiting does not break the index, and a later pass picks the older rows up", () => withStore(({ db, ms, base }) => {
  put(ms, base, { market: "KRW-BTC", interval: "1m", datasetId: "ds-a" });
  put(ms, base, { market: "KRW-ETH", interval: "1m", datasetId: "ds-b" });
  db.connection.exec("DELETE FROM research_dataset_manifest_lookup");
  const upgraded = new SqliteResearchDatasetManifestStore(db);
  put(upgraded, base, { market: "KRW-SOL", interval: "1m", datasetId: "ds-c" }); // older rows are not indexed yet
  assert.equal(db.connection.prepare("SELECT COUNT(*) AS n FROM research_dataset_manifest_lookup").get().n, 0, "no gap is created in the index");
  assert.equal(upgraded.indexPending(1e9).complete, true);
  assert.deepEqual(db.connection.prepare("SELECT dataset_id AS d, market AS m FROM research_dataset_manifest_lookup WHERE dataset_id LIKE 'ds-%' ORDER BY src_rowid").all().map((r) => `${r.d}:${r.m}`), ["ds-a:KRW-BTC", "ds-b:KRW-ETH", "ds-c:KRW-SOL"]);
  assert.equal(upgraded.latest("KRW-ETH", "1m").datasetId, "ds-b");
}));

test("a row that never verified makes a newer lookup fail closed, never an older one, and a repaired row is accepted again", () => withStore(({ db, ms, base }) => {
  put(ms, base, { market: "KRW-BTC", interval: "1m", datasetId: "ds-btc-good" });
  put(ms, base, { market: "KRW-SOL", interval: "1m", datasetId: "ds-sol-bad" });
  const goodSha = db.connection.prepare("SELECT manifest_sha256 AS s FROM research_dataset_manifests WHERE dataset_id = 'ds-sol-bad'").get().s;
  db.connection.exec("DELETE FROM research_dataset_manifest_lookup");
  db.connection.prepare("UPDATE research_dataset_manifests SET manifest_sha256 = ? WHERE dataset_id = 'ds-sol-bad'").run("0".repeat(64));
  const upgraded = new SqliteResearchDatasetManifestStore(db);
  assert.equal(throwsCode(() => { upgraded.indexPending(1e9); upgraded.latest("KRW-BTC", "1m"); }), "MANIFEST_CHECKSUM_MISMATCH", "the unverifiable row is newer than the BTC match, as in the full scan");
  db.connection.prepare("UPDATE research_dataset_manifests SET manifest_sha256 = ? WHERE dataset_id = 'ds-sol-bad'").run(goodSha);
  assert.equal(upgraded.latest("KRW-BTC", "1m").datasetId, "ds-btc-good", "repaired: verified again and accepted");
  assert.equal(upgraded.latest("KRW-SOL", "1m").datasetId, "ds-sol-bad");
}));

test("with the index complete the newest-manifest lookup stays in milliseconds as large manifests accumulate", () => withStore(({ db, ms, base }) => {
  const filler = "x".repeat(30_000);
  for (let i = 0; i < 1500; i += 1) put(ms, base, { market: i % 5 === 0 ? "KRW-BTC" : "KRW-ETH", interval: "1m", datasetId: `ds-${i}`, filler });
  assert.equal(ms.indexPending(1e9).complete, true);
  const times = [];
  for (let k = 0; k < 20; k += 1) { const t = process.hrtime.bigint(); ms.latest("KRW-BTC", "1m"); times.push(Number(process.hrtime.bigint() - t) / 1e6); }
  times.sort((a, b) => a - b);
  assert.ok(times[10] < 25, `median lookup ${times[10]} ms`);
  assert.equal(ms.latest("KRW-BTC", "1m").datasetId, "ds-1495");
}));
