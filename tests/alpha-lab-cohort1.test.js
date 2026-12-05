"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const c = require("../scripts/alpha-lab/cohort1.js");
const D = 86_400_000;

test("cohort 1 registers exactly three hypotheses with their holds and starts on 2026-12-06", () => {
  assert.deepEqual(c.HYPOTHESES.map((h) => [h.id, h.hold]), [["C1_LOWVOL20_H20", 20], ["C1_REV28_H20", 20], ["C1_STR1_H5", 5]]);
  assert.equal(c.FIRST_SIGNAL_DAY, Date.UTC(2026, 11, 6));
  const doc = fs.readFileSync("docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md", "utf8");
  for (const h of c.HYPOTHESES) assert.match(doc, new RegExp(h.id));
});

test("the self-test passes and no row is built before the first signal day", () => {
  c.selfTest();
  const U = [...Array(25).keys()].map((i) => "M" + i), cl = new Map();
  for (const m of U) { const mp = new Map(); for (let t = c.FIRST_SIGNAL_DAY - 40 * D; t <= c.FIRST_SIGNAL_DAY + 10 * D; t += D) mp.set(t, 100 + (t / D) % 7 + U.indexOf(m)); cl.set(m, mp); }
  const rows = c.buildRows(U, cl, c.FIRST_SIGNAL_DAY + 10 * D);
  for (const k of Object.keys(rows)) assert.equal(rows[k][0].day, "2026-12-06");
});

test("the recorder workflow is scheduled on main and stores records without repository write authority", () => {
  const wf = fs.readFileSync(".github/workflows/research-alpha-lab-cohort1.yml", "utf8");
  assert.match(wf, /cron: "40 0 \* \* \*"/);
  assert.doesNotMatch(wf, /secrets\./);
  assert.match(wf, /contents: read/);
  assert.match(wf, /persist-credentials: false/);
  assert.match(wf, /actions\/upload-artifact@/);
  assert.match(wf, /actions\/download-artifact@/);
  assert.doesNotMatch(wf, /contents: write|workflow_dispatch|git push/);
  assert.doesNotMatch(wf, /push origin (HEAD:)?main/);
});

test("threshold crossing requires review even without a missing day or observed tail loss", () => {
  const rows = Array.from({ length: 365 }, (_, index) => ({
    status: "OK", strategyNet: -0.01, benchmarkReturn: -0.02, net: 0.02 + (index % 2 === 0 ? 0.01 : -0.01), gapMarkets: 0, droppedMarkets: 0,
  }));
  const summary = c.summarizeRows(rows, null);
  assert.equal(summary.verdict, "PASS_PENDING_REVIEW");
  assert.ok(summary.strategyNetReturn < 0 && summary.excessReturn > 0);
  const status = c.summarizeRows([...rows, { status: "NO_DATA" }], null);
  assert.equal(status.verdict, "PASS_PENDING_REVIEW");
  assert.equal(status.noDataDays, 1);
  assert.equal(status.excessReturn, null);
});

test("missing release evidence stops before any fetch; a missed day is caught up from the store; a tampered row is refused", async (t) => {
  const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "cohort1-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const receiptFile = require("node:path").join(dir, "release.json");
  let requests = 0;
  const opts = { now: c.FIRST_SIGNAL_DAY + 2 * D, receiptFile, loadMarkets: () => [],
    fetchMarkets: async () => { requests += 1; const m = new Map(); m.errors = []; return m; } };
  await assert.rejects(c.record(dir, opts), { code: "ENOENT" });
  fs.writeFileSync(receiptFile, "{}");
  await assert.rejects(c.record(dir, opts), /HOLDOUT_RELEASE_INVALID/);
  assert.equal(requests, 0);
  fs.writeFileSync(receiptFile, JSON.stringify({
    schemaVersion: 1, evaluation: "S2-S4", firstDayUtc: "2026-11-05", lastDayUtc: "2026-12-05",
    status: "FINALIZED_AND_RELEASED", releasedAtUtc: new Date(c.FIRST_SIGNAL_DAY).toISOString(),
    resultSha256: "a".repeat(64), reviewSha256: "b".repeat(64),
  }));
  await c.record(dir, opts);
  assert.equal(requests, 1);
  assert.equal(await c.record(dir, opts), "ALREADY_RECORDED");
  assert.equal(requests, 1);
  const file = require("node:path").join(dir, c.HYPOTHESES[0].id + ".jsonl");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("NO_DATA", "OK"));
  await assert.rejects(c.record(dir, opts), /CHECKPOINT_CHAIN_INVALID/);
  assert.equal(requests, 1);
});

test("a restored checkpoint is bound to registration, date and every required file", (t) => {
  const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "cohort1-restore-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const registration = Buffer.from("synthetic registration");
  const files = c.HYPOTHESES.map(({ id }) => require("node:path").join(dir, id + ".jsonl"));
  const row = JSON.stringify(c.chain([{ day: "2026-12-06", status: "NO_DATA" }])[0]) + "\n";
  for (const file of files) fs.writeFileSync(file, row);
  const statusFile = require("node:path").join(dir, "status.json");
  fs.writeFileSync(statusFile, "{}");
  fs.writeFileSync(require("node:path").join(dir, "closes.jsonl"), "");
  const manifest = c.checkpointContents(dir, registration);

  assert.equal(manifest.lastObservationDay, "2026-12-06");
  assert.equal(Object.keys(manifest.files).length, 5);
  assert.doesNotThrow(() => c.verifyCheckpointContents(dir, registration, manifest));
  assert.throws(() => c.verifyCheckpointContents(dir, Buffer.from("changed"), manifest), /CHECKPOINT_CONTENTS_MISMATCH/);
  fs.writeFileSync(statusFile, "{ }");
  assert.throws(() => c.verifyCheckpointContents(dir, registration, manifest), /CHECKPOINT_CONTENTS_MISMATCH/);
  fs.rmSync(files[0]);
  assert.throws(() => c.verifyCheckpointContents(dir, registration, manifest), /CHECKPOINT_LENGTH_MISMATCH/);
  for (const file of files.slice(1)) fs.rmSync(file);
  assert.throws(() => c.verifyCheckpointContents(dir, registration, manifest), /CHECKPOINT_CONTENTS_MISMATCH/);
});

test("fetch requests only the first cohort's required window and rejects an out-of-window candle", async () => {
  const market = "KRW-TEST";
  const through = c.FIRST_SIGNAL_DAY + D;
  const earliest = c.FIRST_SIGNAL_DAY - 30 * D;
  const data = Array.from({ length: 32 }, (_, i) => ({
    market,
    candle_date_time_utc: new Date(through - i * D).toISOString().slice(0, 19),
    trade_price: 100 + i,
  }));
  const fetcher = async (url) => {
    const params = new URL(url).searchParams;
    assert.equal(params.get("count"), "32");
    assert.equal(params.get("to"), new Date(through + D).toISOString());
    return { ok: true, json: async () => data };
  };
  const candles = await c.fetchCloses([market], through, fetcher);
  assert.equal(candles.get(market).get(earliest), 131);
  data.at(-1).candle_date_time_utc = new Date(earliest - D).toISOString().slice(0, 19);
  await assert.rejects(c.fetchCloses([market], through, fetcher), /UPBIT_CANDLE_RANGE_INVALID/);
});
