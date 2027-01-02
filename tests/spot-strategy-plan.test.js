"use strict";
// Invented prices only.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const S = x.SPOT_SCALE, krw = (n) => BigInt(n) * S, NOW = 1_800_000_000_000, DAY = 86_400_000, AAA = "KRW-AAA", BBB = "KRW-BBB";
const HOLD = { action: "HOLD", stopWatched: true }, EXIT = { action: "EXIT", reason: "STOP_REACHED" }, UNKNOWN = { action: "UNKNOWN", reason: "QUOTE_MISSING" };
const context = (market, bid = 100, o = {}, now = NOW) => ({ rules: { market, tickBands: [{ minPriceRaw: 0n, tickRaw: S }], quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: krw(1_000_000), feePpm: 500n, observedAtMs: now, ...o.rules }, state: { market, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: now, ...o.state },
  quote: { market, bidRaw: krw(bid), askRaw: krw(bid + 1), observedAtMs: now, ...o.quote }, policy: { maxRulesAgeMs: DAY, maxMarketStateAgeMs: DAY, maxQuoteAgeMs: 5_000, blockingCautions: [] }, nowMs: now });
const slice = (strategyId, held, target, o = {}) => ({ strategyId, market: AAA, heldRaw: krw(held), exit: HOLD, targetRaw: target === null ? null : krw(target), stopPriceRaw: krw(90), latestExitAtMs: NOW + DAY, ...o });
const market = (held, o = {}) => ({ market: AAA, positionRaw: krw(held), orderInFlight: false, maxHoldingRaw: krw(1_000_000), context: context(o.market ?? AAA), ...o });
const plan = (slices, markets, o = {}) => x.planSpotStrategies({ nowMs: NOW, slices, markets: Array.isArray(markets) ? markets : [markets], freeCashRaw: krw(1_000_000), toleranceRaw: krw(1_000), maxSlippageBps: 100n, maxOrders: 9, ...o });
const say = (r) => r.slices.map((s) => (s.status === "PLANNED" ? `${r.plan.legs[s.leg].status} ${r.plan.legs[s.leg].side}` : [s.status, s.reason].filter(Boolean).join(" "))), sold = (r, i = 0) => r.plan.orders[i].feasible.order.quantityRaw;

test("why targets are not added: the stop of one strategy disappears in the amount of another", () => {
  const tolerance = { toleranceRaw: krw(20_000) };
  const merged = x.planSpotRebalance({ freeCashRaw: 0n, legs: [{ market: AAA, targetRaw: krw(500_000), positionRaw: krw(5_150), stopPriceRaw: krw(90), latestExitAtMs: NOW + DAY, context: context(AAA) }], maxSlippageBps: 0n, maxOrders: 9, ...tolerance });
  assert.equal(merged.complete, true, "the planner alone sees nothing to do");
  const r = plan([slice("A", 150, 15_000, { exit: EXIT }), slice("B", 5_000, 500_000)], market(5_150), tolerance);
  assert.deepEqual(say(r), ["ORDER SELL", "NOTHING"]); assert.equal(sold(r), krw(150)); assert.deepEqual(r.legs, [{ market: AAA, strategyIds: ["A"], saleRaw: krw(150) }]); assert.equal(r.complete, false);
});

test("one order a market: what must be sold, then a cut, then the first buy that is possible", () => {
  assert.deepEqual(say(plan([slice("A", 0, 50_000), slice("B", 200, 20_000, { exit: EXIT })], market(200))), ["WAITING SALE_FIRST", "ORDER SELL"], "no buy against a sale, whoever comes first");
  assert.deepEqual(say(plan([slice("A", 200, 0, { exit: EXIT }), slice("B", 300, null, { exit: EXIT }), slice("C", 1_000, null)], market(1_500))), ["ORDER SELL", "ORDER SELL", "NOTHING"]);
  assert.equal(sold(plan([slice("A", 200, 0, { exit: EXIT }), slice("B", 300, null, { exit: EXIT }), slice("C", 1_000, null)], market(1_500))), krw(500), "two stops go in one order");
  assert.deepEqual(say(plan([slice("A", 0, 50_000), slice("B", 1_000, 60_000)], market(1_000))), ["WAITING SALE_FIRST", "ORDER SELL"]); assert.equal(sold(plan([slice("B", 1_000, 60_000)], market(1_000))), krw(400));
  assert.deepEqual(say(plan([slice("A", 1_000, 50_000, { exit: EXIT }), slice("B", 1_000, 60_000)], market(2_000))), ["ORDER SELL", "WAITING SALE_FIRST"], "a stop comes before a cut");
  assert.deepEqual(say(plan([slice("A", 0, 50_000), slice("B", 0, 60_000)], market(0))), ["ORDER BUY", "WAITING OTHER_STRATEGY_FIRST"]); assert.deepEqual(say(plan([slice("B", 0, 60_000), slice("A", 0, 50_000)], market(0))), ["ORDER BUY", "WAITING OTHER_STRATEGY_FIRST"], "the order given decides");
  assert.deepEqual(say(plan([slice("A", 0, 50_000, { stopPriceRaw: krw(100) }), slice("B", 0, 60_000)], market(0))), ["BLOCKED STOP_ALREADY_REACHED", "ORDER BUY"]); assert.deepEqual(say(plan([slice("A", 0, 50_000, { stopPriceRaw: null }), slice("B", 500, 50_000)], market(500))), ["BLOCKED STOP_MISSING", "NOTHING"]);
  assert.deepEqual(say(plan([slice("A", 0, 5_200), slice("B", 5_000, 500_000)], market(5_000))), ["BLOCKED UNSELLABLE_AT_STOP", "NOTHING"], "a part too small to be sold alone is not bought, however much another strategy holds");
});

