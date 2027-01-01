"use strict";
/**
 * Delay, missing data, cost and concentration of the two registered RET48 rules on hourly closes that earlier studies have read
 * (docs/RESEARCH_PREREG_2027-01-01_RET48_DELAY_GAP_RISK.md). It never prints the mean return, the excess, a p-value or a verdict of a rule:
 * those belong to the registered decision of 2028-03-31. Offline, no network, no order path.
 *   node scripts/offline-ret48-delay-gap-risk.js [output.json]
 */
const fs = require("node:fs"), path = require("node:path");
const mining = require("./run-history-mining.js"), forward = require("./run-history-mining-forward.js");
const { mulberry32 } = require("./lib/preregisteredStudyStats.js");

const H = 3_600_000, WEEK = 168 * H, HOLD = 24, LOOKBACK = 72, SEED = 20270101, MASKS = 200;
const MARKETS = ["KRW-BTC", "KRW-ETH", "KRW-SOL"], DATA = path.join(__dirname, "..", "docs", "research-data");
const FILES = ["2026-10-13-upbit-60m-closes-prior-383d.json", "2026-10-12-upbit-60m-closes-250d.json"], LAST_ALLOWED = Date.parse("2026-10-13T00:00:00Z");
const RULES = [forward.PRIMARY, forward.SECONDARY].map((id) => mining.RULES.find((r) => r.id === id));
const THRESHOLDS = { RET48: { q90: { high: forward.RULE_LIMITS[forward.PRIMARY] }, q80: { high: forward.RULE_LIMITS[forward.SECONDARY] } } };
const GAPS = [{ id: "RANDOM_1", share: 0.01, run: 1 }, { id: "RANDOM_3", share: 0.03, run: 1 }, { id: "RANDOM_10", share: 0.10, run: 1 }, { id: "OUTAGE_6H_3", share: 0.03, run: 6 }];

const mean = (xs) => xs.reduce((s, v) => s + v, 0) / xs.length, sd = (xs) => { const m = mean(xs); return Math.sqrt(xs.reduce((s, v) => s + (v - m) ** 2, 0) / (xs.length - 1)); };
const bp = (v) => Math.round(v * 1e5) / 10, pct = (v) => Math.round(v * 1e4) / 100;
const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.max(0, Math.ceil(q * s.length) - 1)]; };

