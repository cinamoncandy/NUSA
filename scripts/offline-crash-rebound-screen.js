"use strict";
/**
 * Crash rebound discovery screen, registered in docs/RESEARCH_PREREG_2026-12-28_CRASH_REBOUND_DISCOVERY.md before any result was computed.
 * Reads only the files the OFT screen fetched (public candles) and refuses any other data set. No key, account, order or host; the output grants nothing.
 * Usage: node scripts/offline-crash-rebound-screen.js <dir>
 */
const crypto = require("node:crypto"), fs = require("node:fs"), path = require("node:path");
const { MIN, checkedFile, summarise } = require("./offline-oft-surge-pullback-screen.js");
const FROM = Date.parse("2026-08-03T00:00:00Z"), TO = Date.parse("2026-09-28T00:00:00Z"), DAYS = (TO - FROM) / 864e5;
const DATA_SHA256 = "60f61fe52ff90363136e7fe1346af4166cd053f9d032b150cdfb60273e6725ad";
const SETTINGS = Object.freeze([["R1", 4, 0.03], ["R2", 4, 0.05], ["R3", 10, 0.03], ["R4", 10, 0.05]].map(([id, bars, drop]) => Object.freeze({ id, bars, drop })));
const HOLD_MS = 30 * MIN, CONFIRM_BARS = 5, ALPHA = 0.05 / 8, BASE_BP = 30, STRESS_BP = 50;

/** True when the close of bar i is at least `drop` below the highest close of the unbroken `bars` minutes before it. bars: [startMs, open, close]. */
function crashedAt(rows, i, { bars, drop }) {
  const start = i - bars;
  if (start < 0 || rows[i][0] - rows[start][0] !== bars * MIN) return false;
  let top = 0;
  for (let k = start; k < i; k += 1) top = Math.max(top, rows[k][2]);
  return 1 - rows[i][2] / top >= drop;
}
/** The first bar within five unbroken minutes after bar i whose close is above the close of the minute before it, or -1. */
function confirmAfter(rows, i) {
  for (let k = i + 1; k <= i + CONFIRM_BARS && k < rows.length; k += 1) {
    if (rows[k][0] !== rows[k - 1][0] + MIN) return -1;
    if (rows[k][2] > rows[k - 1][2]) return k;
  }
  return -1;
}
function simulate(rows, setting, limits = { from: FROM, to: TO }) {
  const trades = []; let i = setting.bars;
  while (i < rows.length) {
    const c = crashedAt(rows, i, setting) ? confirmAfter(rows, i) : -1;
    if (c < 0) { i += 1; continue; }
    const at = rows[c][0] + MIN;
    if (at < limits.from || at >= limits.to) { i += 1; continue; }
    const entry = rows[c + 1]?.[0] === at ? rows[c + 1][1] : rows[c][2];
    let x = c + 1; while (x < rows.length && rows[x][0] < at + HOLD_MS) x += 1;
    const ended = x >= rows.length, exit = ended ? rows.at(-1)[2] : rows[x][1];
    trades.push({ at, gross: exit / entry - 1, why: ended ? "DATA_END" : "TIME", riskBp: 0 });
    i = Math.max(i + 1, x); // one position at a time: the next crash is looked for from the minute of the sale
  }
  return trades;
}
function verdictOf(s) {
  if (s.trades < 100) return "INSUFFICIENT";
  return s.halfAGrossBp > BASE_BP && s.halfBGrossBp > BASE_BP && s.breakEvenRoundTripBp > STRESS_BP && s.pBase < ALPHA ? "CANDIDATE_FOR_FORWARD" : "NO_EDGE_AFTER_COST";
}
function evaluate(dir) {
  const markets = JSON.parse(fs.readFileSync(path.join(dir, "markets.json"), "utf8")), hash = crypto.createHash("sha256"), files = [];
  for (const m of markets) { const text = fs.readFileSync(path.join(dir, `${m}.json`), "utf8"); hash.update(`${m}\n${text}\n`); files.push([m, checkedFile(m, JSON.parse(text)).spans]); }
  const sha = hash.digest("hex");
  if (sha !== DATA_SHA256) throw new Error(`DATA_NOT_REGISTERED ${sha}`);
  return { schemaVersion: 1, id: "CRASH_REBOUND_DISCOVERY_20261228", window: [new Date(FROM).toISOString(), new Date(TO).toISOString()], dataSha256: sha, holdMinutes: HOLD_MS / MIN, alpha: ALPHA,
    settings: SETTINGS.map((s) => {
      const traded = new Set(), trades = files.flatMap(([m, spans]) => { const t = spans.flatMap((rows) => simulate(rows, s)); if (t.length > 0) traded.add(m); return t; });
      const { medianRiskBp, ...sum } = summarise(trades, DAYS); void medianRiskBp;
      return { ...s, verdict: verdictOf(sum), marketsTraded: traded.size, ...sum };
    }) };
}
module.exports = { SETTINGS, crashedAt, confirmAfter, simulate, verdictOf, evaluate };
if (require.main === module) {
  if (!process.argv[2]) { console.error("usage: <dir>"); process.exit(2); }
  console.log(JSON.stringify(evaluate(path.resolve(process.argv[2])), null, 1));
}