test("a target of null leaves a part as it is; 0 sells it", () => {
  const done = plan([slice("A", 500, null)], market(500)); assert.deepEqual(say(done), ["NOTHING"]); assert.equal(done.complete, true); assert.deepEqual(say(plan([slice("A", 500, 0), slice("B", 500, null)], market(1_000))), ["ORDER SELL", "NOTHING"]);
  assert.deepEqual(say(plan([slice("A", 0, null, { exit: { action: "FLAT" } })], market(0))), ["NOTHING"]); assert.deepEqual(say(plan([slice("A", 0, 50_000, { exit: { action: "FLAT" } })], market(0))), ["ORDER BUY"]); assert.deepEqual(say(plan([slice("A", 0, 50_000, { exit: EXIT })], market(0))), ["NOTHING"], "no new buy while a sale is remembered");
  // A strategy without a stop can be cut and sold, but never bought. Its other troubles keep their own names.
  const free = (held, target, o) => plan([slice("A", held, target, { stopPriceRaw: null })], market(held, o)), cut = free(1_000, 60_000); assert.deepEqual(say(cut), ["ORDER SELL"]); assert.equal(cut.legs[0].saleRaw, null); assert.deepEqual(say(free(1_000, 0)), ["ORDER SELL"]);
  assert.deepEqual(say(free(1_000, 60_000, { context: context(AAA, 100, { quote: { observedAtMs: NOW - 5_001 } }) })), ["BLOCKED QUOTE_STALE"]);
});

test("too much for one order is sold in parts, and a rest too small to sell stops nobody else", () => {
  const r = plan([slice("A", 6_000, null, { exit: EXIT }), slice("B", 3_000, null, { exit: EXIT }), slice("C", 4_000, null, { exit: EXIT })], market(13_000)); assert.deepEqual(say(r), ["ORDER SELL", "ORDER SELL", "ORDER SELL"]); assert.equal(sold(r), krw(10_000)); assert.deepEqual(r.legs, [{ market: AAA, strategyIds: ["A", "B", "C"], saleRaw: krw(10_000) }]);
  assert.deepEqual(say(plan([slice("A", 10, null, { exit: EXIT }), slice("B", 0, 50_000)], market(10))), ["BLOCKED BELOW_MINIMUM_TOTAL", "ORDER BUY"]);
  const swept = plan([slice("A", 10, null, { exit: EXIT }), slice("B", 500, null, { exit: EXIT })], market(510)); assert.deepEqual(say(swept), ["ORDER SELL", "ORDER SELL"]); assert.equal(sold(swept), krw(510), "the small rest goes with the next sale");
  assert.deepEqual(say(plan([slice("A", 11_000, null, { exit: EXIT }), slice("B", 0, 50_000)], market(11_000))), ["ORDER SELL", "WAITING SALE_FIRST"]);
});

test("a part that cannot be sold never holds back the stop of another", () => {
  const out = (id, held) => slice(id, held, null, { exit: EXIT }), large = plan([out("A", 11_000), out("B", 3_000)], market(14_000)); assert.deepEqual(say(large), ["ORDER SELL", "WAITING OTHER_STRATEGY_FIRST"]); assert.equal(sold(large), krw(10_000));
  const small = plan([out("A", 10), out("B", 10_000), slice("C", 0, 50_000)], market(10_010)); assert.deepEqual(say(small), ["ORDER SELL", "ORDER SELL", "WAITING SALE_FIRST"]); assert.equal(sold(small), krw(9_955), "the small part is not left behind, and hardly anything of the large one waits");
  const less = plan([out("A", 6_000), out("B", 6_000)], market(11_000)); assert.deepEqual(say(less), ["ORDER SELL", "ORDER SELL"]); assert.equal(sold(less), krw(10_000), "both have to go, so it does not matter whose coins are left");
  const random = mulberry32(3); for (let run = 0; run < 2_000; run += 1) {
    let parts = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, i) => out(`S${i}`, [10, 30, 49, 50, 800, 3_000, 9_990, 10_000, 10_001, 14_000][Math.floor(random() * 10)])); const rounds = 2 * parts.length; // a part too large takes two
    for (let round = 0; round < rounds; round += 1) { const all = parts.reduce((n, p) => n + p.heldRaw, 0n), r = plan(parts, market(0, { positionRaw: all })); if (r.plan.orders.length === 0) break; const ids = r.legs[0].strategyIds, mine = x.shareSpotSale(sold(r), 0n, parts.filter((p) => ids.includes(p.strategyId))); parts = parts.map((p) => ({ ...p, heldRaw: p.heldRaw - (mine.find((m) => m.strategyId === p.strategyId)?.soldRaw ?? 0n) })).filter((p) => p.heldRaw > 0n); }
    for (const p of parts) assert.ok(p.heldRaw < krw(50), `a part that can be sold was left: ${p.heldRaw / S}`);
  }
});

test("when the parts are not what the venue says, nothing is bought and no other part is touched", () => {
  const two = (position, o) => plan([slice("A", 1_000, null, { exit: EXIT }), slice("B", 1_000, 200_000)], market(position, o));
  const less = two(1_400); assert.deepEqual(say(less), ["ORDER SELL", "WAITING SALE_FIRST"]); assert.equal(sold(less), krw(400)); assert.deepEqual(less.differences, [{ market: AAA, differenceRaw: -krw(600) }]);
  assert.deepEqual(say(two(1_000)), ["BLOCKED PARTS_DIFFER", "BLOCKED PARTS_DIFFER"], "sold already but not booked: the same stop must not sell the part of B"); assert.deepEqual(say(two(500)), ["BLOCKED PARTS_DIFFER", "BLOCKED PARTS_DIFFER"]);
  const more = two(2_500); assert.deepEqual(say(more), ["ORDER SELL", "WAITING SALE_FIRST"]); assert.equal(sold(more), krw(1_000)); assert.equal(sold(plan([slice("A", 1_000, null, { exit: EXIT })], market(900))), krw(900), "alone: everything there is");
  assert.deepEqual(say(plan([slice("A", 0, 50_000), slice("B", 1_000, 50_000)], market(1_001))), ["BLOCKED PARTS_DIFFER", "BLOCKED PARTS_DIFFER"]); const nobody = plan([], market(5)); assert.equal(nobody.complete, false); assert.deepEqual(nobody.differences, [{ market: AAA, differenceRaw: krw(5) }]);
});

