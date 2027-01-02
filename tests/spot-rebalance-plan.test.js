"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js");
const { UPBIT_KRW_SPOT_SPEC: spec } = require("../dist/apps/cloud/src/researchVenueSpec.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const NOW = 1_800_000_000_000, DAY = 86_400_000, raw = (n) => x.spotRaw(n.toFixed(8)), krw = (n) => BigInt(n) * x.SPOT_SCALE;
const bands = spec.tickBands.value.map(({ minPrice, tick }) => ({ minPriceRaw: raw(minPrice), tickRaw: raw(tick) })), policy = { maxRulesAgeMs: DAY, maxMarketStateAgeMs: DAY, maxQuoteAgeMs: 5_000, blockingCautions: [] };
const context = (market, price, state = {}, quote = {}) => ({
  rules: { market, tickBands: bands, quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: krw(1_000_000_000), feePpm: 500n, observedAtMs: NOW }, state: { market, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: NOW, ...state },
  quote: { market, bidRaw: raw(price), askRaw: raw(price) + x.tickAt(bands, raw(price)), observedAtMs: NOW, ...quote }, policy, nowMs: NOW });
const leg = (market, price, target, position = 0, o = {}) => ({ market, targetRaw: krw(target), positionRaw: raw(position), stopPriceRaw: raw(price * 0.9), latestExitAtMs: NOW + DAY, context: context(market, price, o.state, o.quote), ...o.leg });
const plan = (legs, cash, o = {}) => x.planSpotRebalance({ freeCashRaw: krw(cash), legs, toleranceRaw: krw(1_000), maxSlippageBps: 50n, maxOrders: 100, ...o });
const short = (p) => p.legs.map((l) => [l.market, l.status, l.side, l.reason].filter(Boolean).join(" "));

test("four, five and fifty-six markets are bought from cash, each once, within the cash", () => {
  for (const [count, each] of [[4, 20_000], [5, 20_000], [56, 6_000]]) {
    const legs = Array.from({ length: count }, (_, i) => leg(`KRW-M${i}`, 10 ** (i % 5) * 3, each)), p = plan(legs, count * each);
    assert.equal(p.orders.length, count); assert.ok(p.orders.every((o) => o.side === "BUY")); assert.ok(p.cashLeftRaw >= 0n && p.cashLeftRaw < krw(count)); assert.equal(p.complete, false);
  }
});

test("sells come first, and their money waits for the next round", () => {
  const legs = [leg("KRW-NEW", 100, 20_000), leg("KRW-OLD", 100, 0, 300), leg("KRW-BIG", 100, 20_000, 500)], p = plan(legs, 5_000);
  assert.deepEqual(p.orders.map((o) => `${o.side} ${o.market}`), ["SELL KRW-OLD", "SELL KRW-BIG"]); assert.equal(p.orders[0].feasible.quantityRaw, raw(300)); assert.equal(p.orders[1].feasible.quantityRaw, raw(300));
  assert.deepEqual(short(p), ["KRW-NEW WAITING BUY FREE_CASH", "KRW-OLD ORDER SELL", "KRW-BIG ORDER SELL"]); assert.equal(p.cashLeftRaw, krw(5_000));
});

test("a blocked market keeps its reason, and its money is not given to the others", () => {
  const legs = [leg("KRW-WARN", 100, 20_000, 0, { state: { warning: true } }), leg("KRW-GONE", 100, 0, 200, { state: { tradingEndsAtMs: NOW } }), leg("KRW-LOST", 100, 20_000, 200, { leg: { context: null } }), leg("KRW-OLDQ", 100, 20_000, 0, { quote: { observedAtMs: NOW - 5_001 } }),
    leg("KRW-DUST", 100, 0, 20), leg("KRW-TINY", 100, 3_000, 200), leg("KRW-SMALL", 100, 4_000), leg("KRW-NOSTOP", 100, 20_000, 0, { leg: { stopPriceRaw: null } }), leg("KRW-OK", 100, 20_000)], p = plan(legs, 500_000);
  assert.deepEqual(short(p), ["KRW-WARN BLOCKED BUY MARKET_WARNING", "KRW-GONE BLOCKED SELL TRADING_ENDED", "KRW-LOST BLOCKED MARKET_FACTS_MISSING", "KRW-OLDQ BLOCKED BUY QUOTE_STALE", "KRW-DUST BLOCKED SELL BELOW_MINIMUM_TOTAL",
    "KRW-TINY BLOCKED SELL REMAINDER_UNSELLABLE", "KRW-SMALL BLOCKED BUY BELOW_MINIMUM_TOTAL", "KRW-NOSTOP BLOCKED BUY INVALID_INPUT", "KRW-OK ORDER BUY"]);
  assert.ok(p.orders[0].feasible.totalRaw <= krw(20_000));
});

test("money of a blocked market is kept back from the markets after it, even when the cash is short", () => {
  const next = leg("KRW-B", 100, 20_000), stale = { quote: { observedAtMs: NOW - 5_001 } };
  for (const first of [leg("KRW-A", 100, 20_000, 0, stale), leg("KRW-A", 100, 20_000, 0, { leg: { context: null } }), leg("KRW-A", 100, 20_000, 0, { state: { warning: true } }), leg("KRW-A", 100, 20_000, 0, { leg: { stopPriceRaw: null } }), leg("KRW-A", 100, 20_000, 0, { leg: { stopPriceRaw: raw(100) } })]) {
    const short1 = plan([first, next], 39_999); assert.equal(short1.legs[0].status, "BLOCKED"); assert.equal(short(short1)[1], "KRW-B WAITING BUY FREE_CASH"); assert.equal(short1.cashLeftRaw, krw(39_999), "kept back, not spent");
    assert.equal(short(plan([first, next], 40_000))[1], "KRW-B ORDER BUY"); assert.equal(short(plan([next, first], 20_000))[0], "KRW-B ORDER BUY", "a market before it is not held up");
  }
  assert.equal(short(plan([leg("KRW-A", 100, 20_000, 150, { state: { warning: true } }), next], 25_000))[1], "KRW-B ORDER BUY", "only the missing part is kept back when the holding has a value");
  assert.equal(short(plan([leg("KRW-A", 100, 0, 300, stale), next], 20_000))[1], "KRW-B ORDER BUY", "a blocked sell keeps nothing back");
});

test("facts of two different times are not mixed in one round", () => {
  const old = leg("KRW-A", 100, 20_000), was = NOW - DAY; old.context = { rules: { ...old.context.rules, observedAtMs: was }, state: { ...old.context.state, observedAtMs: was }, quote: { ...old.context.quote, observedAtMs: was }, policy, nowMs: was };
  assert.equal(plan([old], 20_000).orders.length, 1, "one alone cannot be told apart"); assert.throws(() => plan([old, leg("KRW-B", 100, 20_000)], 50_000), /TIMES_DIFFER/);
});

test("priority is kept when the cash or the number of orders runs out", () => {
  const legs = [leg("KRW-A", 100, 20_000), leg("KRW-B", 100, 50_000), leg("KRW-C", 100, 6_000)];
  assert.deepEqual(short(plan(legs, 40_000)), ["KRW-A ORDER BUY", "KRW-B WAITING BUY FREE_CASH", "KRW-C WAITING BUY FREE_CASH"], "a smaller buy does not jump the queue");
  assert.deepEqual(short(plan([...legs, leg("KRW-D", 100, 0, 300)], 100_000, { maxOrders: 2 })), ["KRW-A ORDER BUY", "KRW-B WAITING BUY ORDER_LIMIT", "KRW-C WAITING BUY ORDER_LIMIT", "KRW-D ORDER SELL"]);
  assert.deepEqual(short(plan([leg("KRW-E", 100, 0, 300), leg("KRW-F", 100, 0, 300)], 0, { maxOrders: 1 })), ["KRW-E ORDER SELL", "KRW-F WAITING SELL ORDER_LIMIT"]);
  assert.equal(plan(legs, 100_000, { maxOrders: 0 }).orders.length, 0);
});

test("without a known tick a holding on its target is on target, a sale goes, and a buy is blocked with its money kept back", () => {
  const leg = (market, targetRaw, held, rules = {}) => { const c = context(market, 1_000); return { market, targetRaw: krw(targetRaw), positionRaw: raw(held), stopPriceRaw: raw(900), latestExitAtMs: NOW + DAY, context: { ...c, rules: { ...c.rules, ...rules } } }; }, run = (...legs) => x.planSpotRebalance({ freeCashRaw: krw(150_000), legs, toleranceRaw: krw(1_000), maxSlippageBps: 0n, maxOrders: 9 }), says = (r) => r.legs.map((l) => [l.status, l.side, l.reason].filter(Boolean).join(" ")), no = { tickBands: null };
  const on = run(leg("KRW-AAA", 100_000, 100, no)); assert.deepEqual([says(on), on.complete], [["ON_TARGET"], true]); assert.deepEqual(says(run(leg("KRW-AAA", 50_000, 100, no))), ["ORDER SELL"]);
  assert.deepEqual(says(run(leg("KRW-AAA", 100_000, 0, no), leg("KRW-BBB", 90_000, 0))), ["BLOCKED BUY INVALID_INPUT", "WAITING BUY FREE_CASH"]); assert.deepEqual(says(run(leg("KRW-AAA", 100_000, 100, no), leg("KRW-BBB", 90_000, 0))), ["ON_TARGET", "ORDER BUY"], "nothing has to be kept back for a holding that is there");
});

test("small differences are left alone, and nothing to do is complete", () => {
  const p = plan([leg("KRW-A", 100, 20_000, 209), leg("KRW-B", 100, 20_000, 191), leg("KRW-C", 100, 0)], 0); assert.deepEqual(short(p), ["KRW-A ON_TARGET", "KRW-B ON_TARGET", "KRW-C ON_TARGET"]); assert.equal(p.complete, true);
  assert.deepEqual(short(plan([leg("KRW-A", 100, 20_000, 260)], 0)), ["KRW-A ORDER SELL"]); assert.equal(plan([leg("KRW-A", 100, 0, 51)], 0, { toleranceRaw: krw(10_000) }).orders.length, 1, "selling everything ignores the tolerance");
  assert.deepEqual(short(plan([leg("KRW-A", 100, 20_000, 210), leg("KRW-B", 100, 20_000, 190)], 0)), ["KRW-A ON_TARGET", "KRW-B ON_TARGET"], "a difference of exactly the tolerance");
});

test("bad input is refused", () => {
  assert.throws(() => plan([leg("KRW-A", 100, 1), leg("KRW-A", 100, 1)], 0), /MARKET_REPEATED/); assert.throws(() => plan([], 0, { maxOrders: -1 }), /INPUT_INVALID/); assert.throws(() => plan([], 0, { toleranceRaw: 5 }), /INPUT_INVALID/);
  assert.throws(() => plan([leg("KRW-A", 100, 1, 0, { leg: { positionRaw: -1n } })], 0), /LEG_INVALID/);
});

test("a wrong value anywhere in the plan's input is a named refusal or a blocked leg, never an accident", () => {
  const WRONG = [undefined, null, true, 0, -1, 1.5, NaN, "", "x", 0n, -1n, [], {}, [null], [, 1], () => 1, Symbol("s")];
  function* spoiled(value, rebuild = (v) => v) {
    for (const wrong of WRONG) yield rebuild(wrong);
    if (Array.isArray(value)) for (let i = 0; i < value.length; i += 1) yield* spoiled(value[i], (v) => rebuild(value.with(i, v)));
    else if (value !== null && typeof value === "object") for (const key of Object.keys(value)) yield* spoiled(value[key], (v) => rebuild({ ...value, [key]: v }));
  }
  const input = { freeCashRaw: krw(40_000), legs: [leg("KRW-BUY", 100, 20_000), leg("KRW-SELL", 100, 0, 300), leg("KRW-TRIM", 100, 20_000, 500)], toleranceRaw: krw(1_000), maxSlippageBps: 50n, maxOrders: 100 };
  for (const market of [undefined, 0, null]) assert.throws(() => plan([{ ...leg("KRW-X", 100, 0), market }], 0), /SPOT_REBALANCE_LEG_INVALID/);
  let refused = 0, planned = 0;
  for (const bad of spoiled(input)) {
    let p; try { p = x.planSpotRebalance(bad); } catch (error) { assert.match(error.message, /^SPOT_REBALANCE_[A-Z_]+$/, error.stack); refused += 1; continue; }
    planned += 1; assert.equal(p.legs.length, bad.legs.length); assert.ok(p.cashLeftRaw >= 0n && p.cashLeftRaw <= bad.freeCashRaw);
  }
  assert.ok(refused > 100 && planned > 500, `${refused} refused, ${planned} planned`);
});

test("replanning after partial fills never overspends, never oversells and reaches the targets that can be reached", () => {
  const rand = mulberry32(20261230); let reached = 0;
  for (let run = 0; run < 300; run += 1) {
    const count = [4, 5, 56][run % 3], prices = Array.from({ length: count }, () => 10 ** (rand() * 5)), held = prices.map((p) => (rand() < 0.5 ? raw((rand() * 60_000) / p) : 0n)), targets = prices.map(() => (rand() < 0.2 ? 0 : 20_000 + Math.floor(rand() * 40_000)));
    let cash = krw(Math.floor(targets.reduce((a, b) => a + b, 0) * 1.02)), last = null;
    for (let round = 0; round < 40; round += 1) {
      const legs = prices.map((p, i) => ({ ...leg(`KRW-M${i}`, p, targets[i]), positionRaw: held[i] })); last = plan(legs, 0, { freeCashRaw: cash, maxOrders: 10 });
      let spent = 0n;
      for (const o of last.orders) {
        const i = Number(o.market.slice(5)), share = rand() < 0.3 ? BigInt(Math.floor(rand() * 100)) : 100n, q = legs[i].context.quote;
        if (o.side === "SELL") { const sold = (o.feasible.quantityRaw * share) / 100n; assert.ok(sold <= held[i]); held[i] -= sold; const got = (sold * q.bidRaw) / x.SPOT_SCALE; cash += got - got / 2_000n; }
        else { const paid = (o.feasible.order.amountRaw * share) / 100n, cost = paid + (paid * 500n + 999_999n) / 1_000_000n; held[i] += (paid * x.SPOT_SCALE) / q.askRaw; spent += cost; }
      }
      cash -= spent; assert.ok(cash >= 0n, "never more than the free cash");
      if (last.orders.length === 0) break;
    }
    assert.ok(last.orders.length === 0, "it comes to rest"); if (last.complete) reached += 1;
    for (const o of last.legs) if (o.status === "BLOCKED") assert.ok(["BELOW_MINIMUM_TOTAL", "REMAINDER_UNSELLABLE"].includes(o.reason), o.reason); else assert.notEqual(o.reason, "ORDER_LIMIT");
  }
  assert.ok(reached > 100 && reached < 300, `${reached} of 300 ended with every target reached; the rest stopped at differences too small to trade`);
});

test("cash that is exactly enough buys, one unit less waits, and legs must be a list", () => {
  const legs = [leg("KRW-A", 100, 20_000)], { feasible } = plan(legs, 100_000).orders[0], cost = feasible.totalRaw + feasible.feeRaw;
  assert.deepEqual(short(plan(legs, 0, { freeCashRaw: cost })), ["KRW-A ORDER BUY"]); assert.deepEqual(short(plan(legs, 0, { freeCashRaw: cost - 1n })), ["KRW-A WAITING BUY FREE_CASH"]);
  for (const bad of [{}, { length: 1, 0: legs[0] }, "legs", new Set(legs)]) assert.throws(() => plan(bad, 20_000), /SPOT_REBALANCE/);
  for (const maxOrders of [-1, 1.5, NaN, "1", undefined]) assert.throws(() => plan(legs, 20_000, { maxOrders }), /SPOT_REBALANCE_INPUT_INVALID/);
  for (const key of ["freeCashRaw", "toleranceRaw", "maxSlippageBps"]) for (const bad of [-1n, 1, null, undefined]) assert.throws(() => plan(legs, 20_000, { [key]: bad }), /SPOT_REBALANCE_INPUT_INVALID/, key);
});
