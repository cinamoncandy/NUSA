"use strict";
/**
 * What can the registered breadth-filter study show? Synthetic prices only: no market data, no network. The registered rules, dates and numbers are used
 * as they are (scripts/alpha-lab/breadth-look.js) and are not judged for change here. The registration says "Power was not computed".
 *
 * World: 56 markets that share one market factor (beta 1, daily deviation 3 percent) and each have their own noise (4 percent), both Student t with
 * 4 degrees of freedom. These two numbers are round assumptions, not measured from any candle. The factor has a daily drift that switches between
 * +drift and -drift; one phase lasts `phase` days on average. Worlds, fixed before the first run and all printed:
 *   NO_TREND     drift 0: the filter knows nothing
 *   ALWAYS_UP    +0.3 percent a day for ever     ALWAYS_DOWN  -0.3 percent a day for ever
 *   WEAK_60      0.3 percent, phases of 60 days  STRONG_60    0.6 percent, phases of 60 days
 *   STRONG_120   0.6 percent, phases of 120 days
 * Per path: the outcome of L30, L60, L90 and L183 in their registered order. A path that ends at an early look stays ended. The final verdict is a pass
 * only if L183 passes. Also printed over all paths: how much the filter really cut the drawdown and what it did to the return, so that "the filter helps
 * in this world" is measured and not assumed.
 *
 * The 10,000 placebo schedules are drawn by the registered evaluator, and only when every other condition already holds and the look is informative;
 * otherwise they cannot change the outcome. The evaluator refuses to run before a look's date, so the clock is set forward inside this script only.
 * Added after the first run of the six worlds above showed almost no passes, and committed before it was run: an extreme world (EXTREME_90, 1 percent a day,
 * phases of 90 days) and the mode `conditions`, which says over ALL paths how often each registered condition holds on the full 183 days, without the looks.
 * Usage: node scripts/offline-breadth-filter-power.js [paths, default 1000] [world, or all] [conditions]
 */
const look = require("./alpha-lab/breadth-look.js");
const { mulberry32 } = require("./lib/preregisteredStudyStats.js");
const MARKETS = look.MARKETS.length, HELD = 183, HISTORY = 150, FACTOR_SD = 0.03, OWN_SD = 0.04, COST = 0.0015, STRESS = 0.003;
const WORLDS = { NO_TREND: { drift: 0, phase: Infinity }, ALWAYS_UP: { drift: 0.003, phase: Infinity }, ALWAYS_DOWN: { drift: -0.003, phase: Infinity },
  WEAK_60: { drift: 0.003, phase: 60 }, STRONG_60: { drift: 0.006, phase: 60 }, STRONG_120: { drift: 0.006, phase: 120 }, EXTREME_90: { drift: 0.01, phase: 90 } };

function normal(rand) { return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand()); }
/** Student t with 4 degrees of freedom, scaled to standard deviation 1. */
function heavy(rand) { const chi = -2 * Math.log((1 - rand()) * (1 - rand())); return normal(rand) / Math.sqrt(chi / 4) / Math.SQRT2; }

/** closes[market][day], HISTORY days up to and including the first signal day, then the held days. */
function simulate(rand, { drift, phase }) {
  const days = HISTORY + HELD, factor = new Float64Array(days);
  let sign = phase === Infinity ? 1 : rand() < 0.5 ? 1 : -1;
  for (let d = 0; d < days; d += 1) { if (rand() < 1 / phase) sign = -sign; factor[d] = sign * drift + FACTOR_SD * heavy(rand); }
  return Array.from({ length: MARKETS }, () => {
    const closes = new Float64Array(days); let price = 100;
    for (let d = 0; d < days; d += 1) { price *= 1 + Math.max(-0.95, factor[d] + OWN_SD * heavy(rand)); closes[d] = price; }
    return closes;
  });
}

/** The registered day rows (signal: breadth above the 50 day mean, at least half; held: the next day) for complete data. */
function dayRows(closes) {
  const sums = closes.map((c) => { let s = 0; for (let d = HISTORY - 50; d < HISTORY; d += 1) s += c[d]; return s; });
  return Array.from({ length: HELD }, (_, i) => {
    const d = HISTORY - 1 + i; let above = 0, sum = 0;
    closes.forEach((c, m) => { if (c[d] > sums[m] / 50) above += 1; sum += c[d + 1] / c[d] - 1; sums[m] += c[d + 1] - c[d - 49]; });
    return { eligibleCount: MARKETS, available: true, breadth: above / MARKETS, invested: above / MARKETS >= 0.5, dailyReturn: sum / MARKETS };
  });
}