test("unknown facts stop buys, never a certain sale; an order in flight stops both", () => {
  const three = (o) => plan([slice("A", 1_000, null, { exit: EXIT }), slice("B", 1_000, null, { exit: UNKNOWN }), slice("C", 0, 50_000)], market(2_000, o));
  assert.deepEqual(say(three()), ["ORDER SELL", "BLOCKED EXIT_UNKNOWN", "WAITING SALE_FIRST"]); for (const orderInFlight of [true, null]) { const r = three({ orderInFlight }); assert.deepEqual(say(r), Array(3).fill("WAITING ORDER_IN_FLIGHT")); assert.equal(r.plan.orders.length, 0); }
  assert.deepEqual(say(plan([slice("B", 1_000, 500_000, { exit: UNKNOWN }), slice("C", 0, 50_000)], market(1_000))), ["BLOCKED EXIT_UNKNOWN", "BLOCKED EXIT_UNKNOWN"]); assert.deepEqual(say(three({ context: null })), ["BLOCKED MARKET_FACTS_MISSING", "BLOCKED EXIT_UNKNOWN", "BLOCKED MARKET_FACTS_MISSING"]);
  assert.deepEqual(say(three({ context: context(AAA, 100, { quote: { observedAtMs: NOW - 5_001 } }) })), ["BLOCKED QUOTE_STALE", "BLOCKED EXIT_UNKNOWN", "BLOCKED QUOTE_STALE"]);
});

test("all strategies together stay within the limit of a market", () => {
  const at = (limit) => say(plan([slice("A", 1_000, null), slice("B", 0, 50_000)], market(1_000, { maxHoldingRaw: limit }))), spent = plan([slice("B", 0, 50_000)], market(0)).plan.orders[0].feasible.totalRaw;
  assert.deepEqual(at(krw(100_000) + spent), ["NOTHING", "ORDER BUY"]); assert.deepEqual(at(krw(100_000) + spent - 1n), ["NOTHING", "BLOCKED HOLDING_LIMIT"]); assert.deepEqual(say(plan([slice("A", 1_000, null, { exit: EXIT })], market(1_000, { maxHoldingRaw: 0n }))), ["ORDER SELL"]);
});

test("over several markets: stops use the orders first, then the priority of the strategies", () => {
  const b = (held) => market(held, { market: BBB }), list = [slice("A", 1_000, 50_000), slice("B", 1_000, null, { market: BBB, exit: EXIT })];
  assert.deepEqual(say(plan(list, [market(1_000), b(1_000)], { maxOrders: 1 })), ["WAITING SELL", "ORDER SELL"]);
  assert.deepEqual(say(plan([slice("A", 0, 60_000, { market: BBB }), slice("A", 0, 60_000)], [market(0), b(0)], { freeCashRaw: krw(70_000) })), ["ORDER BUY", "WAITING BUY"], "the order of the slices, not of the markets");
});

test("who sold what", () => {
  const parts = [{ strategyId: "A", heldRaw: 5n }, { strategyId: "B", heldRaw: 7n }], share = (n) => x.shareSpotSale(n, 0n, parts).map((p) => p.soldRaw); assert.deepEqual([0n, 3n, 5n, 6n, 12n].map(share), [[0n, 0n], [3n, 0n], [5n, 0n], [5n, 1n], [5n, 7n]]);
  assert.throws(() => share(13n), /SALE_ABOVE_PARTS/); for (const bad of [[-1n, 0n, parts], [1, 0n, parts], [1n, -1n, parts], [1n, 1, parts], [0n, 1n, parts], [1n, 0n, null], [1n, 0n, [null]], [1n, 0n, [{ strategyId: "", heldRaw: 1n }]], [1n, 0n, [parts[0], parts[0]]], [1n, 0n, [{ strategyId: "A", heldRaw: 1 }]]]) assert.throws(() => x.shareSpotSale(...bad), /SALE_INVALID/);
});

test("the money of a shared sale is split by quantity and nothing of it is lost", () => {
  const parts = [3n, 1n, 7n].map((heldRaw, i) => ({ strategyId: `S${i}`, heldRaw })), got = (sold, money) => x.shareSpotSale(sold, money, parts).map((p) => p.receivedRaw); assert.deepEqual(got(11n, 110n), [30n, 10n, 70n]); assert.deepEqual(got(11n, 100n), [27n, 9n, 64n]); assert.deepEqual(got(3n, 50n), [50n, 0n, 0n]); assert.deepEqual(got(0n, 0n), [0n, 0n, 0n]);
});

test("a strategy that answers nonsense is blocked alone and named; the stop of another still goes", () => {
  const with_ = (o) => plan([slice("A", 1_000, 0, { exit: EXIT }), slice("B", 1_000, 50_000, o), slice("C", 500, 90_000, { market: BBB })], [market(2_000), market(500, { market: BBB })]);
  for (const targetRaw of [undefined, 5, -1n, NaN, "5", {}]) assert.deepEqual(say(with_({ targetRaw })), ["ORDER SELL", "BLOCKED INVALID_INPUT", "ORDER BUY"]); for (const exit of [null, undefined, 5, {}, { action: "SELL" }, { action: "FLAT" }]) assert.deepEqual(say(with_({ exit })), ["ORDER SELL", "BLOCKED EXIT_UNKNOWN", "ORDER BUY"]);
  for (const o of [{ stopPriceRaw: 5 }, { latestExitAtMs: "x" }]) assert.deepEqual(say(with_({ ...o, targetRaw: krw(200_000) })), ["ORDER SELL", "BLOCKED INVALID_INPUT", "ORDER BUY"]); assert.deepEqual(say(with_({ exit: EXIT, targetRaw: "x" })), ["ORDER SELL", "ORDER SELL", "ORDER BUY"], "a sale does not look at the target");
});

