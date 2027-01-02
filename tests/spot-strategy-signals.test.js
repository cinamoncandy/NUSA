"use strict";
// The rules as the order side reads them against the scripts that will score them. Every price here is invented and every rule runs in the year 2001 or after its decision.
const test = require("node:test"), assert = require("node:assert/strict");
const s = require("../dist/packages/core/src/spotStrategySignals.js");
const mining = require("../scripts/run-history-mining.js"), { RULE_LIMITS, PRIMARY, SECONDARY } = require("../scripts/run-history-mining-forward.js");
const breadth = require("../scripts/alpha-lab/breadth-look.js"), cohort = require("../scripts/alpha-lab/cohort1.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const H = 3_600_000, DAY = 24 * H, T0 = Date.UTC(2001, 0, 8), iso = (ms) => new Date(ms).toISOString().slice(0, 10);

test("RET48: the same answer as the study for every hour, holes included, and the same trades", () => {
  assert.deepEqual([s.RET48_RULE.minReturn.Q90, s.RET48_RULE.minReturn.Q80], [RULE_LIMITS[PRIMARY], RULE_LIMITS[SECONDARY]]);
  const seen = {};
  for (const [reading, id, q] of [["Q90", "RET48_HIGH_Q90_H24", "q90"], ["Q80", "RET48_HIGH_Q80_H24", "q80"]]) for (const holes of [0, 0.05]) {
    const rand = mulberry32(5), closes = new Map(); let p = 500; for (let t = T0; t <= T0 + 120 * DAY; t += H) { p *= 1 + (rand() + rand() + rand() - 1.5) * 0.03; if (rand() >= holes) closes.set(t, p); }
    const from = T0 + 4 * DAY, to = T0 + 118 * DAY, table = new Map(mining.signalTable(closes, from, to).map((r) => [r.t, r.values.RET48]));
    const mine = []; let heldUntil = null;
    for (let t = from; t < to; t += H) {
      const now = t + H, signal = s.ret48Signal(closes, now, reading), value = table.get(t), expected = value === undefined ? "WAIT" : value >= RULE_LIMITS[id] ? "BUY" : "HOLD"; seen[expected] = (seen[expected] ?? 0) + 1;
      assert.equal(signal.action, expected); assert.equal(signal.signalAtMs, t); assert.deepEqual(s.ret48Signal(closes, now + H - 1, reading), signal, "the answer stays the same for the whole hour");
      if (signal.action !== "BUY") continue; assert.deepEqual([signal.entryFromMs, signal.holdUntilMs, signal.stop], [t + H, t + 25 * H, null]);
      // A buy at the moment of the sale is the study's next trade: its entry close is the exit close of the one before.
      if (heldUntil === null || now >= heldUntil) { mine.push(t); heldUntil = signal.holdUntilMs; }
    }
    if (holes === 0) { const rule = mining.RULES.find((r) => r.id === id), trades = mining.tradesFor(rule, mining.signalTable(closes, from, to), closes, { RET48: { [q]: { high: RULE_LIMITS[id] } } }).trades; assert.ok(trades.length > 15, String(trades.length)); assert.deepEqual(mine, trades.map((x) => x.t)); }
  }
  assert.ok(Object.values(seen).length === 3 && Object.values(seen).every((n) => n > 100), JSON.stringify(seen));
});

/** Daily closes with holes and a market that ends, keyed by the day's start. */
function daily(markets, from, days, seed, { hole = 0, drift = () => 0, late = 0 } = {}) {
  const rand = mulberry32(seed), out = new Map();
  for (const [i, market] of markets.entries()) { const closes = new Map(); let p = 10 + i; const start = rand() < late ? Math.floor(rand() * days) : 0, end = rand() < 0.05 ? Math.floor(days * 0.7) : days; for (let d = 0; d < days; d += 1) { p *= 1 + drift(d) + (rand() + rand() - 1) * 0.08; if (d >= start && d < end && rand() >= hole) closes.set(from + d * DAY, p); } out.set(market, closes); }
  return out;
}
const chosen = (signals) => [...signals].filter(([, x]) => x.action === "TARGET" && x.targetRaw > 0n).map(([m]) => m);

test("breadth filter: invested on the same days and in the same markets as the registered scoring", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-07-01T00:00:00Z") }); // the scoring script refuses to run earlier; the prices are invented
  const first = Date.parse(`${breadth.FIRST_SIGNAL_DAY}T00:00:00Z`), before = 120, days = before + 185, shift = first - before * DAY - T0, markets = breadth.MARKETS, count = { in: 0, cash: 0, dropped: 0 };
  for (const [seed, hole] of [[1, 0], [2, 0.002], [3, 0.03]]) {
    const closes = daily(markets, T0, days, seed, { hole, drift: (d) => 0.01 * Math.sin(d / 20), late: 0.3 }), dated = new Map([...closes].map(([m, c]) => [m, new Map([...c].map(([at, p]) => [iso(at + shift), p]))]));
    const dropped = new Set();
    for (const [i, day] of breadth.buildSeries(dated, "L183").entries()) {
      const at = T0 + (before + i) * DAY, signals = s.breadthSignals({ markets, closes, completeThroughDayMs: at, nowMs: at + DAY + 5, capitalRaw: 1_000_003n }, dropped), own = chosen(signals);
      assert.equal(own.length, day.invested ? day.eligibleCount : 0, `${seed} ${day.signalDay}`); count[day.invested ? "in" : "cash"] += 1; assert.equal(signals.size, markets.length);
      for (const x of signals.values()) { assert.equal(x.signalAtMs, at + DAY); assert.ok(x.targetRaw === 0n || x.targetRaw === 1_000_003n / BigInt(own.length)); }
      if (day.invested) { const r = own.reduce((sum, m) => sum + (closes.get(m).has(at + DAY) ? closes.get(m).get(at + DAY) / closes.get(m).get(at) - 1 : 0), 0) / own.length; assert.ok(Math.abs(r - day.dailyReturn) < 1e-12, "the same markets"); }
      // As registered: whoever was eligible and has no candle the next day is left out from then on, on a cash day too.
      for (const m of markets) { if (dropped.has(m) || closes.get(m).has(at + DAY)) continue; const c = closes.get(m), enough = [...c.keys()].filter((k) => k <= at).length >= 90 && Array.from({ length: 50 }, (_, k) => c.has(at - k * DAY)).every(Boolean); if (enough) { dropped.add(m); count.dropped += 1; } }
    }
  }
  assert.ok(Object.values(count).every((n) => n > 20), JSON.stringify(count));
});