/** Close time -> close. A row is stamped with the last trade of its hour, so its close time is the next full hour. */
function closesOf(rows) {
  const out = new Map();
  for (const [stamp, close] of rows) {
    const t = Math.ceil(stamp / H) * H;
    if (out.has(t)) throw new Error(`HOUR_REPEATED ${t}`); if (!(close > 0)) throw new Error(`CLOSE_INVALID ${t}`); if (t > LAST_ALLOWED) throw new Error("AFTER_ALLOWED_SPAN");
    out.set(t, close);
  }
  return out;
}
function load() {
  const [early, late] = FILES.map((f) => JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")));
  return new Map(MARKETS.map((m) => [m, closesOf([...early[m], ...[...late[m]].sort((a, b) => a[0] - b[0]).slice(0, -1)].sort((a, b) => a[0] - b[0]))]));
}
const bounds = (series) => { const times = [...series.values()].map((c) => [...c.keys()]); return [Math.max(...times.map((t) => t[0])) + LOOKBACK * H, Math.min(...times.map((t) => t.at(-1)))]; };
function tradesOf(series, rule, from, to) {
  const trades = []; let unresolved = 0;
  for (const [market, closes] of series) {
    const r = mining.tradesFor(rule, mining.signalTable(closes, from, to - HOLD * H), closes, THRESHOLDS); unresolved += r.unresolved;
    for (const t of r.trades) trades.push({ market, t: t.t, gross: t.gross });
  }
  return { trades: trades.sort((a, b) => a.t - b.t || (a.market < b.market ? -1 : 1)), unresolved };
}
/** Standard error of a mean when trades of the same seven days may move together. */
function clusterSe(items) {
  const m = mean(items.map((x) => x.v)), sums = new Map(); for (const { t, v } of items) sums.set(Math.floor(t / WEEK), (sums.get(Math.floor(t / WEEK)) ?? 0) + v - m);
  const g = sums.size; return g < 2 ? null : Math.sqrt((g / (g - 1)) * [...sums.values()].reduce((s, v) => s + v * v, 0)) / items.length;
}

function delay(series, trades) {
  const out = [];
  for (const extra of [1, 2, 3]) for (const exit of ["SAME_EXIT_TIME", "FULL_24H"]) {
    const items = [];
    for (const { market, t, gross } of trades) {
      const c = series.get(market), a = c.get(t + (1 + extra) * H), b = c.get(t + (1 + HOLD + (exit === "FULL_24H" ? extra : 0)) * H);
      if (a !== undefined && b !== undefined) items.push({ t, v: b / a - 1 - gross });
    }
    const se = clusterSe(items); out.push({ extraHours: extra, exit, n: items.length, unpriced: trades.length - items.length, meanChangeBp: bp(mean(items.map((x) => x.v))), standardErrorBp: se === null ? null : bp(se), worseShare: pct(items.filter((x) => x.v < 0).length / items.length) });
  }
  return out;
}
function mask(closes, { share, run }, rand) {
  const times = [...closes.keys()], drop = new Set(), want = Math.round(share * times.length);
  while (drop.size < want) { const at = Math.floor(rand() * times.length); for (let k = 0; k < run && drop.size < want; k += 1) if (at + k < times.length) drop.add(times[at + k]); }
  return new Map([...closes].filter(([t]) => !drop.has(t)));
}
function gaps(series, rule, from, to, base, masks = MASKS) {
  const key = (t) => `${t.market}|${t.t}`, keys = new Set(base.trades.map(key)), level = mean(base.trades.map((t) => t.gross));
  return GAPS.map((gap) => {
    const rand = mulberry32(SEED), runs = Array.from({ length: masks }, () => tradesOf(new Map([...series].map(([m, c]) => [m, mask(c, gap, rand)])), rule, from, to));
    const moved = runs.map((r) => mean(r.trades.map((t) => t.gross)) - level);
    return { id: gap.id, sameTradeShare: pct(mean(runs.map((r) => r.trades.filter((t) => keys.has(key(t))).length / keys.size))), tradeCountChange: pct(mean(runs.map((r) => r.trades.length / keys.size - 1))), unresolvedPerRun: Math.round(mean(runs.map((r) => r.unresolved)) * 10) / 10, meanShiftSdBp: bp(sd(moved)), largestShiftBp: bp(Math.max(...moved.map(Math.abs))) };
  });
}
function concentration(trades, from, to) {
  const hours = [0, 0, 0, 0], held = (market, t) => trades.some((x) => x.market === market && x.t + H <= t && t < x.t + (1 + HOLD) * H);
  for (let t = from; t < to; t += H) hours[MARKETS.filter((m) => held(m, t)).length] += 1;
  const total = hours.reduce((a, b) => a + b, 0), pairs = [];
  for (let i = 0; i < trades.length; i += 1) for (let j = i + 1; j < trades.length && trades[j].t - trades[i].t < 12 * H; j += 1) if (trades[j].market !== trades[i].market) pairs.push([trades[i].gross, trades[j].gross]);
  const flat = pairs.flat(), m = flat.length ? mean(flat) : 0, correlation = pairs.length < 10 ? null : mean(pairs.map(([a, b]) => (a - m) * (b - m))) / mean(flat.map((v) => (v - m) ** 2));
  const items = trades.map((t) => ({ t: t.t, v: t.gross })), se = clusterSe(items), plain = sd(items.map((x) => x.v)) / Math.sqrt(items.length), ratio = se === null ? null : (se / plain) ** 2;
  return { trades: trades.length, hoursShareByMarketsHeld: hours.map((h) => pct(h / total)), overlappingPairs: pairs.length, correlationOfPairsWithin12h: correlation === null ? null : Math.round(correlation * 100) / 100, varianceRatio: ratio === null ? null : Math.round(ratio * 100) / 100, independentTrades: ratio === null ? null : Math.round(trades.length / Math.max(1, ratio)) };
}
function cost(trades, from, to) {
  const years = (to - from) / (365.25 * 24 * H), perYear = trades.length / MARKETS.length / years;
  return { tradesPerMarketAndYear: Math.round(perYear), timeInMarketShare: pct((trades.length * HOLD * H) / (MARKETS.length * (to - from))), yearlyDragPercent: Object.fromEntries([10, 30, 50].map((c) => [`${c}bp`, Math.round(perYear * c) / 100])) };
}
function adverse(series, trades, from, to) {
  const lows = trades.map(({ market, t }) => { const c = series.get(market), entry = c.get(t + H); let low = 0; for (let k = 2; k <= 1 + HOLD; k += 1) if (c.has(t + k * H)) low = Math.min(low, c.get(t + k * H) / entry - 1); return low; });
  const held = (market, t) => trades.some((x) => x.market === market && x.t + H <= t && t < x.t + (1 + HOLD) * H), together = [];
  for (let t = from; t < to - HOLD * H; t += H) {
    if (!MARKETS.every((m) => held(m, t))) continue;
    const moves = MARKETS.map((m) => { const a = series.get(m).get(t), b = series.get(m).get(t + HOLD * H); return a === undefined || b === undefined ? null : b / a - 1; });
    if (!moves.includes(null)) together.push(mean(moves));
  }
  const tail = (xs) => (xs.length === 0 ? null : { n: xs.length, q5: pct(quantile(xs, 0.05)), q1: pct(quantile(xs, 0.01)), lowest: pct(Math.min(...xs)) });
  return { lowestDuringHoldPercent: tail(lows), next24hWhenAllThreeHeldPercent: tail(together) };
}
function study(series, masks = MASKS) {
  const [from, to] = bounds(series), middle = Date.parse("2026-02-04T03:00:00Z"), out = { span: [from, to].map((t) => new Date(t).toISOString()), markets: [...series.keys()], rules: {} };
  for (const rule of RULES) {
    const base = tradesOf(series, rule, from, to), early = base.trades.filter((t) => t.t < middle), late = base.trades.filter((t) => t.t >= middle);
    out.rules[rule.id] = { unresolvedInTheData: base.unresolved, A_delay: delay(series, base.trades), A_delay_early: delay(series, early), A_delay_late: delay(series, late), B_gaps: gaps(series, rule, from, to, base, masks), C_cost: cost(base.trades, from, to),
      D_concentration: concentration(base.trades, from, to), D_concentration_early: concentration(early, from, middle), D_concentration_late: concentration(late, middle, to), E_adverse: adverse(series, base.trades, from, to) };
  }
  return out;
}
if (require.main === module) { const text = `${JSON.stringify(study(load()), null, 1)}\n`; if (process.argv[2]) fs.writeFileSync(process.argv[2], text); else process.stdout.write(text); }
module.exports = { closesOf, tradesOf, clusterSe, delay, mask, gaps, concentration, cost, adverse, study, RULES, MARKETS };