test("a holding too large for one order is sold in pieces, and no small rest is left", () => {
  const out = (id, held) => slice(id, held, null, { exit: EXIT }), r = plan([out("A", 35_000)], market(35_000)); assert.deepEqual(say(r), ["ORDER SELL"]); assert.equal(sold(r), krw(10_000)); assert.deepEqual(r.legs, [{ market: AAA, strategyIds: ["A"], saleRaw: krw(10_000) }]); assert.equal(r.complete, false);
  assert.equal(sold(plan([out("A", 10_001)], market(10_001))), krw(9_946), "not 10,000 and a rest of 1, nor half of it"); assert.equal(sold(plan([out("A", 20_000)], market(20_000))), krw(10_000)); assert.equal(sold(plan([out("A", 10_000)], market(10_000))), krw(10_000));
  assert.deepEqual(say(plan([out("A", 30_000), out("B", 200)], market(30_200))), ["ORDER SELL", "WAITING OTHER_STRATEGY_FIRST"], "what has to go is one sale, from the first part on");
  const hold = slice("H", 5_000, null), less = plan([out("A", 30_000), hold], market(20_000)); assert.equal(sold(less), krw(10_000)); const near = plan([out("A", 30_000), hold], market(8_000)); assert.equal(sold(near), krw(3_000), "what another part claims stays"); assert.deepEqual(say(plan([out("A", 30_000), hold], market(5_000))), ["BLOCKED PARTS_DIFFER", "NOTHING"]);
  assert.deepEqual(say(plan([out("A", 200)], market(200, { context: context(AAA, 100, { rules: { maxTotalRaw: krw(9_000), minTotalRaw: krw(5_100) } }) }))), ["ORDER SELL"]); const tight = plan([out("A", 100)], market(100, { context: context(AAA, 100, { rules: { maxTotalRaw: krw(9_000), minTotalRaw: krw(5_100) } }) })); assert.deepEqual(say(tight), ["ORDER SELL"]); assert.equal(sold(tight), krw(90), "half is too small to be sold, so as much as one order takes");
});

test("without a known tick a stop and a cut still go, and nothing is bought", () => {
  for (const [rules, why] of [[{ tickBands: [] }, "TICK_UNKNOWN"], [{ currentTickRaw: krw(5) }, "TICK_RULE_CONFLICT"]]) { const facts = { context: context(AAA, 100, { rules }) };
    assert.deepEqual(say(plan([slice("A", 1_000, null, { exit: EXIT }), slice("B", 0, 50_000)], market(1_000, facts))), ["ORDER SELL", `BLOCKED ${why}`]); assert.deepEqual(say(plan([slice("B", 0, 50_000)], market(0, facts))), [`BLOCKED ${why}`]);
    const cut = plan([slice("A", 1_000, 60_000)], market(1_000, facts)); assert.deepEqual(say(cut), ["ORDER SELL"]); assert.equal(sold(cut), krw(400)); }
});

test("a cut too large for one order goes in pieces down to its target", () => {
  const cut = (held, target, o) => plan([slice("A", held, target)], market(held, o)), first = cut(50_000, 1_000_000); assert.deepEqual(say(first), ["ORDER SELL"]); assert.equal(sold(first), krw(10_000)); assert.equal(first.legs[0].saleRaw, null);
  assert.equal(sold(cut(30_000, 1_000_000)), krw(10_000)); assert.equal(sold(cut(20_030, 1_000_000)), krw(9_975)); assert.equal(sold(cut(20_000, 1_000_000)), krw(10_000)); assert.equal(sold(cut(10_030, 0)), krw(9_975), "a target of 0 leaves no rest either");
  assert.deepEqual(say(plan([slice("A", 0, 1_500_000)], market(0, { maxHoldingRaw: krw(9_000_000) }), { freeCashRaw: krw(9_000_000) })), ["BLOCKED ABOVE_MAXIMUM_TOTAL"], "a buy is never split");
  const tight = { context: context(AAA, 100, { rules: { maxTotalRaw: krw(9_000), minTotalRaw: krw(5_100) } }) }; assert.deepEqual(say(plan([slice("A", 100, null, { exit: EXIT }), slice("B", 0, 6_000)], market(100, tight))), ["ORDER SELL", "WAITING SALE_FIRST"]); assert.equal(sold(cut(100, 0, tight)), krw(90)); assert.equal(sold(cut(160, 6_000, tight)), krw(90)); assert.deepEqual(say(plan([slice("B", 0, 6_000)], market(0, tight))), ["ORDER BUY"]);
  const random = mulberry32(8); for (let run = 0; run < 1_500; run += 1) {
    const few = run % 3 === 0, cap = krw(few ? 5_100 + Math.floor(random() * 5_000) : 1_000_000), ctx = context(AAA, 1 + Math.floor(random() * (few ? 500 : 5_000)), { rules: { maxTotalRaw: cap, quantityStepRaw: [1n, 10_000n][run % 2] } }), bid = ctx.quote.bidRaw, value = (q) => (q * bid) / S, target = [0n, krw(5_000 + Math.floor(random() * 3_000_000))][Math.floor(random() * 2)]; let held = ((target + krw(Math.floor(random() * (few ? 60_000 : 9_000_000)))) * S) / bid, round = 0;
    for (; ; round += 1) { const r = plan([{ ...slice("A", 0, null), heldRaw: held, targetRaw: target, stopPriceRaw: null }], market(0, { positionRaw: held, context: ctx })); if (r.plan.orders.length === 0) break; const order = r.plan.orders[0].feasible.order; assert.equal(order.side, "SELL"); assert.ok(value(order.quantityRaw) <= cap); held -= order.quantityRaw; assert.ok(target === 0n || value(held) + bid / 1_000n + S >= target, "not below the target"); assert.ok(round < 20); }
    assert.ok(value(held) <= target + krw(5_000), `${run}: ${value(held)} of ${target}`);
  }
});