test("the three ranking rules: the same choice on the same days as the registered recorder", () => {
  const names = { C1_LOWVOL20_H20: "LOW_VOLATILITY_20D", C1_REV28_H20: "REVERSAL_28D", C1_STR1_H5: "REVERSAL_1D" }, markets = Array.from({ length: 30 }, (_, i) => `KRW-FAKE${String(i).padStart(2, "0")}`), before = 40, days = before + 90, shift = cohort.FIRST_SIGNAL_DAY - before * DAY - T0;
  assert.deepEqual(cohort.HYPOTHESES.map((h) => [h.id, h.hold]), Object.entries(names).map(([id, rule]) => [id, s.RANKING_RULES[rule].holdDays])); let choices = 0, short = 0;
  for (const [seed, hole] of [[1, 0], [2, 0.01], [3, 0.018]]) {
    const closes = daily(markets, T0, days, seed, { hole }), dated = new Map([...closes].map(([m, c]) => [m, new Map([...c].map(([at, p]) => [at + shift, p]))])), rows = cohort.buildRows(markets, dated, cohort.FIRST_SIGNAL_DAY + 88 * DAY);
    for (const [id, rule] of Object.entries(names)) { let last = null;
      for (const [i, row] of rows[id].entries()) {
        const at = T0 + (before + i) * DAY, input = { markets, closes, completeThroughDayMs: at, nowMs: at + DAY, capitalRaw: 900n }, r = s.rankingSignals(rule, input, last), selected = cohort.selectAt(markets, dated, cohort.HYPOTHESES.find((h) => h.id === id).signal, at + shift);
        assert.equal(r.chosenDayMs === at, row.rebalance === true, `${seed} ${id} ${row.day}`);
        if (row.rebalance === true) { choices += 1; assert.deepEqual(chosen(r.signals), markets.filter((m) => selected.top.includes(m))); assert.ok([...r.signals.values()].every((x) => x.action === "TARGET")); assert.deepEqual(s.rankingSignals(rule, { ...input, nowMs: at + DAY + 5 * H }, at), r, "asked again on the same day it says the same"); }
        else { assert.ok([...r.signals.values()].every((x) => x.action === "HOLD")); if (selected === null) short += 1; }
        last = r.chosenDayMs;
      } }
  }
  assert.ok(choices > 60 && short > 5, `${choices} ${short}`);
});

