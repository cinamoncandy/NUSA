"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const s = require("../scripts/offline-ret48-delay-gap-risk.js"), { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const H = 3_600_000, T = Date.UTC(2001, 0, 1);
const flat = (n, f = () => 100) => new Map(Array.from({ length: n }, (_, k) => [T + k * H, f(k)]));
const walk = (seed, n = 3_000) => { const r = mulberry32(seed); let p = 100; return flat(n, () => (p *= 1 + (r() + r() + r() - 1.5) * 0.02)); };
const all = (f) => new Map(s.MARKETS.map((m, i) => [m, f(i)]));

const row = (start, close) => [start, 1, 1, 1, close, 1];
test("a row closes one hour after its start; uneven, repeated, empty and later rows stop the run, and the real file reads", () => {
  assert.deepEqual([...s.closesOf([row(T, 5)])], [[T + H, 5]]); assert.throws(() => s.closesOf([row(T + 1, 5)]), /NOT_A_FULL_HOUR/);
  assert.throws(() => s.closesOf([row(T, 5), row(T, 6)]), /HOUR_REPEATED/); assert.throws(() => s.closesOf([row(T, 0)]), /CLOSE_INVALID/); assert.throws(() => s.closesOf([row(Date.parse("2026-12-11T00:00:00Z"), 5)]), /AFTER_ALLOWED_SPAN/);
  assert.deepEqual([...s.load()].map(([m, c]) => [m, c.size]), [["KRW-BTC", 15_217], ["KRW-ETH", 15_216], ["KRW-SOL", 15_215]]);
});

test("delay: a known path gives the known change, and a trade without the later price is counted", () => {
  // Bought at hour 1 for 100; the price is 110 from hour 2 on and 121 from hour 26 on.
  const series = all(() => flat(40, (k) => (k < 2 ? 100 : k < 26 ? 110 : 121))), trade = [{ market: s.MARKETS[0], t: T, gross: 0.1 }], row = (o, e, x) => o.find((r) => r.extraHours === e && r.exit === x);
  const out = s.delay(series, trade); assert.equal(row(out, 1, "SAME_EXIT_TIME").meanChangeBp, -1000); assert.equal(row(out, 1, "FULL_24H").meanChangeBp, 0); assert.equal(row(out, 3, "SAME_EXIT_TIME").worseShare, 100);
  series.get(s.MARKETS[0]).delete(T + 3 * H); assert.equal(row(s.delay(series, [...trade, { market: s.MARKETS[1], t: T, gross: 0.1 }]), 2, "FULL_24H").unpriced, 1);
});

test("gaps: the wanted share is removed, in runs where asked, and no gap changes nothing", () => {
  const closes = walk(1); for (const [share, run] of [[0.01, 1], [0.1, 1], [0.03, 6]]) assert.equal(closes.size - s.mask(closes, { share, run }, mulberry32(1)).size, Math.round(share * closes.size));
  const left = new Set(s.mask(closes, { share: 0.03, run: 6 }, mulberry32(1)).keys()); let holes = 0, hole = false; for (const t of closes.keys()) { if (!left.has(t) && !hole) holes += 1; hole = !left.has(t); } assert.ok(holes <= 16, `${holes} holes`);
  const series = all((i) => walk(i + 1)), from = T + 72 * H, to = T + 2_999 * H, base = s.tradesOf(series, s.RULES[1], from, to); assert.ok(base.trades.length > 50);
  const out = s.gaps(series, s.RULES[1], from, to, base, 12); assert.ok(out[0].sameTradeShare > out[1].sameTradeShare && out[1].sameTradeShare > out[2].sameTradeShare && out[2].unresolvedPerRun > out[0].unresolvedPerRun);
});

test("concentration: three markets moving as one count as one, independent ones as three", () => {
  const from = T + 72 * H, to = T + 2_999 * H, get = (f) => s.concentration(s.tradesOf(all(f), s.RULES[1], from, to).trades, from, to), same = get(() => walk(1)), apart = get((i) => walk(i + 1));
  assert.ok(Math.abs(same.independentTrades / same.trades - 1 / 3) < 0.15, JSON.stringify(same)); assert.equal(same.correlationOfPairsWithin12h, 1); assert.deepEqual(same.hoursShareByMarketsHeld.slice(1, 3), [0, 0]);
  assert.ok(apart.independentTrades / apart.trades > 0.7 && apart.correlationOfPairsWithin12h < 0.4, JSON.stringify(apart));
});

test("cost and the lowest point of a hold are plain arithmetic", () => {
  const trades = s.MARKETS.flatMap((market) => Array.from({ length: 10 }, (_, k) => ({ market, t: T + k * 24 * H, gross: 0 })));
  const c = s.cost(trades, T, T + 365.25 * 24 * H); assert.deepEqual([c.tradesPerMarketAndYear, c.yearlyDragPercent["30bp"]], [10, 3]);
  const a = s.adverse(all(() => flat(60, (k) => (k === 10 ? 80 : 100))), [{ market: s.MARKETS[0], t: T, gross: 0 }], T, T + 59 * H); assert.equal(a.lowestDuringHoldPercent.lowest, -20); assert.equal(a.next24hWhenAllThreeHeldPercent, null);
});

