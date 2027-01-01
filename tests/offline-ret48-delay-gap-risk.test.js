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
