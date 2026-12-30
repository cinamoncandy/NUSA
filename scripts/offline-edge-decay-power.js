"use strict";
/**
 * How many trades does it take to notice that a strategy has stopped working? Simulated returns only: no market data, no network, no threshold for use.
 * The comparison below is fixed and committed before the first run. Every cell is printed, whatever it shows.
 *
 * Returns are in units of the standard deviation of one trade. `edge` is the mean of one trade while the strategy works (0.05, 0.1 or 0.2 of a standard
 * deviation: 15, 30 or 60 bp when one trade varies by 3 percent). Tails are Student t with 4 degrees of freedom. Either every trade stands alone, or five
 * trades share a day and correlate by 0.5.
 *
 * Rules, each told only the edge it was promised:
 *   CUSUM     sum of (edge / 2 - return), never below zero, above a limit
 *   FROM_START the same sum without the floor
 *   DRAWDOWN  fall of the running profit from its peak, above a limit
 *   WINDOW50  mean of the last 50 trades, below a limit
 * Their limits are set so that 10 percent of working strategies are stopped wrongly within 1,000 trades. Limits are set on one set of random numbers and
 * judged on another. Two limits proposed for the first live use are judged as they are: a drawdown of 8 percent and a loss of 15 percent of capital, with a
 * quarter of the capital in each trade and a trade varying by 3 percent (10.7 and 20 units).
 *
 * The strategy fails either from its first trade or after 200 good ones, and then earns nothing or loses what it used to earn. `meanProfit` is the average sum
 * of returns from the failure to the alarm, or to the end when there is none; paths already stopped before the failure are left out and counted.
 * Usage: node scripts/offline-edge-decay-power.js [paths, default 4000]
 */
const { mulberry32 } = require("./lib/preregisteredStudyStats.js");
const EDGES = [0.05, 0.1, 0.2], CLUSTERS = [{ size: 1, rho: 0 }, { size: 5, rho: 0.5 }], FAILS_AT = [0, 200], AFTER = [0, -1], HORIZON = 1_000, FALSE_ALARM = 0.1, WINDOW = 50;
const FIXED = { DRAWDOWN_8PCT: 0.08 / (0.25 * 0.03), LOSS_15PCT: 0.15 / (0.25 * 0.03) };

