"use strict";
/**
 * Where the four settings of the OFT discovery screen lost, and what the test could not see. Made AFTER the result was known, so it describes and
 * never judges: it cannot change the verdict, names no new setting, and no slice of it is evidence for trading. The cuts below were written down and
 * committed before this file was run on the data. Same files and same trades as offline-oft-surge-pullback-screen.js; only KRW-BTC hours are added.
 * Usage: node scripts/offline-oft-failure-breakdown.js fetch-btc <dir>   then   ... run <dir>
 */
const fs = require("node:fs"), path = require("node:path");
const screen = require("./offline-oft-surge-pullback-screen.js");
const { mulberry32 } = require("./lib/preregisteredStudyStats.js");
const { SETTINGS, FROM, TO, COSTS_BP, MIN, checkedFile, simulate, targetFor } = screen;
const HOUR = 60 * MIN, DAY = 24 * HOUR;

const band = (edges, names) => (v) => (v == null ? "unknown" : names[edges.filter((e) => v >= e).length]);
/** The cuts: name of the slice for one trade. */
const CUTS = Object.freeze({
  week: (t) => `week ${Math.floor((t.at - FROM) / (7 * DAY)) + 1}`,
  btc24h: (t) => band([-0.01, 0.01], ["BTC down more than 1% in 24 h", "BTC within 1%", "BTC up more than 1% in 24 h"])(t.btc24h),
  kstTime: (t) => band([6, 12, 18], ["00-06 KST", "06-12 KST", "12-18 KST", "18-24 KST"])(Math.floor(((t.at / HOUR) + 9) % 24)),
  priceStep: (t) => band([5, 20], ["step under 5 bp", "step 5-20 bp", "step over 20 bp"])(t.stepBp),
  surge: (t) => band([0.05, 0.1], ["surge 3-5%", "surge 5-10%", "surge over 10%"])(t.surge),
  sameDay: (t) => (t.nth === 1 ? "first of its market that day" : "later one that day"),
  exit: (t) => t.why,
});

/** Mean per trade in bp with a 95% interval from resampling whole days. */
function describe(trades, seed = 20261229, rounds = 4000) {
  if (trades.length === 0) return { trades: 0 };
  const days = new Map();
  for (const t of trades) { const d = Math.floor(t.at / DAY), s = days.get(d) ?? [0, 0]; s[0] += t.gross; s[1] += 1; days.set(d, s); }
  const list = [...days.values()], rand = mulberry32(seed), means = [];
  for (let r = 0; r < rounds; r += 1) { let sum = 0, n = 0; for (let k = 0; k < list.length; k += 1) { const d = list[Math.floor(rand() * list.length)]; sum += d[0]; n += d[1]; } means.push(sum / n); }
  means.sort((a, b) => a - b);
  const bp = (x) => Math.round(x * 1e5) / 10, mean = trades.reduce((s, t) => s + t.gross, 0) / trades.length;
  return { trades: trades.length, days: days.size, grossBp: bp(mean), low95Bp: bp(means[Math.floor(rounds * 0.025)]), high95Bp: bp(means[Math.ceil(rounds * 0.975) - 1]), netBaseBp: bp(mean - COSTS_BP.base / 10_000) };
}
/** Mean per trade of one rule minus another in bp, with a 95% interval from resampling the same days for both. Added after the cuts had been run. */
function difference(left, right, seed = 20261229, rounds = 4000) {
  const days = new Map(), add = (rows, at) => { for (const t of rows) { const d = Math.floor(t.at / DAY), s = days.get(d) ?? [0, 0, 0, 0]; s[at] += t.gross; s[at + 1] += 1; days.set(d, s); } };
  add(left, 0); add(right, 2);
  const list = [...days.values()], rand = mulberry32(seed), of = (v) => v[0] / v[1] - v[2] / v[3], total = [0, 0, 0, 0], diffs = [];
  for (const d of list) d.forEach((x, i) => { total[i] += x; });
  for (let r = 0; r < rounds; r += 1) { const sum = [0, 0, 0, 0]; for (let k = 0; k < list.length; k += 1) list[Math.floor(rand() * list.length)].forEach((x, i) => { sum[i] += x; }); if (sum[1] > 0 && sum[3] > 0) diffs.push(of(sum)); }
  diffs.sort((a, b) => a - b);
  const bp = (x) => Math.round(x * 1e5) / 10;
  return { differenceBp: bp(of(total)), low95Bp: bp(diffs[Math.floor(diffs.length * 0.025)]), high95Bp: bp(diffs[Math.ceil(diffs.length * 0.975) - 1]) };
}
/** Smallest price step seen in the minutes of a span, as a share of the price: no one can trade at a finer spread than this. */
function stepBp(bars, price) {
  let least = Infinity;
  for (let i = 1; i < bars.length; i += 1) for (const d of [Math.abs(bars[i][2] - bars[i - 1][2]), Math.abs(bars[i][2] - bars[i][1])]) if (d > price * 1e-9 && d < least) least = d;
  return least === Infinity ? null : (least / price) * 10_000;
}
/** BTC change over the 24 hours that were over at `at`; null when an hour is missing. hours: Map of hour start to close. */
function btcChange(hours, at) {
  const last = Math.floor(at / HOUR) * HOUR - HOUR, now = hours.get(last), before = hours.get(last - DAY);
  return now > 0 && before > 0 ? now / before - 1 : null;
}
/** The average a number of unseen trades would need for the whole mean to reach `goalBp`. */
const neededBp = (trades, meanBp, unseen, goalBp) => (unseen > 0 ? Math.round(goalBp + ((goalBp - meanBp) * trades) / unseen) : null);

