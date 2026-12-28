"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const yaml = require("js-yaml");
const forward = require("../scripts/run-history-mining-forward.js");
const publicRun = require("../scripts/run-forward-ret48-public.js");

const M = 60_000;
const H = 60 * M;
const DAYS = ["2027-03-31", "2027-06-30", "2027-09-30", "2027-12-31"];
const freeze = (() => { const json = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs/research-data/history-mining-h2-freeze-record-2026-11-23.json"), "utf8")); return json.freeze || json; })();
const wait = async () => {};

/** A deterministic price per market and close time, with enough movement for the rule to trade. */
const priceAt = (market, t) => { const h = t / H; const k = forward.MARKETS.indexOf(market) + 1; return Math.round(1e6 * k * Math.exp(0.09 * Math.sin(h / (31 + k)) + 0.03 * Math.sin(h / 7 + k))) / 100; };
const traded = (market, t) => !(market === "KRW-NEAR" && (t / H) % 37 === 0);

/** Upbit's answer: newest first, `to` exclusive on the candle start, at most 200, no candle for a minute without a trade. `step` spaces the candles to keep a long span small. */
function upbit({ step = H, price = priceAt } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    const query = new URL(url).searchParams; const market = query.get("market"); const to = Date.parse(query.get("to")); calls.push(market);
    const rows = [];
    for (let close = Math.floor((to - M + M) / step) * step; rows.length < 200; close -= step) {
      if (close - M >= to || (close % H === 0 && !traded(market, close))) continue;
      rows.push({ market, candle_date_time_utc: new Date(close - M).toISOString().slice(0, 19), trade_price: price(market, close) });
    }
    return { ok: true, status: 200, json: async () => rows };
  };
  return { fetchImpl, calls };
}
/** The host store with the same candles, as the pinned script would read it. */
function hostStore(from, to) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE research_closed_candles (market TEXT, interval_ms INTEGER, close_time_ms INTEGER, close REAL)");
  const insert = db.prepare("INSERT INTO research_closed_candles VALUES (?, ?, ?, ?)");
  db.exec("BEGIN");
  for (const market of forward.MARKETS) for (let t = from; t <= to; t += H) if (traded(market, t)) insert.run(market, M, t, priceAt(market, t));
  db.exec("COMMIT");
  return db;
}
const at = (day) => Date.parse(`${day}T00:00:00Z`);

