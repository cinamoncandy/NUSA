"use strict";
/**
 * OFT (surge pullback buy) discovery screen, registered in docs/RESEARCH_PREREG_2026-12-28_OFT_SURGE_PULLBACK_DISCOVERY.md before any data was read.
 * Public Upbit candles only: no key, no account, no order, no host. Output is research evidence and grants nothing.
 * Usage: node scripts/offline-oft-surge-pullback-screen.js fetch <dir outside the repository>   then   ... evaluate <dir>
 */
const crypto = require("node:crypto"), fs = require("node:fs"), path = require("node:path");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const FROM = Date.parse("2026-08-03T00:00:00Z"), TO = Date.parse("2026-09-28T00:00:00Z"), HALF = FROM + 28 * DAY;
const STABLE = new Set(["USDT", "USDC", "USDS", "USDE", "USD1", "DAI", "TUSD"].map((c) => `KRW-${c}`));
const PRESCREEN = 1.03, RETRACE = Object.freeze([0.2, 0.6]);
const SETTINGS = Object.freeze([["P1", 4, 0.03], ["P2", 4, 0.05], ["P3", 10, 0.03], ["P4", 10, 0.05]].map(([id, surgeBars, minSurge]) => Object.freeze({ id, surgeBars, minSurge })));
const COSTS_BP = Object.freeze({ feesOnly: 10, base: 30, stress: 50 });
const COST_MODEL = Object.freeze({ version: "oft-discovery-base", feeRate: 0.0005, spreadBps: 10, slippageBps: 5, evidenceSha256: "0".repeat(64) });

/** The entry rule at bar i (its close is the second confirmation). bars: [startMs, open, close], ascending. Returns { support } or null. */
function entryAt(bars, i, { surgeBars, minSurge }) {
  for (let pull = 2; pull <= 5; pull += 1) {
    const peak = i - pull - 2, start = peak - surgeBars;
    if (start < 0 || bars[i][0] - bars[start][0] !== (i - start) * MIN) continue;
    let base = Infinity, support = Infinity;
    for (let k = start; k < peak; k += 1) base = Math.min(base, bars[k][2]);
    for (let k = peak + 1; k <= peak + pull; k += 1) support = Math.min(support, bars[k][2]);
    const top = bars[peak][2];
    if (top <= base || top / base - 1 < minSurge) continue;
    const retrace = (top - support) / (top - base);
    if (retrace < RETRACE[0] || retrace > RETRACE[1] || bars[i - 1][2] <= bars[i - 2][2] || bars[i][2] <= bars[i - 1][2]) continue;
    return { support, surge: top / base - 1 };
  }
  return null;
}
/** The first minute that is minSurge above the lowest close of the surgeBars minutes before it: the immediate-chase comparison. */
function chaseAt(bars, i, { surgeBars, minSurge }) {
  const start = i - surgeBars;
  if (start < 0 || bars[i][0] - bars[start][0] !== surgeBars * MIN) return false;
  let base = Infinity;
  for (let k = start; k < i; k += 1) base = Math.min(base, bars[k][2]);
  return bars[i][2] / base - 1 >= minSurge;
}
/** Fill after the decision on bar i: the open of the very next minute, or the decision close when that minute had no trade. */
const fillAfter = (bars, i) => (bars[i + 1]?.[0] === bars[i][0] + MIN ? bars[i + 1][1] : bars[i][2]);
/** Sale after the decision on bar i: the open of the next traded minute in the data, else the last close. */
const saleAfter = (bars, i) => bars[i + 1]?.[1] ?? bars[i][2];

