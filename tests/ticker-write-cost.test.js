"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { SqlitePaperMarketObservationRepository } = require("../dist/packages/storage/src/paperMarketObservationRepository.js");
const { PaperLearningEventRecorder } = require("../dist/apps/cloud/src/paperLearningObservability.js");

const TABLE = "paper_public_market_observations";
const inTemp = (run) => { const dir = mkdtempSync(join(tmpdir(), "nusa-ticker-write-")); try { return run(dir); } finally { rmSync(dir, { recursive: true, force: true }); } };

/** Small deterministic generator, so a failure is reproducible. */
function random(seed) { let state = seed; return () => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state / 2_147_483_648; }; }

/** The retention rule as it was before the index walk: keep the newest `cap` rows (of those before the floor). */
function referenceKept(rows, cap, floor) {
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const eligible = rows.filter((row) => floor === undefined || row.at < floor).sort((a, b) => b.at - a.at || compare(b.market, a.market) || compare(b.id, a.id));
  const removed = new Set(eligible.slice(cap).map((row) => row.id));
  return rows.filter((row) => !removed.has(row.id)).map((row) => row.id).sort();
}

test("the index walk keeps exactly the rows the full sort kept: ties, many markets, small and large surplus, with and without a floor", () => inTemp((dir) => {
  const next = random(20261227);
  for (let round = 0; round < 60; round += 1) {
    const db = new SqliteDatabase(join(dir, `r${round}.db`));
    try {
      const cap = 2 + Math.floor(next() * 30);
      const surplus = round % 10 === 0 ? 300 : Math.floor(next() * 12);
      const markets = ["KRW-A", "KRW-AB", "KRW-B", "KRW-Z"].slice(0, 1 + Math.floor(next() * 4));
      const insert = db.connection.prepare(`INSERT INTO ${TABLE} VALUES (?, ?, ?, ?, ?)`);
      const rows = [];
      for (let i = 0; i < cap + surplus; i += 1) {
        const row = { id: `id-${String(Math.floor(next() * 1e9)).padStart(9, "0")}-${i}`, market: markets[Math.floor(next() * markets.length)], at: Math.floor(next() * 40) };
        insert.run(row.id, row.market, row.at, "{}", `${round}-${i}`);
        rows.push(row);
      }
      const floor = round % 2 === 0 ? undefined : Math.floor(next() * 40);
      const repository = new SqlitePaperMarketObservationRepository(db, cap);
      repository.deleteOldestBeyondCap(floor);
      const kept = db.connection.prepare(`SELECT observation_id AS id FROM ${TABLE}`).all().map((row) => row.id).sort();
      assert.deepEqual(kept, referenceKept(rows, cap, floor), `round ${round} cap ${cap} surplus ${surplus} floor ${floor}`);
    } finally { db.close(); }
  }
}));

test("removing one surplus row does not sort the table", () => inTemp((dir) => {
  const db = new SqliteDatabase(join(dir, "plan.db"));
  try {
    const plan = db.connection.prepare(`EXPLAIN QUERY PLAN SELECT observation_id, observed_at_ms FROM ${TABLE} WHERE market = ? AND observed_at_ms < ? ORDER BY observed_at_ms ASC, observation_id ASC LIMIT ?`).all("KRW-BTC", 1, 1).map((row) => row.detail).join("; ");
    assert.match(plan, /SEARCH .*idx_paper_public_market_observations_window/);
    assert.doesNotMatch(plan, /TEMP B-TREE/);
  } finally { db.close(); }
}));

const event = (i) => ({ cycleId: `c${i}`, stage: "MARKET_DATA", occurredAt: 1_000 + i, market: "KRW-BTC", status: "PASS" });

test("the display history survives a restart, stays capped, and writes only inside its work label", () => inTemp((dir) => {
  const persistencePath = join(dir, "state.db");
  let labelled = 0;
  const writer = new PaperLearningEventRecorder({ persistencePath, maximumEvents: 5, runWrite: (write) => { labelled += 1; write(); } });
  for (let i = 0; i < 9; i += 1) writer.record(event(i));
  writer.record(event(8));
  assert.equal(labelled, 9, "a duplicate is not written again");
  writer.close();
  const db = new DatabaseSync(persistencePath);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM paper_learning_observability_events").get().n, 5);
  db.close();
  const restarted = new PaperLearningEventRecorder({ persistencePath, maximumEvents: 5 });
  assert.deepEqual(restarted.replay().map((item) => item.cycleId), ["c4", "c5", "c6", "c7", "c8"]);
  restarted.close();
}));

test("a refused display write leaves no open transaction and recording continues", () => inTemp((dir) => {
  const persistencePath = join(dir, "state.db");
  const recorder = new PaperLearningEventRecorder({ persistencePath });
  recorder.record(event(1));
  const other = new DatabaseSync(persistencePath);
  other.exec("CREATE TRIGGER refuse BEFORE INSERT ON paper_learning_observability_events BEGIN SELECT RAISE(ABORT, 'refused'); END");
  recorder.record(event(2));
  other.exec("DROP TRIGGER refuse");
  recorder.record(event(3));
  assert.deepEqual(recorder.replay().map((item) => item.cycleId), ["c1", "c2", "c3"], "memory keeps every event");
  assert.deepEqual(other.prepare("SELECT occurred_at AS at FROM paper_learning_observability_events ORDER BY occurred_at").all().map((row) => row.at), [1_001, 1_003]);
  other.close();
  recorder.close();
}));

test("the synchronous writes of every ticker run inside a work label in the runtime", () => {
  const source = readFileSync(join(__dirname, "..", "apps/cloud/src/runtime.ts"), "utf8");
  assert.match(source, /withSynchronousWork\("MARKET_OBSERVATION_WRITE", \(\) => paperMarketObservationRepository\?\.append\(/);
  assert.match(source, /withSynchronousWork\("PAPER_LEARNING_WRITE", write\)/);
  assert.match(source, /withSynchronousWork\("DASHBOARD_HYDRATE", \(\) => dashboardHydrator\.hydrate\(effectiveProvider, next\)\)/);
});