test("the four records and the decision equal those of a host store that kept every candle", async () => {
  const records = [];
  for (const [i, day] of DAYS.entries()) {
    const record = await publicRun.quarter(day, { now: at(day) + H, fetchImpl: upbit().fetchImpl, wait });
    assert.deepEqual(record, forward.quarterRecord(hostStore(publicRun.DATA_FROM, at(day)), at(day), i === 0 ? null : at(DAYS[i - 1])), day);
    records.push(record);
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ret48-"));
  try {
    const committedFile = path.join(directory, "committed.json");
    fs.writeFileSync(committedFile, JSON.stringify(records));
    const now = forward.DECISION + H;
    const result = await publicRun.decide({ now, committedFile, fetchImpl: upbit().fetchImpl, wait });
    assert.ok(["PASS", "FAIL"].includes(result.status), result.status);
    assert.ok(result.primary.n >= 200, "the rule traded on the synthetic span");
    const { pairingFreeze, ...pinned } = forward.evaluate({ db: hostStore(publicRun.DATA_FROM, forward.DECISION), freeze, spanStart: publicRun.SPAN_START, committed: records, now });
    assert.equal(pairingFreeze, freeze.fingerprint);
    assert.deepEqual(result, { ...pinned, leftOutForMissingHours: [] }, "with every market inside the bar the result is the pinned one");

    const changed = (market, t) => (market === "KRW-SOL" && t === at("2027-02-01") ? 1 : priceAt(market, t));
    const refused = await publicRun.decide({ now, committedFile, fetchImpl: upbit({ price: changed }).fetchImpl, wait });
    assert.deepEqual([refused.status, refused.reason], ["DATA_INTEGRITY_FAIL", `ROW_CHANGED KRW-SOL|${at("2027-02-01")}`]);

    for (const bad of [records.slice(0, 3), [records[1], records[0], records[2], records[3]], [{ ...records[0], rows: 1 }, ...records.slice(1)]]) {
      fs.writeFileSync(committedFile, JSON.stringify(bad));
      await assert.rejects(() => publicRun.decide({ now, committedFile, fetchImpl: upbit().fetchImpl, wait }), /COMMITTED_RECORDS_INVALID/);
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("a market over the 10 percent bar is left out by its count of hours; the bar itself and the other markets are untouched", () => {
  const hours = (forward.DECISION - publicRun.SPAN_START) / H;
  const market = (name, missing, price = () => 100) => { const closes = new Map(); for (let i = 0; i < hours; i += 1) if (i >= missing) closes.set(publicRun.SPAN_START + i * H, price(i)); return { market: name, closes }; };
  const bar = Math.floor(hours * 0.1);
  const at10 = publicRun.splitByCoverage([market("KRW-BTC", 0), market("KRW-NEAR", bar)]);
  assert.deepEqual([at10.kept.map((m) => m.market), at10.left], [["KRW-BTC", "KRW-NEAR"], []], "at the bar it stays");
  const over = publicRun.splitByCoverage([market("KRW-BTC", 0), market("KRW-NEAR", bar + 1), market("KRW-SOL", 5)]);
  assert.deepEqual([over.kept.map((m) => m.market), over.left], [["KRW-BTC", "KRW-SOL"], ["KRW-NEAR"]]);
  assert.deepEqual(publicRun.splitByCoverage([market("KRW-NEAR", bar + 1, (i) => 1 + i)]).left, ["KRW-NEAR"], "prices play no part");
  assert.equal(forward.decide({ perMarket: [], spanStart: publicRun.SPAN_START }).reason, "NO_MARKET_LEFT", "with no market left there is no verdict");
});

test("from one-minute candles only the full-hour closes are kept; an hour whose last minute had no trade stays absent", async () => {
  const from = at("2027-01-01"); const { fetchImpl, calls } = upbit({ step: M });
  const closes = await publicRun.fetchHourly("KRW-NEAR", from, from + 48 * H, { fetchImpl, wait });
  const expected = []; for (let t = from; t <= from + 48 * H; t += H) if (traded("KRW-NEAR", t)) expected.push([t, priceAt("KRW-NEAR", t)]);
  assert.ok(expected.length < 49, "the span holds an hour without a last trade");
  assert.deepEqual([...closes].sort((a, b) => a[0] - b[0]), expected);
  assert.ok(calls.length >= 15, "the pages were followed");
});

test("nothing is requested before a step is open", async () => {
  const fetchImpl = async () => assert.fail("no request may be sent");
  await assert.rejects(() => publicRun.quarter("2027-03-31", { now: at("2027-03-31") - 1, fetchImpl, wait }), /QUARTER_NOT_YET_OPEN/);
  await assert.rejects(() => publicRun.quarter("2027-04-01", { now: at("2028-01-01"), fetchImpl, wait }), /NOT_A_REGISTERED_QUARTER/);
  await assert.rejects(() => publicRun.decide({ now: forward.DECISION - 1, fetchImpl, wait }), /DECISION_NOT_YET_OPEN/);
  await assert.rejects(() => publicRun.decide({ now: forward.DECISION, committedFile: "/nonexistent", fetchImpl, wait }), /COMMITTED_RECORDS_ABSENT/);
});

test("a fetch problem stops the run and never becomes a record", async () => {
  const now = at("2027-04-01"); const run = (fetchImpl) => publicRun.quarter("2027-03-31", { now, fetchImpl, wait });
  let tries = 0;
  await assert.rejects(() => run(async () => { tries += 1; return { ok: false, status: 503 }; }), /UPBIT_UNAVAILABLE KRW-BTC/);
  assert.equal(tries, 5);
  tries = 0;
  await assert.rejects(() => run(async () => { tries += 1; return { ok: false, status: 404 }; }), /UPBIT_HTTP_404 KRW-BTC/);
  assert.equal(tries, 1, "a delisted market is not retried or left out");
  await assert.rejects(() => run(async () => ({ ok: true, status: 200, json: async () => [] })), /UPBIT_NO_CANDLES KRW-BTC/);
  await assert.rejects(() => run(async () => ({ ok: true, status: 200, json: async () => ({ error: "x" }) })), /UPBIT_RESPONSE_INVALID/);
  const row = { market: "KRW-BTC", candle_date_time_utc: "2027-03-23T23:59:00", trade_price: 1 };
  for (const bad of [{ ...row, market: "KRW-ETH" }, { ...row, trade_price: 0 }, { ...row, trade_price: "1" }, { ...row, candle_date_time_utc: "x" }]) await assert.rejects(() => run(async () => ({ ok: true, status: 200, json: async () => [bad] })), /UPBIT_CANDLE_INVALID/);
  await assert.rejects(() => run(async () => ({ ok: true, status: 200, json: async () => [row, row] })), /UPBIT_CANDLE_ORDER/);
  await assert.rejects(() => run(async () => ({ ok: true, status: 200, json: async () => [{ ...row, candle_date_time_utc: "2027-03-24T00:00:00" }] })), /UPBIT_CANDLE_ORDER/, "a candle after the cutoff");
  let page = 0;
  await assert.rejects(() => run(async () => { page += 1; return { ok: true, status: 200, json: async () => [page === 1 ? row : { ...row }] }; }), /UPBIT_CANDLE_ORDER/, "a page that does not move back");
  assert.equal(page, 2);
});

test("the pinned files are the registered ones, and a changed one stops the run", () => {
  publicRun.verifyPins();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ret48-pin-"));
  try {
    fs.writeFileSync(path.join(directory, "a.js"), "changed"); fs.writeFileSync(path.join(directory, "pins.json"), JSON.stringify({ files: { "a.js": "0".repeat(64) } }));
    assert.throws(() => publicRun.verifyPins(directory, path.join(directory, "pins.json")), /PINNED_FILE_CHANGED a\.js/);
    const pinned = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs/research-data/forward-ret48-script-hashes-2026-11-24.json"), "utf8")).files;
    for (const [end, name] of [["\n", "lf"], ["\r\n", "crlf"]]) {
      const copy = path.join(directory, name);
      for (const file of Object.keys(pinned)) { fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true }); fs.writeFileSync(path.join(copy, file), fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\r?\n/g, end)); }
      publicRun.verifyPins(copy);
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("the workflow starts by hand only, reads only, and offers exactly the registered steps", () => {
  const workflow = yaml.load(fs.readFileSync(path.join(__dirname, "..", ".github/workflows/research-ret48-forward.yml"), "utf8"));
  const triggers = workflow.on ?? workflow[true];
  assert.deepEqual(Object.keys(triggers), ["workflow_dispatch"]);
  assert.deepEqual(triggers.workflow_dispatch.inputs.step.options, [...DAYS, "DECISION"]);
  assert.deepEqual(workflow.permissions, { contents: "read", actions: "read" });
  assert.equal(Object.keys(workflow.jobs).length, 1);
  assert.deepEqual(workflow.concurrency, { group: "research-ret48-forward", "cancel-in-progress": false }, "the group covers the run, so the success check of a second run starts after the first ended");
});