test("a day whose download is not complete is not a day without trades", () => {
  const markets = Array.from({ length: 30 }, (_, i) => `KRW-FAKE${i}`), closes = daily(markets, T0, 130, 4), day = T0 + 125 * DAY, input = { markets, closes, completeThroughDayMs: day - DAY, nowMs: day + DAY, capitalRaw: 1n };
  for (const signals of [s.breadthSignals(input, new Set()), s.rankingSignals("REVERSAL_1D", input, null).signals]) assert.deepEqual([...new Set([...signals.values()].map((x) => x.action))], ["WAIT"], "nothing is sold because a file is missing");
  const empty = { ...input, closes: new Map(), completeThroughDayMs: day }; assert.ok([...s.breadthSignals(empty, new Set()).values()].every((x) => x.targetRaw === 0n), "a complete download without markets is cash, as registered");
  for (const bad of [{ ...input, markets: ["KRW-A", "KRW-A"] }, { ...input, capitalRaw: -1n }, { ...input, capitalRaw: 1 }]) { assert.throws(() => s.breadthSignals(bad, new Set()), /INPUT_INVALID/); assert.throws(() => s.rankingSignals("REVERSAL_1D", bad, null), /INPUT_INVALID/); }
  for (const last of [day + DAY, 5, NaN]) assert.throws(() => s.rankingSignals("REVERSAL_1D", { ...input, completeThroughDayMs: day }, last), /INPUT_INVALID/);
  assert.throws(() => s.ret48Signal(new Map(), NaN, "Q90"), /TIME_INVALID/);
});

test("no rule answers inside the span its study will be judged on", () => {
  const input = (nowMs) => ({ markets: [], closes: new Map(), completeThroughDayMs: 0, nowMs, capitalRaw: 0n }), at = Date.parse;
  const asks = { ret48: [(t) => s.ret48Signal(new Map(), t, "Q80"), at("2026-12-11T00:00:00Z"), at("2028-03-31T00:00:00Z")], breadth: [(t) => s.breadthSignals(input(t), new Set()), at("2026-12-05T00:00:00Z"), at("2027-06-07T03:00:00Z")], ranking: [(t) => s.rankingSignals("REVERSAL_28D", input(t), null), at("2026-12-05T00:00:00Z"), at("2027-06-07T03:00:00Z")] };
  for (const [ask, from, until] of Object.values(asks)) { for (const t of [from, Math.floor((from + until) / 2), until - 1]) assert.throws(() => ask(t), /BLIND_UNTIL_ITS_DECISION/); ask(from - 1); ask(until); }
});