test("1,500 sales with a falling price and part fills: every holding of any size ends, never oversold", () => {
  const random = mulberry32(31); let pieces = 0, rests = 0;
  for (let run = 0; run < 1_500; run += 1) {
    let bid = 100 + Math.floor(random() * 900); const few = run % 3 === 0, cap = krw(few ? 5_001 + Math.floor(random() * 6_000) : [20_000, 50_000, 1_000_000][Math.floor(random() * 3)]), own = Array.from({ length: run % 8 === 1 ? 1 : 1 + Math.floor(random() * 3) }, (_, i) => ({ id: `S${i}`, left: run % 8 === 1 ? cap / BigInt(bid) + krw(Math.floor(random() * 4)) : krw(200 + Math.floor(random() ** 3 * (few ? 600 : 60_000))) + BigInt(Math.floor(random() * 1e8)) })), step = run % 4 === 1 ? krw(1 + Math.floor(random() ** 2 * 1_500)) / BigInt(bid) : 10_000n, whole = (q) => q - (q % step); let partly = false, sure = true;
    for (let round = 0; own.some((s) => s.left > 0n); round += 1) {
      const position = own.reduce((a, s) => a + s.left, 0n), ctx = context(AAA, bid, { rules: { quantityStepRaw: step, maxTotalRaw: cap } }), r = plan(own.map((s) => ({ ...slice(s.id, 0, null, { exit: EXIT }), heldRaw: s.left })), market(0, { positionRaw: position, context: ctx }));
      const value = (q) => (q * krw(bid)) / S; if (whole(cap / BigInt(bid)) < 2n * whole(krw(5_500) / BigInt(bid) + step)) sure = false; if (r.plan.orders.length === 0) { assert.ok(value(whole(position)) < krw(5_001) || value(whole(cap / BigInt(bid))) < krw(5_000), `${run} ${round} ${say(r)}`); if (position >= step) { rests += 1; assert.ok(partly || !sure, `a rest of ${value(position)} at a limit of ${cap} and a step of ${step}`); } break; }
      const order = r.plan.orders[0].feasible.order.quantityRaw; assert.ok(value(order) <= cap); assert.ok(order <= position); const filled = random() < 0.1 ? whole(order / 2n) : order; if (filled < order) partly = true; if (r.legs[0].saleRaw < own.find((s) => s.id === r.legs[0].strategyIds[0]).left) pieces += 1;
      for (const s of x.shareSpotSale(filled, 0n, r.legs[0].strategyIds.map((strategyId) => ({ strategyId, heldRaw: own.find((o) => o.id === strategyId).left })))) own.find((o) => o.id === s.strategyId).left -= s.soldRaw;
      bid = Math.max(50, bid - Math.floor(random() * 3)); assert.ok(round < 5_000);
    }
  }
  assert.ok(pieces > 1_000 && rests > 20, `${pieces} ${rests}`);
});

test("when half is too small to be sold: every amount between one order and two goes, whatever the cap, the step and the price", () => {
  const out = (id, held) => slice(id, held, null, { exit: EXIT }), at = (bid, rules) => ({ context: context(AAA, bid, { rules }) });
  for (const bid of [101, 102, 105, 110, 112, 113, 120]) { const r = plan([out("A", 89)], market(89, at(bid, { maxTotalRaw: krw(9_000) }))); assert.deepEqual(say(r), ["ORDER SELL"], `bought for 9,000, now at ${bid}`); assert.ok(r.plan.orders[0].feasible.totalRaw <= krw(9_000)); }
  for (const [cap, held, goes] of [[9_000, 95, 90], [9_000, 99, 90], [9_000, 102, 90], [9_000, 110, 55], [9_000, 180, 90], [9_000, 184, 61.33], [5_050, 52, 50.5], [10_000, 100.5, 100], [10_000, 110, 55], [11_000, 110.5, 55.5]]) assert.equal(sold(plan([slice("A", 0, null, { exit: EXIT, heldRaw: BigInt(held * 100) * S / 100n })], market(0, { positionRaw: BigInt(held * 100) * S / 100n, ...at(100, { maxTotalRaw: krw(cap) }) }))), held === 184 ? (krw(184) + 2n) / 3n : BigInt(goes * 100) * S / 100n, `${held} at ${cap}`);
  const coarse = plan([out("A", 105)], market(105, at(100, { maxTotalRaw: krw(10_000), quantityStepRaw: krw(21) }))); assert.deepEqual(say(coarse), ["ORDER SELL"]); assert.equal(sold(coarse), krw(84)); assert.deepEqual(say(plan([out("A", 250)], market(250, at(100, { maxTotalRaw: krw(9_000), quantityStepRaw: krw(95) })))), ["BLOCKED ABOVE_MAXIMUM_TOTAL"], "one step is already too much");
  for (const [bid, cap, says] of [[100, 5_000, "ORDER SELL"], [333, 5_000, "BLOCKED ABOVE_MAXIMUM_TOTAL"], [333, 5_001, "ORDER SELL"]]) assert.deepEqual(say(plan([out("A", 1_000)], market(1_000, at(bid, { maxTotalRaw: krw(cap), quantityStepRaw: 10_000n })))), [says], `a limit of ${cap} equal or close to the minimum, at ${bid}`);
  assert.deepEqual(say(plan([slice("A", 11_000, 50_000)], market(11_000), { toleranceRaw: krw(600_000) })), ["ORDER SELL"], "a piece smaller than the tolerance is no reason to keep everything"); assert.equal(sold(plan([slice("A", 20_030, 1_000_000)], market(20_030), { toleranceRaw: krw(998_000) })), krw(10_000), "the better piece is within the tolerance, so the other one goes");
  assert.deepEqual(say(plan([out("A", 84), { ...slice("B", 28, 7_900), stopPriceRaw: krw(93) }], market(112, at(100, { maxTotalRaw: krw(5_400), quantityStepRaw: krw(28) })))), ["BLOCKED ABOVE_MAXIMUM_TOTAL", "BLOCKED SALE_BLOCKED"], "nobody buys where a stop cannot go");
});