function simulate(bars, setting, targetOf, limits = { from: FROM, to: TO }) {
  const trades = [], chase = []; let unpriced = 0, busyUntil = -1, chaseBusy = -1;
  for (let i = setting.surgeBars; i < bars.length; i += 1) {
    const at = bars[i][0] + MIN;
    if (at < limits.from || at >= limits.to) continue;
    // The fill happens in the minute that starts at `at`; that minute is never counted, as in the canonical exit rule.
    const run = (support, target) => {
      let seen = 0, k = i;
      for (let j = i + 1; j < bars.length; j += 1) {
        if (bars[j][0] < at + MIN) continue;
        k = j; seen += 1;
        if (support != null && bars[j][2] <= support) return { k, why: "STOP" };
        if (target != null && bars[j][2] >= target) return { k, why: "TARGET" };
        if (seen >= 12) return { k, why: "TIME" };
      }
      return { k, why: "DATA_END" };
    };
    if (i > chaseBusy && chaseAt(bars, i, setting)) { const e = fillAfter(bars, i), x = run(null, null); chase.push({ at, gross: saleAfter(bars, x.k) / e - 1 }); chaseBusy = x.k; }
    if (i <= busyUntil) continue;
    const signal = entryAt(bars, i, setting);
    if (signal == null) continue;
    const entry = fillAfter(bars, i), target = targetOf(entry, signal.support);
    if (target == null) { unpriced += 1; continue; }
    const x = run(signal.support, target);
    trades.push({ at, gross: saleAfter(bars, x.k) / entry - 1, why: x.why, minutes: Math.round((bars[x.k][0] + MIN - at) / MIN), riskBp: (1 - signal.support / entry) * 10_000, surge: signal.surge });
    busyUntil = x.k;
  }
  return { trades, chase, unpriced };
}

const mean = (v) => (v.length === 0 ? null : v.reduce((s, x) => s + x, 0) / v.length);
const median = (v) => (v.length === 0 ? null : [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]);
/** One-sided p that the mean per trade is not above zero, resampling whole days (trades of one day move together). */
function dayBootstrapP(trades, costBp, { rounds = 10_000, seed = 20261228 } = {}) {
  const { mulberry32 } = require("./lib/preregisteredStudyStats.js");
  const days = new Map();
  for (const t of trades) { const d = Math.floor(t.at / DAY), s = days.get(d) ?? [0, 0]; s[0] += t.gross - costBp / 10_000; s[1] += 1; days.set(d, s); }
  const list = [...days.values()], rand = mulberry32(seed); let bad = 0;
  if (list.length === 0) return 1;
  for (let r = 0; r < rounds; r += 1) { let sum = 0, n = 0; for (let k = 0; k < list.length; k += 1) { const day = list[Math.floor(rand() * list.length)]; sum += day[0]; n += day[1]; } if (sum / n <= 0) bad += 1; }
  return (1 + bad) / (rounds + 1);
}
/** Mean net per trade without the five best days: does the result rest on a few lucky days? Reported only, never part of the verdict. */
function withoutBestDays(trades, costBp, drop = 5) {
  const days = new Map();
  for (const t of trades) { const d = Math.floor(t.at / DAY); days.set(d, (days.get(d) ?? 0) + t.gross - costBp / 10_000); }
  const best = new Set([...days].sort((a, b) => b[1] - a[1]).slice(0, drop).map(([d]) => d));
  return mean(trades.filter((t) => !best.has(Math.floor(t.at / DAY))).map((t) => t.gross - costBp / 10_000));
}
function summarise(trades, days) {
  const bp = (x) => (x == null ? null : Math.round(x * 1e6) / 100), gross = trades.map((t) => t.gross), part = (f) => bp(mean(trades.filter(f).map((t) => t.gross)));
  const net = (c) => gross.map((g) => g - c / 10_000), why = {};
  for (const t of trades) if (t.why) why[t.why] = (why[t.why] ?? 0) + 1;
  return { trades: trades.length, perWeek: Math.round((trades.length / days) * 70) / 10, tradeDays: new Set(trades.map((t) => Math.floor(t.at / DAY))).size,
    breakEvenRoundTripBp: bp(mean(gross)), medianGrossBp: bp(median(gross)), halfAGrossBp: part((t) => t.at < HALF), halfBGrossBp: part((t) => t.at >= HALF),
    netBp: Object.fromEntries(Object.entries(COSTS_BP).map(([k, c]) => [k, bp(mean(net(c)))])), winShareBase: trades.length === 0 ? null : Math.round((net(COSTS_BP.base).filter((x) => x > 0).length / trades.length) * 1000) / 1000,
    netBaseWithoutBest5DaysBp: bp(withoutBestDays(trades, COSTS_BP.base)), worstBp: gross.length === 0 ? null : bp(gross.reduce((a, b) => Math.min(a, b))), ...(Object.keys(why).length > 0 ? { exits: why, medianRiskBp: Math.round(median(trades.map((t) => t.riskBp)) * 10) / 10 } : {}), pBase: dayBootstrapP(trades, COSTS_BP.base) };
}
function verdictOf(s) {
  if (s.trades < 100) return "INSUFFICIENT";
  return s.halfAGrossBp > COSTS_BP.base && s.halfBGrossBp > COSTS_BP.base && s.pBase < 0.05 / SETTINGS.length ? "CANDIDATE_FOR_FORWARD" : "NO_EDGE_AFTER_COST";
}