function curve(rows, held, cost) {
  let equity = 1, before = 0, peak = 1, drawdown = 0;
  rows.forEach((row, i) => { const on = Number(held(row, i)); equity *= 1 - cost * Math.abs(on - before); before = on; if (on) equity *= 1 + row.dailyReturn; peak = Math.max(peak, equity); drawdown = Math.max(drawdown, 1 - equity / peak); });
  return { net: equity - 1, drawdown };
}
const always = () => true, filtered = (row) => row.invested;

/** Conditions 1-4, 6 and 7 of the registration; the placebo (5) is left to the registered evaluator. */
function cheapPass(rows) {
  const f = curve(rows, filtered, COST), b = curve(rows, always, COST), activity = rows.filter(filtered).length / rows.length;
  const ratio = (c) => c.drawdown > 0 ? c.net / c.drawdown : c.net > 0 ? Infinity : -Infinity;
  return f.drawdown <= 0.7 * b.drawdown && (b.net > 0 ? f.net >= 0.5 * b.net : f.net >= b.net) && (b.net > 0 && f.net > 0 ? ratio(f) > ratio(b) : f.net >= b.net)
    && curve(rows, filtered, STRESS).net >= curve(rows, always, STRESS).net && activity >= 0.2 && activity <= 0.9 && (b.net >= 0 || f.net > -0.5 * Math.abs(b.net));
}
function outcome(rows, name) {
  if (name === "L30" || name === "L60") return look.evaluateLook(rows, name).outcome;
  if (curve(rows, always, COST).drawdown < 0.2) return "NOT_INFORMATIVE";
  return cheapPass(rows) ? look.evaluateLook(rows, name).outcome : "FAIL";
}
const PASSED = new Set(["PASS", "DEFENSIVE_ONLY_PASS"]);
/** The registered order of looks: only the outcomes that end the study end it. */
function study(rows) {
  const at = {};
  for (const [name, { heldDays }] of Object.entries(look.LOOKS)) {
    at[name] = outcome(rows.slice(0, heldDays), name);
    if (at[name] === "FAIL_EARLY" || (name === "L90" && at[name] === "FAIL")) return { at, final: "FAIL", endedAt: name };
  }
  return { at, final: PASSED.has(at.L183) ? "PASS" : at.L183, endedAt: "L183" };
}

function withClockAt(iso, work) { const now = Date.now; Date.now = () => Date.parse(iso); try { return work(); } finally { Date.now = now; } }
function runWorld(name, paths) {
  const rand = mulberry32(20261231 + Object.keys(WORLDS).indexOf(name)), tally = {}, cuts = []; let better = 0, returnGap = 0;
  const add = (key) => { tally[key] = (tally[key] ?? 0) + 1; };
  for (let p = 0; p < paths; p += 1) {
    const rows = dayRows(simulate(rand, WORLDS[name])), result = study(rows);
    for (const [k, v] of Object.entries(result.at)) add(`${k}:${v}`);
    add(`FINAL:${result.final}`); add(`ENDED:${result.endedAt}`);
    if (result.at.L90 && PASSED.has(result.at.L90)) add("L90_PASS_THEN_" + result.final);
    const f = curve(rows, filtered, COST), b = curve(rows, always, COST);
    cuts.push(f.drawdown / b.drawdown); returnGap += f.net - b.net; if (f.net > b.net) better += 1;
  }
  cuts.sort((x, y) => x - y);
  return { world: name, ...WORLDS[name], phase: String(WORLDS[name].phase), paths, outcomes: Object.fromEntries(Object.entries(tally).sort().map(([k, v]) => [k, v / paths])),
    allPaths: { medianDrawdownRatio: cuts[paths >> 1], meanNetReturnGap: returnGap / paths, filterEarnedMore: better / paths } };
}

/** Every registered condition on the full 183 days of every path, whatever the early looks said. */
function runConditions(name, paths) {
  const rand = mulberry32(20261231 + Object.keys(WORLDS).indexOf(name)), tally = {}; const add = (key) => { tally[key] = (tally[key] ?? 0) + 1; };
  for (let p = 0; p < paths; p += 1) {
    const result = look.evaluateLook(dayRows(simulate(rand, WORLDS[name])), "L183"); add(`L183_ALONE:${result.outcome}`);
    for (const [k, v] of Object.entries(result.conditions)) if (v) add(k);
  }
  return { world: name, paths, holds: Object.fromEntries(Object.entries(tally).sort().map(([k, v]) => [k, v / paths])) };
}

module.exports = { WORLDS, HISTORY, HELD, simulate, dayRows, curve, cheapPass, always, filtered, study, withClockAt };
if (require.main === module) {
  const [paths = "1000", world = "all", mode] = process.argv.slice(2), run = mode === "conditions" ? runConditions : runWorld;
  for (const name of world === "all" ? Object.keys(WORLDS) : [world]) console.log(JSON.stringify(withClockAt("2027-06-08T00:00:00.000Z", () => run(name, Number(paths)))));
}