test("a stop goes almost whole at once, and what waits can still be sold after a small fall", () => {
  const out = (id, held) => ({ ...slice(id, 0, null, { exit: EXIT }), heldRaw: BigInt(held * 10) * S / 10n }), at = (bid, cap) => ({ context: context(AAA, bid, { rules: { maxTotalRaw: krw(cap) } }) }), run = (parts, bids, cap) => { let own = parts, left = 0n; for (const bid of bids) { left = own.reduce((a, p) => a + p.heldRaw, 0n); const r = plan(own, market(0, { positionRaw: left, ...at(bid, cap) })); if (r.plan.orders.length === 0) break; const mine = x.shareSpotSale(sold(r), 0n, own.filter((p) => r.legs[0].strategyIds.includes(p.strategyId))); own = own.map((p) => ({ ...p, heldRaw: p.heldRaw - (mine.find((m) => m.strategyId === p.strategyId)?.soldRaw ?? 0n) })); left = own.reduce((a, p) => a + p.heldRaw, 0n); } return [left, own]; };
  assert.ok(run([out("A", 99.5)], [101, 99], 10_000)[0] < krw(1), "not half of it, worth 4,925, for good"); const [left, own] = run([out("A", 99), out("B", 2)], [100, 98], 10_000); assert.equal(left, krw(1)); assert.equal(own[0].heldRaw, 0n, "the large stop is done");
  const crumb = plan([out("A", 10_000), out("B", 1)], market(10_001)); assert.ok(sold(crumb) >= krw(9_900), "a crumb of another strategy does not halve it"); assert.equal(run([out("A", 10_000), out("B", 1)], [100, 92], 1_000_000)[0], 0n, "8 percent lower the rest still goes"); assert.equal(run([out("A", 185)], [100, 100, 100], 9_000)[0], 0n, "three equal pieces and not 90, 90 and a rest of 5");
});

test("pieces are whole steps: what stays is worth more than the smallest order in steps that can be sold", () => {
  const chain = (bids, heldRaw, rules, target = null) => { const orders = []; for (const bid of bids) { const r = plan([{ ...slice("A", 0, target, target === null ? { exit: EXIT } : {}), heldRaw }], market(0, { positionRaw: heldRaw, context: context(AAA, bid, { rules }) }), { toleranceRaw: 0n }); if (r.plan.orders.length === 0) continue; heldRaw -= sold(r); orders.push(sold(r)); } return [orders, heldRaw]; }, coin = x.spotRaw, fine = { quantityStepRaw: coin("0.0001") };
  assert.deepEqual(chain([7_000_000, 7_000_000, 7_000_000], coin("0.14309"), fine), [[coin("0.1422"), coin("0.0008")], coin("0.00009")]); assert.deepEqual(chain([5_010_000, 4_995_000], coin("0.20009781"), fine), [[coin("0.1989"), coin("0.0011")], coin("0.00009781")]);
  assert.deepEqual(chain([100, 100, 100], krw(339), { quantityStepRaw: krw(30), maxTotalRaw: krw(20_000) }, 10_000), [[krw(150), krw(60)], krw(129)], "a cut"); assert.deepEqual(chain([100], krw(7), { quantityStepRaw: krw(1), minTotalRaw: krw(100), maxTotalRaw: krw(200) }), [[krw(2)], krw(5)], "3 steps each would be too much, 2 are not");
  const cheap = { bidRaw: 30_011n, askRaw: 30_012n }, half = plan([slice("A", 9_000_000_000, 900_000)], market(9_000_000_000, { context: context(AAA, 1, { quote: cheap, rules: { quantityStepRaw: 3_333n * S } }) })); assert.equal(sold(half), (krw(1_000_000) * S / 30_011n / (3_333n * S)) * 3_333n * S, "a coin worth a small part of 1 KRW goes in the same whole steps");
});

test("a fill that is not booked yet: the market is in flight, and the same stop sells nothing that belongs to nobody or to another", () => {
  const a = slice("A", 1_000, null, { exit: EXIT }), owner = (position, orderInFlight) => plan([a, slice("H", 3_000, null)], market(position, { orderInFlight })); assert.equal(sold(owner(5_000, false)), krw(1_000)); assert.deepEqual(say(owner(4_000, true)), ["WAITING ORDER_IN_FLIGHT", "NOTHING"], "sold, not booked, with 1,000 coins of the owner in the account");
  assert.deepEqual(say(plan([a, slice("B", 0, null)], market(989, { orderInFlight: true }))), ["WAITING ORDER_IN_FLIGHT", "NOTHING"], "sold, and B bought, and neither is booked");
  assert.equal(sold(owner(4_000, false)), krw(1_000), "a caller that says nothing is open is believed: the sum alone cannot show it");
});

test("a warning, a caution or a list of blocking cautions that cannot be read stops buys in every market and no stop", () => {
  const broken = (m, f) => { const c = context(m, 100); return { market: m, context: f(c) }; };
  for (const f of [(c) => ({ ...c, state: { ...c.state, warning: null } }), (c) => ({ ...c, state: { ...c.state, cautions: 5 } }), (c) => ({ ...c, policy: { ...c.policy, blockingCautions: null } })]) assert.deepEqual(say(plan([slice("A", 1_000, null, { exit: EXIT }), slice("B", 0, 50_000, { market: BBB })], [market(1_000, broken(AAA, f)), market(0, broken(BBB, f))])), ["ORDER SELL", "BLOCKED INVALID_INPUT"]);
});

test("parts that all have to go do not block each other when the books are behind", () => {
  const out = (id, held) => slice(id, held, null, { exit: EXIT });
  for (const [a, b, position, goes] of [[11_000, 11_000, 11_000, 10_000], [10_000, 10_000, 10_030, 9_975], [15_000, 6_000, 15_000, 10_000], [1_000, 1_000, 1_000, 1_000]]) { const r = plan([out("A", a), out("B", b)], market(position)); assert.deepEqual(say(r), ["ORDER SELL", "ORDER SELL"]); assert.equal(sold(r), krw(goes)); assert.deepEqual(r.legs[0].strategyIds, ["A", "B"], "whoever still has coins when the fill is booked"); }
  const hold = plan([out("A", 11_000), out("B", 11_000), slice("H", 4_000, 100_000)], market(15_000)); assert.equal(sold(hold), krw(10_000)); assert.equal(sold(plan([out("A", 600), out("B", 600), slice("H", 4_000, null)], market(4_700))), krw(700), "what H holds is not touched"); assert.deepEqual(say(plan([out("A", 600), out("B", 600), slice("H", 4_000, null)], market(4_000))), ["BLOCKED PARTS_DIFFER", "BLOCKED PARTS_DIFFER", "NOTHING"]);
  const more = plan([out("A", 10_000), out("B", 6_000)], market(17_000)); assert.equal(sold(more), krw(10_000)); assert.deepEqual(more.legs[0].strategyIds, ["A"], "the books are not behind: only the part it is made of");
});

