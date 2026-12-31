"use strict";
/**
 * Does buying right after a fast rise lose, on days no one looked at for this question? Registered in
 * docs/RESEARCH_PREREG_2026-12-29_SURGE_AVOIDANCE.md before any candle of the window was fetched. Public Upbit candles only: no key, no account,
 * no order, no host. The output is research evidence for a rule of when NOT to buy; it grants nothing.
 * Usage: node scripts/offline-surge-avoidance-test.js fetch <dir outside the repository>   then   ... evaluate <dir>
 */
const crypto = require("node:crypto"), fs = require("node:fs"), path = require("node:path");
const { mulberry32 } = require("./lib/preregisteredStudyStats.js");
const { assertOutsideRepository } = require("./fetch-upbit-60m-history.js");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const FROM = Date.parse("2026-05-25T00:00:00Z"), TO = FROM + 56 * DAY, HALF = FROM + 28 * DAY;
const STABLE = new Set(["USDT", "USDC", "USDS", "USDE", "USD1", "DAI", "TUSD"].map((c) => `KRW-${c}`));
const SURGE_BARS = 10, SURGE = 0.03, HOLD_BARS = 12, MIN_EVENTS = 1_000, ALPHA = 0.05, ROUNDS = 10_000, SEED = 20261230;

/** True when the close of bar i is SURGE above the lowest close of the SURGE_BARS minutes before it, all without a gap. bars: [startMs, open, close]. */
function surged(bars, i) {
  const start = i - SURGE_BARS;
  if (start < 0 || bars[i][0] - bars[start][0] !== SURGE_BARS * MIN) return false;
  let least = Infinity;
  for (let k = start; k < i; k += 1) least = Math.min(least, bars[k][2]);
  return bars[i][2] / least - 1 >= SURGE;
}
/**
 * One event per surge; the next one of the market may start once the 12 minutes are over. `now`: bought at the open of the next minute (or at the
 * surge close when that minute had no trade). `later`: bought at the open of the first traded minute after that one. Both are sold at the open of
 * the minute after the twelfth completed one, else at the last close.
 */
function events(bars, limits = { from: FROM, to: TO }) {
  const out = []; let busy = -1;
  for (let i = SURGE_BARS; i < bars.length; i += 1) {
    const at = bars[i][0] + MIN;
    if (at < limits.from || at >= limits.to || i <= busy || !surged(bars, i)) continue;
    let k = i, seen = 0, first = null;
    for (let j = i + 1; j < bars.length && seen < HOLD_BARS; j += 1) { if (bars[j][0] < at + MIN) continue; first ??= j; k = j; seen += 1; }
    busy = k;
    const sale = bars[k + 1]?.[1] ?? bars[k][2], fill = bars[i + 1]?.[0] === at ? bars[i + 1][1] : bars[i][2];
    out.push({ at, now: sale / fill - 1, later: first == null ? null : sale / bars[first][1] - 1, complete: seen === HOLD_BARS });
  }
  return out;
}
/** Mean in bp, its 95% interval and the one-sided p that it is not below zero, resampling whole days. */
function summary(rows) {
  if (rows.length === 0) return { events: 0 };
  const days = new Map();
  for (const r of rows) { const d = Math.floor(r.at / DAY), s = days.get(d) ?? [0, 0]; s[0] += r.value; s[1] += 1; days.set(d, s); }
  const list = [...days.values()], rand = mulberry32(SEED), means = []; let notBelow = 0;
  for (let r = 0; r < ROUNDS; r += 1) { let sum = 0, n = 0; for (let k = 0; k < list.length; k += 1) { const d = list[Math.floor(rand() * list.length)]; sum += d[0]; n += d[1]; } means.push(sum / n); if (sum / n >= 0) notBelow += 1; }
  means.sort((a, b) => a - b);
  const bp = (x) => Math.round(x * 1e5) / 10;
  return { events: rows.length, days: days.size, meanBp: bp(rows.reduce((s, r) => s + r.value, 0) / rows.length), low95Bp: bp(means[Math.floor(ROUNDS * 0.025)]), high95Bp: bp(means[Math.ceil(ROUNDS * 0.975) - 1]), p: (1 + notBelow) / (ROUNDS + 1) };
}
function judge(list) {
  const pick = (key, keep = () => true) => list.filter((e) => e[key] != null && keep(e)).map((e) => ({ at: e.at, value: e[key] }));
  const now = summary(pick("now")), later = summary(pick("later")), halfA = summary(pick("now", (e) => e.at < HALF)), halfB = summary(pick("now", (e) => e.at >= HALF));
  const supported = now.meanBp < 0 && now.p < ALPHA && later.meanBp < 0 && later.p < ALPHA && halfA.meanBp < 0 && halfB.meanBp < 0;
  return { verdict: now.events < MIN_EVENTS ? "INSUFFICIENT" : supported ? "AVOIDANCE_SUPPORTED" : "NOT_SUPPORTED", now, later, halfA, halfB, incomplete: list.filter((e) => !e.complete).length };
}