test("exactly at a limit: what the registrations call at or above counts, and a close equal to its average is not above it", () => {
  for (const reading of ["Q90", "Q80"]) { const limit = s.RET48_RULE.minReturn[reading], t = T0 + 9 * DAY, ask = (first, last) => s.ret48Signal(new Map([[t, last], [t - 48 * H, first]]), t + H, reading).action; assert.equal(ask(1, 1 + limit + 1e-12), "BUY"); if (1 + limit - 1 === limit) assert.equal(ask(1, 1 + limit), "BUY", "exactly the limit, which only Q90 can reach in doubles"); assert.equal(ask(1, 1 + limit - 1e-12), "HOLD"); }
  const day = T0 + 120 * DAY, basket = (above, count, history = 90) => { const markets = Array.from({ length: count }, (_, i) => `KRW-FAKE${i}`), closes = new Map(markets.map((m, i) => [m, new Map(Array.from({ length: history }, (_, k) => [day - k * DAY, k === 0 && i < above ? 101 : 100]))])), signals = s.breadthSignals({ markets, closes, completeThroughDayMs: day, nowMs: day + DAY, capitalRaw: 100n }, new Set()); assert.ok([...signals.values()].every((x) => x.signalAtMs === day + DAY)); return chosen(signals).length; };
  assert.deepEqual([basket(5, 10), basket(4, 10), basket(9, 9), basket(0, 10), basket(10, 10, 89)], [10, 0, 0, 0, 0]);
  const markets = Array.from({ length: 20 }, (_, i) => `KRW-FAKE${i}`), two = new Map(markets.map((m, i) => [m, new Map([[day, 100 + i], [day - DAY, 100]])])), input = { markets, closes: two, completeThroughDayMs: day, nowMs: day + DAY, capitalRaw: 70n };
  const r = s.rankingSignals("REVERSAL_1D", input, null); assert.deepEqual(chosen(r.signals), markets.slice(0, 7)); assert.equal(r.signals.get("KRW-FAKE0").targetRaw, 10n); const kept = s.rankingSignals("REVERSAL_1D", input, day - 4 * DAY); assert.equal(kept.chosenDayMs, day - 4 * DAY); assert.ok([...kept.signals.values()].every((x) => x.action === "HOLD" && x.signalAtMs === day + DAY)); assert.equal(s.rankingSignals("REVERSAL_1D", input, day - 5 * DAY).chosenDayMs, day);
});

test("a close that is no price is no close: 0, below 0, not a number or without end never leads to a buy", () => {
  const day = T0 + 120 * DAY, markets = Array.from({ length: 24 }, (_, i) => `KRW-FAKE${i}`), t = T0 + 9 * DAY;
  for (const bad of [0, -1, NaN, Infinity, -Infinity]) {
    for (const reading of ["Q90", "Q80"]) for (const [first, last] of [[bad, 100], [100, bad], [bad, bad]]) assert.equal(s.ret48Signal(new Map([[t - 48 * H, first], [t, last]]), t + H, reading).action, "WAIT", `${bad} ${first} ${last}`);
    const input = (at) => ({ markets, closes: new Map(markets.map((m, i) => [m, new Map(Array.from({ length: 90 }, (_, k) => [day - k * DAY, i === 0 && k === at ? bad : 100 + i + (k % 2)]))])), completeThroughDayMs: day, nowMs: day + DAY, capitalRaw: 70n });
    for (const [rule, ats] of [["LOW_VOLATILITY_20D", [0, 7, 20]], ["REVERSAL_28D", [0, 28]], ["REVERSAL_1D", [0, 1]]]) for (const at of ats) { const picked = chosen(s.rankingSignals(rule, input(at), null).signals); assert.ok(picked.length > 0 && !picked.includes("KRW-FAKE0"), `${rule} ${bad} ${at}`); }
    for (const at of [0, 45, 89]) assert.ok(!chosen(s.breadthSignals(input(at), new Set())).includes("KRW-FAKE0"), `breadth ${bad} ${at}`);
  }
});