test("facts that are missing for one market, or that only a buy needs, never hold back a stop", () => {
  const out = slice("A", 1_000, null, { exit: EXIT }), b = (held, target, o) => slice("B", held, target, { market: BBB, ...o }), late = { context: context(BBB, 100, {}, NOW + 1) };
  for (const o of [late, { context: context(BBB, 100, {}, NOW - 1) }, { context: undefined }, { context: 5 }, { context: { nowMs: NOW } }]) for (const other of [b(1_000, null, { exit: EXIT }), b(1_000, 50_000), b(1_000, 200_000)]) { const r = plan([out, other], [market(1_000), market(1_000, { market: BBB, ...o })]); assert.equal(say(r)[0], "ORDER SELL"); assert.match(say(r)[1], /^BLOCKED (MARKET_FACTS_MISSING|INVALID_INPUT)$/); assert.equal(r.complete, false); }
  for (const orderInFlight of [undefined, 0, "no"]) assert.deepEqual(say(plan([out, b(1_000, null, { exit: EXIT })], [market(1_000), market(1_000, { market: BBB, orderInFlight })])), ["ORDER SELL", "WAITING ORDER_IN_FLIGHT"]);
  for (const maxHoldingRaw of [null, undefined, -1n, 5]) { assert.deepEqual(say(plan([out, b(0, 50_000)], [market(1_000), market(0, { market: BBB, maxHoldingRaw })])), ["ORDER SELL", "BLOCKED HOLDING_LIMIT"]); assert.deepEqual(say(plan([out], market(1_000, { maxHoldingRaw }))), ["ORDER SELL"]); }
  const three = (o) => say(plan([out, b(0, 50_000), slice("C", 1_000, 50_000, { market: "KRW-CCC" }), slice("D", 1_000, 0, { market: "KRW-DDD" })], [market(1_000), market(0, { market: BBB }), market(1_000, { market: "KRW-CCC" }), market(1_000, { market: "KRW-DDD" })], o)); assert.deepEqual(three(), ["ORDER SELL", "ORDER BUY", "ORDER SELL", "ORDER SELL"]);
  for (const bad of [null, undefined, -1n, 5]) { assert.deepEqual(three({ freeCashRaw: bad }), ["ORDER SELL", "WAITING BUY", "ORDER SELL", "ORDER SELL"]); assert.deepEqual(three({ maxSlippageBps: bad }), ["ORDER SELL", "BLOCKED INVALID_INPUT", "ORDER SELL", "ORDER SELL"]); assert.deepEqual(three({ toleranceRaw: bad }), ["ORDER SELL", "BLOCKED INVALID_INPUT", "BLOCKED INVALID_INPUT", "ORDER SELL"]); }
  for (const orderInFlight of [true, null, undefined]) assert.equal(plan([slice("A", 1_000, null)], market(1_000, { orderInFlight })).complete, false, "not done while an order is open"); assert.equal(plan([slice("A", 1_000, null)], market(1_000)).complete, true);
});

test("broken input is a named error", () => {
  const s = slice("A", 1, 1), m = market(1); for (const [bad, code] of [[{ slices: null }, "INPUT"], [{ markets: {} }, "INPUT"], [{ slices: [null] }, "SLICE"], [{ slices: [, s] }, "SLICE"], [{ slices: [{ ...s, strategyId: "" }] }, "SLICE"], [{ slices: [{ ...s, heldRaw: -1n }] }, "SLICE"], [{ slices: [{ ...s, heldRaw: 1 }] }, "SLICE"], [{ slices: [{ ...s, market: null }] }, "SLICE"], [{ markets: [null] }, "MARKET"], [{ markets: [{ ...m, positionRaw: -1n }] }, "MARKET"], [{ nowMs: undefined }, "INPUT"], [{ nowMs: NaN }, "INPUT"]])
    assert.throws(() => plan([s], m, bad), new RegExp(`SPOT_STRATEGIES_${code}_INVALID`), JSON.stringify(Object.keys(bad)) + code);
  assert.throws(() => plan([s], [m, m]), /MARKET_REPEATED/); assert.throws(() => plan([s, s], m), /SLICE_REPEATED/); assert.throws(() => plan([s], [market(1, { market: BBB })]), /MARKET_MISSING/); assert.throws(() => x.planSpotStrategies(null), /INPUT_INVALID/);
  for (const maxOrders of [-1, NaN, undefined]) assert.throws(() => plan([], [], { maxOrders }), /SPOT_REBALANCE_INPUT_INVALID/);
});