/** Hours whose range together with the hour before reaches the prescreen, plus the hour before and after: merged [from, to) spans. hours: [startMs, high, low]. */
function neededSpans(hours) {
  const spans = [];
  hours.forEach(([s, h, l], i) => {
    const p = hours[i - 1]?.[0] === s - HOUR ? hours[i - 1] : [0, h, l];
    if (Math.max(h, p[1]) / Math.min(l, p[2]) < PRESCREEN) return;
    const from = s - HOUR, to = s + 2 * HOUR, last = spans.at(-1);
    if (last && from <= last[1]) last[1] = to; else spans.push([from, to]);
  });
  return spans;
}

/** Refuses a market file that is not what the fetch writes: a wrong shape, a minute outside the registered window, disorder, duplicates or a bad price. */
function checkedFile(market, value) {
  const bad = (code) => { throw new Error(`INPUT_INVALID ${market} ${code}`); };
  if (value == null || !Number.isSafeInteger(value.hours) || value.hours < 0 || value.hours > (TO - FROM) / HOUR + 1 || !Array.isArray(value.spans)) bad("SHAPE");
  if (value.hours === 0 && value.spans.length > 0) bad("SPANS_WITHOUT_HOURS");
  let last = -1;
  for (const span of value.spans) {
    if (!Array.isArray(span) || span.length === 0) bad("EMPTY_SPAN");
    for (const b of span) {
      if (!Array.isArray(b) || b.length !== 3 || !Number.isSafeInteger(b[0]) || b[0] % MIN !== 0) bad("BAR");
      if (b[0] < FROM - 2 * HOUR || b[0] >= TO + HOUR) bad("OUTSIDE_WINDOW");
      if (b[0] <= last) bad("ORDER_OR_DUPLICATE");
      if (!(Number.isFinite(b[1]) && b[1] > 0 && Number.isFinite(b[2]) && b[2] > 0)) bad("PRICE");
      last = b[0];
    }
  }
  return value;
}

async function fetchAll(dir) {
  const { assertOutsideRepository } = require("./fetch-upbit-60m-history.js");
  assertOutsideRepository(dir); fs.mkdirSync(dir, { recursive: true });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let next = 0;
  const get = async (q) => {
    for (let a = 0; a < 7; a += 1) {
      const wait = Math.max(0, next - Date.now()); next = Math.max(next, Date.now()) + 125; await sleep(wait); // at most 8 requests a second
      let r = null; try { r = await fetch(`https://api.upbit.com/v1/${q}`, { signal: AbortSignal.timeout(20_000) }); if (r.ok) return await r.json(); } catch { r = null; }
      if (r != null && r.status !== 429 && r.status < 500) throw new Error(`HTTP_${r.status}`);
      await sleep(800 * 2 ** a);
    }
    throw new Error("HTTP_RETRY_EXHAUSTED");
  };
  const page = async (market, unit, from, to, pick) => {
    const rows = []; let cursor = to;
    while (cursor > from) {
      const d = await get(`candles/minutes/${unit}?market=${market}&to=${new Date(cursor).toISOString().slice(0, 19)}Z&count=${Math.min(200, Math.ceil((cursor - from) / (unit * MIN)))}`);
      if (d.length === 0) break;
      for (const c of d) { const s = Date.parse(`${c.candle_date_time_utc}Z`); if (c.market !== market || !(s < cursor)) throw new Error("CANDLE_INVALID"); cursor = s; if (s >= from) rows.push(pick(s, c)); }
    }
    return rows.reverse();
  };
  const markets = (await get("market/all")).map((m) => m.market).filter((m) => m.startsWith("KRW-") && !STABLE.has(m)).sort();
  fs.writeFileSync(path.join(dir, "markets.json"), JSON.stringify(markets));
  const queue = [...markets];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let m = queue.shift(); m != null; m = queue.shift()) {
      const file = path.join(dir, `${m}.json`); if (fs.existsSync(file)) { checkedFile(m, JSON.parse(fs.readFileSync(file, "utf8"))); continue; } // a resumed run keeps only sound files
      const hours = await page(m, 60, FROM - HOUR, TO, (s, c) => [s, c.high_price, c.low_price]);
      const spans = []; for (const [a, b] of neededSpans(hours)) spans.push(await page(m, 1, a, Math.min(b, TO + HOUR), (s, c) => [s, c.opening_price, c.trade_price]));
      // Written under another name first, so a stopped run never leaves half a file that looks finished.
      fs.writeFileSync(`${file}.part`, JSON.stringify(checkedFile(m, { hours: hours.length, spans }))); fs.renameSync(`${file}.part`, file);
    }
  }));
}