function normal(rand) { return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand()); }
/** Student t with 4 degrees of freedom, scaled to standard deviation 1. */
function heavy(rand) { const chi = -2 * Math.log((1 - rand()) * (1 - rand())); return normal(rand) / Math.sqrt(chi / 4) / Math.SQRT2; }
/** Noise of one path; the trades of a day share a part, so the correlation is rho and the variance stays 1. */
function noise(rand, length, { size, rho }) {
  const out = new Float64Array(length); let shared = 0;
  for (let i = 0; i < length; i += 1) { if (i % size === 0) shared = rho > 0 ? heavy(rand) : 0; out[i] = Math.sqrt(rho) * shared + Math.sqrt(1 - rho) * heavy(rand); }
  return out;
}
/** The statistic of every rule after each trade; an alarm is a value above the limit. */
function walk(returns, edge, visit) {
  let cusum = 0, start = 0, profit = 0, peak = 0, window = 0;
  for (let i = 0; i < returns.length; i += 1) {
    const r = returns[i]; cusum = Math.max(0, cusum + edge / 2 - r); start += edge / 2 - r; profit += r; peak = Math.max(peak, profit); window += r - (i >= WINDOW ? returns[i - WINDOW] : 0);
    if (visit(i, { CUSUM: cusum, FROM_START: start, DRAWDOWN: peak - profit, WINDOW50: i >= WINDOW - 1 ? -window / WINDOW : -Infinity, LOSS: -profit }) === false) return;
  }
}
const RULES = ["CUSUM", "FROM_START", "DRAWDOWN", "WINDOW50"];
/** The limit that the highest statistic of a working strategy passes in FALSE_ALARM of the paths. */
function limits(edge, cluster, paths, seed) {
  const rand = mulberry32(seed), tops = Object.fromEntries(RULES.map((k) => [k, []]));
  for (let p = 0; p < paths; p += 1) {
    const top = Object.fromEntries(RULES.map((k) => [k, -Infinity]));
    walk(noise(rand, HORIZON, cluster).map((e) => edge + e), edge, (i, s) => { for (const k of RULES) if (s[k] > top[k]) top[k] = s[k]; });
    for (const k of RULES) tops[k].push(top[k]);
  }
  return Object.fromEntries(RULES.map((k) => [k, tops[k].sort((a, b) => a - b)[Math.ceil(paths * (1 - FALSE_ALARM)) - 1]]));
}
/** Trades from the failure to the alarm for each path (Infinity when none within HORIZON trades), and the alarms raised before it. */
function judge(edge, cluster, limit, failsAt, after, paths, seed) {
  const rand = mulberry32(seed), names = [...RULES, ...Object.keys(FIXED)], out = Object.fromEntries(names.map((k) => [k, { wrong: 0, delays: [], lost: 0 }]));
  for (let p = 0; p < paths; p += 1) {
    const length = failsAt + HORIZON, returns = noise(rand, length, cluster).map((e, i) => e + (i < failsAt ? edge : after * edge)), at = {}; let left = names.length, sum = 0; const sumAt = {};
    walk(returns, edge, (i, s) => {
      if (i >= failsAt) sum += returns[i];
      for (const k of names) if (at[k] === undefined && (k === "DRAWDOWN_8PCT" ? s.DRAWDOWN > FIXED[k] : k === "LOSS_15PCT" ? s.LOSS > FIXED[k] : s[k] > limit[k])) { at[k] = i; sumAt[k] = sum; left -= 1; }
      return left > 0;
    });
    for (const k of names) { if (at[k] !== undefined && at[k] < failsAt) out[k].wrong += 1; else { out[k].delays.push(at[k] === undefined ? Infinity : at[k] - failsAt + 1); out[k].lost += at[k] === undefined ? sum : sumAt[k]; } }
  }
  const share = (list, n) => Math.round((list.filter((d) => d <= n).length / list.length) * 1000) / 1000;
  return Object.fromEntries(names.map((k) => { const d = out[k].delays.sort((a, b) => a - b), mid = d[Math.floor(d.length / 2)]; return [k, { stoppedBefore: out[k].wrong / paths, medianTrades: Number.isFinite(mid) ? mid : null, within100: share(d, 100), within300: share(d, 300), within1000: share(d, 1000), meanProfit: Math.round((out[k].lost / d.length) * 10) / 10 }]; }));
}
function falseAlarms(edge, cluster, limit, paths, seed) { return Object.fromEntries(Object.entries(judge(edge, cluster, limit, 0, 1, paths, seed)).map(([k, v]) => [k, v.within1000])); }
function study(paths = 4_000) {
  const cells = []; let seed = 20261230;
  for (const edge of EDGES) for (const cluster of CLUSTERS) {
    const limit = limits(edge, cluster, paths, seed += 1), cell = { edge, cluster, limits: Object.fromEntries(Object.entries(limit).map(([k, v]) => [k, Math.round(v * 100) / 100])), falseAlarmWithin1000: falseAlarms(edge, cluster, limit, paths, seed += 1), failures: [] };
    for (const failsAt of FAILS_AT) for (const after of AFTER) cell.failures.push({ failsAt, edgeAfter: after * edge, rules: judge(edge, cluster, limit, failsAt, after, paths, seed += 1) });
    cells.push(cell);
  }
  return { schemaVersion: 1, id: "EDGE_DECAY_POWER_20261230", paths, horizon: HORIZON, falseAlarmTarget: FALSE_ALARM, fixedLimits: FIXED, cells };
}
module.exports = { noise, walk, limits, judge, study, RULES, FIXED, HORIZON };
if (require.main === module) {
  const paths = process.argv[2] === undefined ? 4_000 : Number(process.argv[2]);
  if (!Number.isSafeInteger(paths) || paths < 100) { console.error("usage: [paths >= 100]"); process.exit(2); }
  console.log(JSON.stringify(study(paths), null, 1));
}
