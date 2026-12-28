"use strict";
/**
 * RET48 forward confirmation on Upbit's public one-minute candles (docs/RESEARCH_PREREG_AMENDMENT_2026-12-28_RET48_PUBLIC_CANDLES.md).
 * The host store keeps about 69 days of one-minute candles, the study needs 15.7 months. This file only changes where the candles come from:
 * it fills an in-memory table with the top-of-hour candles and calls the pinned scripts/run-history-mining-forward.js unchanged.
 * PAPER research only: public data, no credential, no order path, no host access. A price is never printed.
 *
 *   node scripts/run-forward-ret48-public.js quarter <2027-03-31|2027-06-30|2027-09-30|2027-12-31> <record.json>
 *   node scripts/run-forward-ret48-public.js decide <result.json>
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const forward = require("./run-history-mining-forward.js");
const { wellFormedRecord, QUARTER_ENDS } = require("./run-forward-ret48-phase.js");

const ROOT = path.join(__dirname, "..");
const PINS_FILE = path.join(ROOT, "docs", "research-data", "forward-ret48-script-hashes-2026-11-24.json");
const FREEZE_FILE = path.join(ROOT, "docs", "research-data", "history-mining-h2-freeze-record-2026-11-23.json");
const COMMITTED_FILE = path.join(ROOT, "docs", "research-data", "forward-ret48-committed.json");
const SOURCE = "https://api.upbit.com/v1/candles/minutes/1";
const M = 60_000;
const H = 60 * M;
const PAGE = 200;
const PAUSE_MS = 120;
const ATTEMPTS = 5;
const SPAN_START = forward.SPAN_EARLIEST; // the registration was merged on 2026-11-24, so section 2 gives 2026-12-11T00:00Z
const DATA_FROM = SPAN_START - 73 * H; // lookback read by loadHourly
const SETTLING_MS = 7 * 24 * H;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The decision uses exactly the files whose hashes were committed before the span started. */
function verifyPins(root = ROOT, pinsFile = PINS_FILE) {
  for (const [file, expected] of Object.entries(JSON.parse(fs.readFileSync(pinsFile, "utf8")).files)) {
    // The committed bytes have LF line ends; a Windows checkout may write CRLF, which changes no code.
    const bytes = fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error(`PINNED_FILE_CHANGED ${file}`);
  }
}

async function requestPage(market, toMs, fetchImpl, wait) {
  const url = new URL(SOURCE);
  url.searchParams.set("market", market);
  url.searchParams.set("to", new Date(toMs).toISOString());
  url.searchParams.set("count", String(PAGE));
  for (let attempt = 1; ; attempt += 1) {
    let status = 0;
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
      status = response.status;
      if (response.ok) { const body = await response.json(); if (!Array.isArray(body)) throw new Error("UPBIT_RESPONSE_INVALID"); return body; }
    } catch (error) { if (error.message === "UPBIT_RESPONSE_INVALID") throw error; }
    // Only a missing answer, a rate limit or a server fault is worth another try; a 404 (delisted) and every other refusal stop the run.
    if (status !== 0 && status !== 429 && status < 500) throw new Error(`UPBIT_HTTP_${status} ${market}`);
    if (attempt === ATTEMPTS) throw new Error(`UPBIT_UNAVAILABLE ${market}`);
    await wait(1_000 * attempt);
  }
}

/** Top-of-hour closes with fromMs <= close time <= toMs, read from every one-minute candle. An hour whose last minute had no trade stays absent, as in the host store. */
async function fetchHourly(market, fromMs, toMs, { fetchImpl = globalThis.fetch, wait = pause } = {}) {
  const closes = new Map();
  let cursor = toMs; // `to` is exclusive on the candle start, and the candle that starts at toMs - 1 min closes at toMs
  while (cursor >= fromMs) {
    await wait(PAUSE_MS);
    const rows = await requestPage(market, cursor, fetchImpl, wait);
    if (rows.length === 0) break;
    let oldest = cursor;
    for (const row of rows) {
      const start = typeof row?.candle_date_time_utc === "string" ? Date.parse(`${row.candle_date_time_utc}Z`) : NaN;
      if (row?.market !== market || !Number.isSafeInteger(start) || start % M !== 0 || typeof row.trade_price !== "number" || !Number.isFinite(row.trade_price) || row.trade_price <= 0) throw new Error(`UPBIT_CANDLE_INVALID ${market}`);
      // `oldest` starts at the cursor, so this one check bounds the page (no candle closes after the cursor, hence none after toMs) and the order,
      // and it makes every page move the cursor back: the loop ends. Closes before fromMs are not kept.
      if (start >= oldest) throw new Error(`UPBIT_CANDLE_ORDER ${market}`);
      oldest = start;
      const close = start + M;
      if (close % H === 0 && close >= fromMs) closes.set(close, row.trade_price);
    }
    cursor = oldest;
  }
  return closes;
}