test("the output never carries a level of return, an excess, a p-value or a verdict", () => {
  const text = JSON.stringify(s.study(all((i) => walk(i + 1)), 4)); assert.doesNotMatch(text, /meanNet|meanGross|excess|pValue|"p"|PASS|FAIL|verdict/i);
});

test("the last allowed close is the one of 2026-10-13T00:00Z, and one hour more stops the run", () => {
  const last = Date.parse("2026-10-12T23:00:00Z"); assert.equal(s.closesOf([row(last, 5)]).size, 1); assert.throws(() => s.closesOf([row(last + H, 5)]), /AFTER_ALLOWED_SPAN/);
});

test("each rule has its own limit: a rise between the two limits is a trade of Q80 only", () => {
  const get = (rise) => s.RULES.map((rule) => [rule.id, s.tradesOf(all(() => flat(200, (k) => (k < 100 ? 100 : 100 * (1 + rise)))), rule, T + 72 * H, T + 199 * H).trades.length > 0]);
  assert.deepEqual(get(0.05), [["RET48_HIGH_Q90_H24", false], ["RET48_HIGH_Q80_H24", true]]); assert.deepEqual(get(0.07).map((x) => x[1]), [true, true]); assert.deepEqual(get(0.03).map((x) => x[1]), [false, false]);
});

test("gaps: shift, skipped attempts and shares are those of the same masks counted here", () => {
  const series = all((i) => walk(i + 1)), from = T + 72 * H, to = T + 2_999 * H, rule = s.RULES[1], base = s.tradesOf(series, rule, from, to), gross = (r) => r.trades.reduce((a, t) => a + t.gross, 0) / r.trades.length, r1 = (v) => Math.round(v * 10) / 10;
  const all4 = s.gaps(series, rule, from, to, base, 5); [["RANDOM_1", 0.01, 1], ["RANDOM_3", 0.03, 1], ["RANDOM_10", 0.1, 1], ["OUTAGE_6H_3", 0.03, 6]].forEach(([id, share, run], n) => { const out = all4[n], rand = mulberry32(20270101), runs = Array.from({ length: 5 }, () => s.tradesOf(new Map([...series].map(([m, c]) => [m, s.mask(c, { share, run }, rand)])), rule, from, to));
  const moved = runs.map((r) => (gross(r) - gross(base)) * 1e4), middle = moved.reduce((a, b) => a + b, 0) / 5; assert.ok(Math.abs(middle) > 0);
  assert.equal(out.id, id); assert.equal(out.largestShiftBp, r1(Math.max(...moved.map(Math.abs)))); assert.equal(out.meanShiftSdBp, r1(Math.sqrt(moved.reduce((a, v) => a + (v - middle) ** 2, 0) / 4))); assert.equal(out.unresolvedPerRun, r1(runs.reduce((a, r) => a + r.unresolved, 0) / 5));
  assert.equal(out.tradeCountChange, Math.round((runs.reduce((a, r) => a + r.trades.length / base.trades.length, 0) / 5 - 1) * 1e4) / 100); });
});

test("a skipped attempt is one whose entry or exit is missing, and it is counted again for every later hour", () => {
  const series = (missing) => new Map([["KRW-BTC", new Map([...flat(200, (k) => (k < 100 ? 100 : 110))].filter(([t]) => !missing.includes((t - T) / H)))]]), get = (missing) => { const r = s.tradesOf(series(missing), s.RULES[0], T + 72 * H, T + 199 * H); return [r.unresolved, (r.trades[0].t - T) / H]; };
  assert.deepEqual(get([]), [0, 100]); assert.deepEqual(get([101]), [1, 102]); assert.deepEqual(get([125]), [1, 101]); assert.deepEqual(get([125, 126]), [2, 102]);
});

test("standard error: trades of seven days are one group, and a year of holds is a share of the year", () => {
  const week = 168 * H, at = (k, v) => ({ t: k, v }), base = Math.ceil(T / week) * week;
  assert.equal(s.clusterSe([at(base, 1), at(base + week - H, -1)]), null); assert.ok(Math.abs(s.clusterSe([at(base, 1), at(base + 6 * 24 * H, 1), at(base + week, -1), at(base + week + H, -1)]) - 1) < 1e-12);
  const trades = s.MARKETS.flatMap((market) => Array.from({ length: 10 }, (_, k) => ({ market, t: T + k * 24 * H, gross: 0 }))); assert.equal(s.cost(trades, T, T + 365.25 * 24 * H).timeInMarketShare, 2.74);
});