function run(dir) {
  const targetOf = targetFor(), read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), hours = new Map(read("btc-60m.json")), markets = read("markets.json");
  const all = SETTINGS.map(() => []), chase = SETTINGS.map(() => []); let withoutHours = 0;
  for (const market of markets) {
    const file = checkedFile(market, read(`${market}.json`)), seen = SETTINGS.map(() => new Map());
    if (file.hours === 0) withoutHours += 1;
    for (const bars of file.spans) SETTINGS.forEach((s, k) => {
      const place = new Map(bars.map((bar, i) => [bar[0], i])), r = simulate(bars, s, targetOf);
      for (const t of r.trades) {
        const day = Math.floor(t.at / DAY), nth = (seen[k].get(day) ?? 0) + 1; seen[k].set(day, nth);
        const i = place.get(t.at - MIN), price = bars[i][2], next = bars[i + 1]?.[0] === t.at ? bars[i + 1] : null; // the minute right after the signal, if it traded
        all[k].push({ ...t, market, nth, btc24h: btcChange(hours, t.at), stepBp: stepBp(bars, price), nextMinuteTraded: next != null, gapBp: next == null ? 0 : (next[1] / price - 1) * 10_000 });
      }
      for (const t of r.chase) chase[k].push({ ...t, market });
    });
  }
  const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length, round = (x) => Math.round(x * 10) / 10;
  return { schemaVersion: 1, id: "OFT_FAILURE_BREAKDOWN_20261229", postHoc: true, note: "Written after the result was known. Describes the losses; no slice is evidence for a setting.", window: [new Date(FROM).toISOString(), new Date(TO).toISOString()],
    slicesPerSetting: Object.keys(CUTS).length, settings: SETTINGS.map((s, k) => {
      const trades = all[k], whole = describe(trades), byMarket = new Map();
      for (const t of trades) byMarket.set(t.market, (byMarket.get(t.market) ?? 0) + t.gross);
      const perMarket = trades.length / byMarket.size, sorted = [...byMarket.values()].sort((a, b) => a - b), counts = [...trades.reduce((m, t) => m.set(t.market, (m.get(t.market) ?? 0) + 1), new Map()).values()].sort((a, b) => b - a);
      return { id: s.id, all: whole, chase: describe(chase[k]), pullbackMinusChase: difference(trades, chase[k]),
        cuts: Object.fromEntries(Object.entries(CUTS).map(([name, of]) => { const groups = new Map(); for (const t of trades) groups.set(of(t), [...(groups.get(of(t)) ?? []), t]); return [name, Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([g, list]) => [g, describe(list)]))]; })),
        cost: Object.fromEntries([0, ...Object.values(COSTS_BP)].map((c) => [`${c}bp`, round(whole.grossBp - c)])),
        fill: { nextMinuteTradedShare: Math.round(mean(trades.map((t) => (t.nextMinuteTraded ? 1 : 0))) * 1000) / 1000, entryAboveSignalBp: round(mean(trades.map((t) => t.gapBp))), medianStepBp: round([...trades.map((t) => t.stepBp ?? 0)].sort((a, b) => a - b)[Math.floor(trades.length / 2)]) },
        concentration: { markets: byMarket.size, losingMarkets: sorted.filter((v) => v < 0).length, tenBusiestMarketsShare: Math.round((counts.slice(0, 10).reduce((a, b) => a + b, 0) / trades.length) * 1000) / 1000 },
        unseenMarkets: Object.fromEntries([5, 10, 26].map((n) => { const unseen = Math.round(n * perMarket); return [`${n} markets`, { trades: unseen, meanNeededForZeroBp: neededBp(trades.length, whole.grossBp, unseen, 0), meanNeededForBaseCostBp: neededBp(trades.length, whole.grossBp, unseen, COSTS_BP.base) }]; })) };
    }), marketsWithoutHours: withoutHours };
}

async function fetchBtc(dir) {
  const rows = []; let cursor = TO;
  while (cursor > FROM - 2 * DAY) {
    const r = await fetch(`https://api.upbit.com/v1/candles/minutes/60?market=KRW-BTC&to=${new Date(cursor).toISOString().slice(0, 19)}Z&count=200`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`HTTP_${r.status}`);
    const page = await r.json(); if (page.length === 0) break;
    for (const c of page) { const at = Date.parse(`${c.candle_date_time_utc}Z`); if (c.market !== "KRW-BTC" || !(at < cursor) || !(c.trade_price > 0)) throw new Error("CANDLE_INVALID"); cursor = at; rows.push([at, c.trade_price]); }
    await new Promise((done) => setTimeout(done, 150));
  }
  fs.writeFileSync(path.join(dir, "btc-60m.json"), JSON.stringify(rows.reverse()));
}

module.exports = { CUTS, describe, difference, stepBp, btcChange, neededBp };
if (require.main === module) {
  const [mode, dir] = process.argv.slice(2);
  if (!dir || !["fetch-btc", "run"].includes(mode)) { console.error("usage: fetch-btc|run <dir>"); process.exit(2); }
  if (mode === "run") console.log(JSON.stringify(run(path.resolve(dir)), null, 1));
  else fetchBtc(path.resolve(dir)).then(() => console.log("FETCHED"), (e) => { console.error(e.message); process.exit(1); });
}