// Three strategies, two markets, part fills, lost quotes and fills booked a round late. Every strategy has its own book. In every second run the caller keeps the rule that
// a market is in flight until its fills are booked; then buys are late too, and coins that no strategy knows of arrive on the way.
test("400 invented runs: no part is sold for another, no stop disappears, and nothing is bought in doubt", () => {
  const random = mulberry32(11), pick = (list) => list[Math.floor(random() * list.length)], seen = {}, count = (k) => { seen[k] = (seen[k] ?? 0) + 1; }, names = ["A", "B", "C"]; const fee = (v) => (v * 500n + 999_999n) / 1_000_000n;
  for (let run = 0; run < 400; run += 1) {
    const books = [AAA, BBB].flatMap((m) => names.map((strategyId) => ({ strategyId, market: m, heldRaw: 0n, want: pick([0, 20_000, 60_000, 150_000]), stop: pick([85, 90, 96]), exiting: null, opened: NOW }))), position = { [AAA]: 0n, [BBB]: 0n }, bid = { [AAA]: 100, [BBB]: 100 }, late = [], rule = run % 2 === 1, extra = { [AAA]: 0n, [BBB]: 0n }; let cash = krw(300_000);
    for (let step = 0; step < 60; step += 1) {
      const now = NOW + step * 60_000, lost = {}; if (rule && step === 30) for (const m of [AAA, BBB]) { extra[m] = krw(pick([0, 300, 2_000])); position[m] += extra[m]; } for (const m of [AAA, BBB]) { bid[m] = Math.max(50, bid[m] + pick([-2, -1, 0, 1])); lost[m] = random() < 0.15; }
      const contexts = Object.fromEntries([AAA, BBB].map((m) => [m, context(m, bid[m], {}, now)]));
      const slices = books.map((b) => { const exit = x.decideSpotExit({ market: b.market, heldRaw: b.heldRaw, openedAtMs: b.opened, stopPriceRaw: krw(b.stop), holdUntilMs: null, strategyExit: false, tradingEndsAtMs: null, exitLeadMs: 0, exiting: b.exiting }, lost[b.market] ? null : contexts[b.market].quote, { nowMs: now, maxQuoteAgeMs: 5_000 });
        if (exit.action === "EXIT") b.exiting = exit.reason; else if (exit.action === "FLAT") b.exiting = null; return { strategyId: b.strategyId, market: b.market, heldRaw: b.heldRaw, exit, targetRaw: step < 40 ? (b.heldRaw > 0n ? pick([null, krw(b.want), krw(b.want / 2)]) : krw(b.want)) : null, stopPriceRaw: krw(b.stop), latestExitAtMs: now + DAY }; });
      const flight = { [AAA]: random() < 0.1, [BBB]: false }; if (rule) for (const l of late) flight[l.market] = true; const maxHoldingRaw = krw(200_000), markets = [AAA, BBB].map((m) => ({ market: m, positionRaw: position[m], orderInFlight: flight[m], maxHoldingRaw, context: lost[m] ? null : contexts[m] }));
      const maxOrders = pick([1, 2]), r = plan(slices, markets, { nowMs: now, freeCashRaw: cash, maxOrders }), wrong = new Set(r.differences.map((d) => d.market));
      assert.equal(new Set(r.legs.map((l) => l.market)).size, r.legs.length); for (const o of r.plan.orders) { assert.ok(!flight[o.market] && !lost[o.market]); if (o.side === "BUY") { assert.ok(!wrong.has(o.market) && !slices.some((s) => s.market === o.market && (s.exit.action === "UNKNOWN" || (s.exit.action === "EXIT" && s.heldRaw * BigInt(bid[o.market]) >= krw(5_000) * 1n))), "a buy in doubt"); } }
      slices.forEach((s, i) => { if (s.exit.action !== "EXIT") return; const o = r.slices[i]; if (o.status === "PLANNED") { const leg = r.plan.legs[o.leg]; assert.equal(leg.side, "SELL"); if (leg.status === "WAITING") { count("limit"); assert.ok(r.plan.orders.every((q) => q.side === "SELL")); } else count("sale"); } else { assert.ok(["WAITING ORDER_IN_FLIGHT", "WAITING OTHER_STRATEGY_FIRST", "BLOCKED PARTS_DIFFER", "BLOCKED MARKET_FACTS_MISSING", "BLOCKED BELOW_MINIMUM_TOTAL"].includes(`${o.status} ${o.reason}`), `${o.status} ${o.reason}`); count(o.reason); } });
      while (late.length > 0) late.pop().book(); // the sale of the round before is booked now
      r.plan.legs.forEach((leg, i) => { if (leg.status !== "ORDER") return; const mine = books.filter((b) => b.market === leg.market && r.legs[i].strategyIds.includes(b.strategyId)), price = krw(bid[leg.market] + (leg.side === "BUY" ? 1 : 0));
        if (leg.side === "BUY") { assert.equal(mine.length, 1); const amount = pick([1n, 2n]), v = leg.feasible.totalRaw / amount, q = (v * S) / price; cash -= v + fee(v); position[leg.market] += q; const book = () => { if (mine[0].heldRaw === 0n) mine[0].opened = now; mine[0].heldRaw += q; }; if (rule && random() < 0.3) { late.push({ market: leg.market, book }); count("late buy"); } else book(); assert.ok((position[leg.market] * krw(bid[leg.market])) / S <= maxHoldingRaw); count("buy"); return; }
        const others = books.filter((b) => b.market === leg.market && !mine.includes(b)).reduce((a, b) => a + b.heldRaw, 0n), q = leg.feasible.order.quantityRaw / pick([1n, 1n, 2n]); position[leg.market] -= q; cash += (q * price) / S - fee((q * price) / S); assert.ok(position[leg.market] >= others + extra[leg.market], "the part of another strategy, or coins of nobody, were sold");
        const book = () => { for (const s of x.shareSpotSale(q, 0n, mine.map(({ strategyId, heldRaw }) => ({ strategyId, heldRaw })))) mine.find((b) => b.strategyId === s.strategyId).heldRaw -= s.soldRaw; }; if (random() < 0.2) { late.push({ market: leg.market, book }); count(rule ? "late in flight" : "late"); } else book(); });
      assert.ok(cash >= 0n && position[AAA] >= 0n && position[BBB] >= 0n); if (late.length === 0) for (const m of [AAA, BBB]) assert.equal(position[m], books.filter((b) => b.market === m).reduce((a, b) => a + b.heldRaw, extra[m]));
    }
  }
  for (const k of ["sale", "buy", "late", "late buy", "late in flight", "limit", "ORDER_IN_FLIGHT", "PARTS_DIFFER", "MARKET_FACTS_MISSING", "BELOW_MINIMUM_TOTAL"]) assert.ok(seen[k] > 20, `${k} ${seen[k]}`);
});