/** Hours whose range together with the hour before reaches the surge size, with the hour before and after: merged [from, to) spans. hours: [startMs, high, low]. */
function neededSpans(hours) {
  const spans = [];
  hours.forEach(([s, h, l], i) => {
    const p = hours[i - 1]?.[0] === s - HOUR ? hours[i - 1] : [0, h, l];
    if (Math.max(h, p[1]) / Math.min(l, p[2]) < 1 + SURGE) return;
    const last = spans.at(-1);
    if (last && s - HOUR <= last[1]) last[1] = s + 2 * HOUR; else spans.push([s - HOUR, s + 2 * HOUR]);
  });
  return spans;
}
/** Refuses a market file that the fetch would not write. */
function checked(market, value, window = { from: FROM, to: TO }) {
  const bad = (code) => { throw new Error(`INPUT_INVALID ${market} ${code}`); };
  if (value == null || !Number.isSafeInteger(value.hours) || value.hours < 0 || !Array.isArray(value.spans) || (value.hours === 0 && value.spans.length > 0)) bad("SHAPE");
  let last = -1;
  for (const span of value.spans) {
    if (!Array.isArray(span) || span.length === 0) bad("EMPTY_SPAN");
    for (const b of span) {
      if (!Array.isArray(b) || b.length !== 3 || !Number.isSafeInteger(b[0]) || b[0] % MIN !== 0) bad("BAR");
      if (b[0] < window.from - 2 * HOUR || b[0] >= window.to + HOUR) bad("OUTSIDE_WINDOW");
      if (b[0] <= last) bad("ORDER_OR_DUPLICATE");
      if (!(Number.isFinite(b[1]) && b[1] > 0 && Number.isFinite(b[2]) && b[2] > 0)) bad("PRICE");
      last = b[0];
    }
  }
  return value;
}

async function fetchAll(dir) {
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
  const list = path.join(dir, "markets.json");
  if (!fs.existsSync(list)) fs.writeFileSync(list, JSON.stringify((await get("market/all")).map((m) => m.market).filter((m) => m.startsWith("KRW-") && !STABLE.has(m)).sort()));
  const queue = JSON.parse(fs.readFileSync(list, "utf8"));
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let m = queue.shift(); m != null; m = queue.shift()) {
      const file = path.join(dir, `${m}.json`); if (fs.existsSync(file)) { checked(m, JSON.parse(fs.readFileSync(file, "utf8"))); continue; }
      const hours = await page(m, 60, FROM - HOUR, TO, (s, c) => [s, c.high_price, c.low_price]);
      const spans = []; for (const [a, b] of neededSpans(hours)) { const bars = await page(m, 1, a, Math.min(b, TO + HOUR), (s, c) => [s, c.opening_price, c.trade_price]); if (bars.length > 0) spans.push(bars); }
      fs.writeFileSync(`${file}.part`, JSON.stringify(checked(m, { hours: hours.length, spans }))); fs.renameSync(`${file}.part`, file);
    }
  }));
}

function evaluate(dir, window = { from: FROM, to: TO }) {
  const markets = JSON.parse(fs.readFileSync(path.join(dir, "markets.json"), "utf8")), hash = crypto.createHash("sha256"), all = []; let minuteBars = 0, withHours = 0, withEvents = 0;
  for (const m of markets) {
    const text = fs.readFileSync(path.join(dir, `${m}.json`), "utf8"), { hours, spans } = checked(m, JSON.parse(text), window);
    hash.update(`${m}\n${text}\n`); if (hours > 0) withHours += 1;
    const before = all.length;
    for (const bars of spans) { minuteBars += bars.length; for (const e of events(bars, window)) all.push(e); }
    if (all.length > before) withEvents += 1;
  }
  return { schemaVersion: 1, id: "SURGE_AVOIDANCE_20261229", window: [new Date(window.from).toISOString(), new Date(window.to).toISOString()], markets: markets.length, marketsWithData: withHours, marketsWithEvents: withEvents, minuteBars, dataSha256: hash.digest("hex"), rule: { surgeBars: SURGE_BARS, surge: SURGE, holdBars: HOLD_BARS }, ...judge(all) };
}

module.exports = { FROM, TO, HALF, MIN, surged, events, summary, judge, neededSpans, checked, evaluate };
if (require.main === module) {
  const [mode, dir] = process.argv.slice(2);
  if (!dir || !["fetch", "evaluate"].includes(mode)) { console.error("usage: fetch|evaluate <dir>"); process.exit(2); }
  if (mode === "fetch") fetchAll(path.resolve(dir)).then(() => console.log("FETCHED"), (e) => { console.error(e.message); process.exit(1); });
  else console.log(JSON.stringify(evaluate(path.resolve(dir)), null, 1));
}