/** The canonical 2R target after costs. */
function targetFor() {
  const { calculateSurgePullbackNetTwoRTarget } = require("../dist/apps/cloud/src/paperSurgePullbackContract.js");
  return (entry, support) => { const r = calculateSurgePullbackNetTwoRTarget({ quantity: 1, grossAverageEntryPrice: entry, entryFees: entry * COST_MODEL.feeRate, support, costModel: COST_MODEL }); return r.status === "READY" ? r.targetPrice : null; };
}

function evaluate(dir) {
  const targetOf = targetFor();
  const markets = JSON.parse(fs.readFileSync(path.join(dir, "markets.json"), "utf8")), hash = crypto.createHash("sha256"), all = SETTINGS.map(() => ({ trades: [], chase: [], unpriced: 0, markets: new Set() }));
  let minuteBars = 0, withHours = 0;
  for (const m of markets) {
    const text = fs.readFileSync(path.join(dir, `${m}.json`), "utf8"), { hours, spans } = checkedFile(m, JSON.parse(text));
    hash.update(`${m}\n${text}\n`); minuteBars += spans.reduce((n, b) => n + b.length, 0); if (hours > 0) withHours += 1;
    // Each fetched span stands alone: a position never runs across minutes that were not fetched.
    for (const bars of spans) SETTINGS.forEach((s, i) => { const r = simulate(bars, s, targetOf); all[i].unpriced += r.unpriced; for (const t of r.trades) { all[i].trades.push(t); all[i].markets.add(m); } for (const t of r.chase) all[i].chase.push(t); });
  }
  const days = (TO - FROM) / DAY;
  return { schemaVersion: 1, id: "OFT_SURGE_PULLBACK_DISCOVERY_20261228", window: [new Date(FROM).toISOString(), new Date(TO).toISOString()], markets: markets.length, marketsWithData: withHours, minuteBars, dataSha256: hash.digest("hex"), costsRoundTripBp: COSTS_BP,
    settings: SETTINGS.map((s, i) => { const oft = summarise(all[i].trades, days); return { ...s, verdict: verdictOf(oft), marketsTraded: all[i].markets.size, unpriced: all[i].unpriced, oft, chase: summarise(all[i].chase, days) }; }) };
}

module.exports = { SETTINGS, RETRACE, FROM, TO, HALF, COSTS_BP, evaluate, targetFor, checkedFile, MIN, entryAt, chaseAt, simulate, neededSpans, summarise, verdictOf, dayBootstrapP, withoutBestDays };
if (require.main === module) {
  const [mode, dir] = process.argv.slice(2);
  if (!dir || !["fetch", "evaluate"].includes(mode)) { console.error("usage: fetch|evaluate <dir>"); process.exit(2); }
  if (mode === "fetch") fetchAll(path.resolve(dir)).then(() => console.log("FETCHED"), (e) => { console.error(e.message); process.exit(1); });
  else console.log(JSON.stringify(evaluate(path.resolve(dir)), null, 1));
}