/** The table the pinned script reads, holding only what it uses. */
async function buildStore(fromMs, toMs, options) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE research_closed_candles (market TEXT NOT NULL, interval_ms INTEGER NOT NULL, close_time_ms INTEGER NOT NULL, close REAL NOT NULL, PRIMARY KEY (market, interval_ms, close_time_ms))");
  const insert = db.prepare("INSERT INTO research_closed_candles (market, interval_ms, close_time_ms, close) VALUES (?, ?, ?, ?)");
  for (const market of forward.MARKETS) {
    const closes = await fetchHourly(market, fromMs, toMs, options);
    // An empty market would commit an empty record or read as a failed span; neither may follow from a fetch problem.
    if (closes.size === 0) throw new Error(`UPBIT_NO_CANDLES ${market}`);
    db.exec("BEGIN");
    for (const [t, close] of closes) insert.run(market, M, t, close);
    db.exec("COMMIT");
  }
  return db;
}

/** The quarterly record of section 6a: hashes and counts of the hourly rows up to seven days before the quarter end. */
async function quarter(day, { now = Date.now(), ...options } = {}) {
  verifyPins();
  const at = Date.parse(`${day}T00:00:00Z`);
  const index = QUARTER_ENDS.indexOf(at);
  if (index < 0) throw new Error("NOT_A_REGISTERED_QUARTER");
  if (now < at) throw new Error("QUARTER_NOT_YET_OPEN");
  const previous = index === 0 ? null : QUARTER_ENDS[index - 1];
  const db = await buildStore(previous === null ? DATA_FROM : previous - SETTLING_MS, at - SETTLING_MS, options);
  try {
    const record = forward.quarterRecord(db, at, previous);
    if (!wellFormedRecord(record)) throw new Error("QUARTER_RECORD_INVALID");
    return record;
  } finally { db.close(); }
}

/** All four records, in order and well formed: a file defect must never read as a changed row and spend the one decision. */
function readCommitted(file = COMMITTED_FILE) {
  if (!fs.existsSync(file)) throw new Error("COMMITTED_RECORDS_ABSENT");
  const committed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(committed) || committed.length !== QUARTER_ENDS.length || !committed.every((record, i) => wellFormedRecord(record) && Date.parse(record.at) === QUARTER_ENDS[i])) throw new Error("COMMITTED_RECORDS_INVALID");
  return committed;
}

/**
 * Owner decision of 2026-12-28, before any span value was read: a market that misses more than 10 percent of its hours is left out and the others are
 * judged, instead of voiding the study. The share is the registered one (missingShares over the span) and depends on counts only, never on a price.
 */
const MAX_MISSING_SHARE = 0.10;
function splitByCoverage(perMarket) {
  const over = new Set(forward.missingShares(perMarket, SPAN_START, forward.DECISION).filter((m) => m.missingShare > MAX_MISSING_SHARE).map((m) => m.market));
  return { kept: perMarket.filter((m) => !over.has(m.market)), left: [...over] };
}

/** The one decision, by the pinned checks and the pinned decide. */
async function decide({ now = Date.now(), committedFile = COMMITTED_FILE, ...options } = {}) {
  verifyPins();
  if (now < forward.DECISION) throw new Error("DECISION_NOT_YET_OPEN");
  const committed = readCommitted(committedFile);
  const freezeJson = JSON.parse(fs.readFileSync(FREEZE_FILE, "utf8"));
  const badFreeze = forward.verifyFreeze(freezeJson.freeze || freezeJson);
  if (badFreeze) throw new Error(`DECISION_NOT_EVALUABLE ${badFreeze}`);
  const db = await buildStore(DATA_FROM, forward.DECISION, options);
  try {
    // The steps of the pinned evaluate, with the markets split by coverage before the pinned decide. The committed rows of every market are still checked.
    const current = forward.currentCloses(db);
    for (const record of committed) { const check = forward.checkCommitted(record, current); if (!check.ok) return { status: "DATA_INTEGRITY_FAIL", reason: check.reason }; }
    const { kept, left } = splitByCoverage(forward.MARKETS.map((market) => ({ market, closes: forward.loadHourly(db, market, SPAN_START, forward.DECISION) })));
    const out = { ...forward.decide({ perMarket: kept, spanStart: SPAN_START }), leftOutForMissingHours: left, committedChecked: committed.length };
    if (!["PASS", "FAIL", "INCONCLUSIVE", "DATA_INTEGRITY_FAIL"].includes(out.status)) throw new Error(`DECISION_NOT_EVALUABLE ${out.status}`);
    return out;
  } finally { db.close(); }
}

async function main(argv) {
  if (argv[0] === "quarter" && argv.length === 3) {
    const record = await quarter(argv[1]);
    fs.writeFileSync(argv[2], `${JSON.stringify(record)}\n`, { flag: "wx" });
    console.log(`FORWARD_RET48_QUARTER ${JSON.stringify({ at: record.at, cutoff: record.cutoff, rows: record.rows, hashA: record.hashA, hashB: record.hashB })}`);
    return;
  }
  if (argv[0] === "decide" && argv.length === 2) {
    const out = await decide();
    fs.writeFileSync(argv[1], `${JSON.stringify(out)}\n`, { flag: "wx" });
    console.log(`FORWARD_DECISION ${JSON.stringify(out)}`);
    return;
  }
  throw new Error("USAGE quarter <day> <record.json> | decide <result.json>");
}

if (require.main === module) main(process.argv.slice(2)).catch((error) => { console.error(`FORWARD_RET48_FAILED_CLOSED ${String(error && error.message).slice(0, 160)}`); process.exitCode = 1; });

module.exports = { verifyPins, splitByCoverage, fetchHourly, quarter, readCommitted, decide, DATA_FROM, SPAN_START, SOURCE };