test("the two halves meet at 2026-02-04T03:00Z, and the output holds these fields and no other", () => {
  const middle = Date.parse("2026-02-04T03:00:00Z"), start = middle - 1_500 * H, series = all((i) => new Map([...walk(i + 1)].map(([t, c]) => [t - T + start, c]))), out = s.study(series, 2), rule = out.rules.RET48_HIGH_Q80_H24, trades = s.tradesOf(series, s.RULES[1], start + 72 * H, start + 2_999 * H).trades;
  const early = trades.filter((t) => t.t < middle).length; assert.ok(early > 10 && trades.length - early > 10); assert.deepEqual([rule.D_concentration.trades, rule.D_concentration_early.trades, rule.D_concentration_late.trades], [trades.length, early, trades.length - early]); assert.equal(rule.A_delay_early[0].n + rule.A_delay_late[0].n, rule.A_delay[0].n);
  const delay = ["exit", "extraHours", "meanChangeBp", "n", "standardErrorBp", "unpriced", "worseShare"], held = ["correlationOfPairsWithin12h", "hoursShareByMarketsHeld", "independentTrades", "overlappingPairs", "trades", "varianceRatio"], tail = ["lowest", "n", "q1", "q5"], keys = (o) => Object.keys(o).sort();
  assert.deepEqual(keys(out), ["markets", "rules", "span"]); assert.deepEqual(keys(out.rules), ["RET48_HIGH_Q80_H24", "RET48_HIGH_Q90_H24"]);
  for (const r of Object.values(out.rules)) {
    assert.deepEqual(keys(r), ["A_delay", "A_delay_early", "A_delay_late", "B_gaps", "C_cost", "D_concentration", "D_concentration_early", "D_concentration_late", "E_adverse", "unresolvedInTheData"]);
    for (const part of ["A_delay", "A_delay_early", "A_delay_late"]) { assert.equal(r[part].length, 6); for (const x of r[part]) assert.deepEqual(keys(x), delay); } assert.equal(r.B_gaps.length, 4); for (const x of r.B_gaps) assert.deepEqual(keys(x), ["id", "largestShiftBp", "meanShiftSdBp", "sameTradeShare", "tradeCountChange", "unresolvedPerRun"]);
    assert.deepEqual(keys(r.C_cost), ["timeInMarketShare", "tradesPerMarketAndYear", "yearlyDragPercent"]); for (const part of ["D_concentration", "D_concentration_early", "D_concentration_late"]) assert.deepEqual(keys(r[part]), held); assert.deepEqual(keys(r.E_adverse), ["lowestDuringHoldPercent", "next24hWhenAllThreeHeldPercent"]); assert.deepEqual(keys(r.E_adverse.lowestDuringHoldPercent), tail);
  }
});

test("the lowest point ends with the hold, the joint loss looks 24 hours ahead, and the shares are the 5th and the 1st of a hundred", () => {
  const one = [{ market: s.MARKETS[0], t: T, gross: 0 }], low = (at) => s.adverse(all(() => flat(60, (k) => (k === at ? 80 : 100))), one, T, T + 59 * H).lowestDuringHoldPercent.lowest; assert.deepEqual([low(1), low(2), low(25), low(26)], [0, -20, -20, 0]);
  const joint = s.adverse(all(() => flat(80, (k) => (k < 20 ? 100 : 90))), s.MARKETS.map((market) => ({ market, t: T, gross: 0 })), T, T + 79 * H).next24hWhenAllThreeHeldPercent; assert.deepEqual([joint.n, joint.lowest, joint.q5], [24, -10, -10]);
  // Hours 1 to 24 are held, and the price 24 hours later is 0.5% lower for each: the worst of them is 12%, the second worst 11.5%.
  const steps = s.adverse(all(() => flat(80, (k) => (k < 25 ? 100 : 100 - (k - 24) * 0.5))), s.MARKETS.map((market) => ({ market, t: T, gross: 0 })), T, T + 79 * H).next24hWhenAllThreeHeldPercent; assert.deepEqual([steps.n, steps.lowest, steps.q1, steps.q5], [24, -12, -12, -11.5]);
});

test("no trade is begun that the data cannot end, and the independent trades are never more than the trades", () => {
  const rising = all(() => flat(300, (k) => 100 * 1.002 ** k)), r = s.tradesOf(rising, s.RULES[0], T + 72 * H, T + 299 * H); assert.equal(r.unresolved, 0); assert.ok(r.trades.length > 0 && r.trades.every((t) => t.t + 25 * H <= T + 299 * H));
  const trades = s.MARKETS.flatMap((market, i) => Array.from({ length: 40 }, (_, k) => ({ market, t: T + k * 48 * H + i * H, gross: k % 2 ? 0.01 : -0.01 }))).sort((a, b) => a.t - b.t), c = s.concentration(trades, T, T + 2_000 * H); assert.ok(c.varianceRatio < 1); assert.equal(c.independentTrades, 120);
});

test("the script gives the committed results on the committed data, all of them but the 200 random masks", () => {
  const committed = require("../docs/research-data/ret48-delay-gap-risk-2027-01-01.json"), now = JSON.parse(JSON.stringify(s.study(s.load(), 2))), rest = (o) => ({ ...o, rules: Object.fromEntries(Object.entries(o.rules).map(([id, { B_gaps: _, ...r }]) => [id, r])) });
  assert.deepEqual(rest(now), rest(committed));
});
