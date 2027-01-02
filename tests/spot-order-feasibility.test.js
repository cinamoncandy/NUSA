"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js");
const { UPBIT_KRW_SPOT_SPEC: spec } = require("../dist/apps/cloud/src/researchVenueSpec.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");

const NOW = 1_800_000_000_000, DAY = 86_400_000, MARKET = "KRW-TEST";
const raw = (n) => x.spotRaw(typeof n === "string" ? n : n.toFixed(8)), krw = (n) => BigInt(n) * x.SPOT_SCALE;
// The bands of the dated official page, as recorded in the venue spec. The quantity step is NOT published there: 1e-8 is a test value only.
const bands = spec.tickBands.value.map(({ minPrice, tick }) => ({ minPriceRaw: raw(minPrice), tickRaw: raw(tick) }));
const policy = { maxRulesAgeMs: DAY, maxMarketStateAgeMs: 600_000, maxQuoteAgeMs: 5_000, blockingCautions: ["PRICE_FLUCTUATIONS"] };
function context({ rules = {}, state = {}, quote = {}, ...rest } = {}) {
  return {
    rules: { market: MARKET, tickBands: bands, quantityStepRaw: 1n, minTotalRaw: krw(spec.minOrderNotional.value), maxTotalRaw: krw(1_000_000_000), feePpm: 500n, observedAtMs: NOW - 1000, ...rules },
    state: { market: MARKET, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: NOW - 1000, ...state },
    quote: { market: MARKET, bidRaw: raw(999), askRaw: raw(1000), observedAtMs: NOW - 1000, ...quote },
    policy, nowMs: NOW, ...rest,
  };
}
const limitBuy = (o = {}) => ({ market: MARKET, type: "LIMIT", budgetRaw: krw(20_000), limitPriceRaw: raw(1000), stopPriceRaw: raw(960), latestExitAtMs: NOW + DAY, ...o });
const marketBuy = (o = {}) => ({ market: MARKET, type: "MARKET", budgetRaw: krw(20_000), maxSlippageBps: 100n, stopPriceRaw: raw(960), latestExitAtMs: NOW + DAY, ...o });
const sell = (o = {}) => ({ market: MARKET, type: "MARKET", positionRaw: raw(20), quantityRaw: raw(20), ...o });
const reason = (r) => (r.status === "BLOCKED" ? r.reason : r.status);

test("decimal text is read exactly, and anything else is refused", () => {
  assert.equal(x.spotRaw("0.00000001"), 1n); assert.equal(x.spotRaw("5000"), 500_000_000_000n); assert.equal(x.spotRaw("0.1"), 10_000_000n);
  for (const bad of ["", "-1", "1e3", ".5", "1.", "0.000000001", "NaN", " 1"]) assert.equal(x.spotRaw(bad), null, bad);
});

test("the tick follows the price band, on both sides of every boundary", () => {
  assert.equal(x.tickAt(bands, raw(99.9)), raw(0.1)); assert.equal(x.tickAt(bands, raw(100)), raw(1));
  assert.equal(x.tickAt(bands, raw(9_995)), raw(5)); assert.equal(x.tickAt(bands, raw(10_000)), raw(10));
  assert.equal(x.tickAt([...bands].reverse(), raw(99.9)), raw(0.1), "the order of the bands does not matter");
  assert.equal(x.tickAt([{ minPriceRaw: raw(10), tickRaw: raw(1) }], raw(9)), null);
  for (const band of bands.filter((b) => b.minPriceRaw > 0n)) assert.equal(band.minPriceRaw % band.tickRaw, 0n, "rounding never leaves the band it was made for");
});

test("a limit buy pays no more than its limit and its budget, fee included", () => {
  const r = x.evaluateSpotEntry(limitBuy({ limitPriceRaw: raw(1000.7) }), context());
  assert.equal(r.status, "FEASIBLE"); assert.equal(r.order.priceRaw, raw(1000)); assert.equal(r.order.amountRaw, null);
  assert.ok(r.totalRaw + r.feeRaw <= krw(20_000)); assert.ok(krw(20_000) - r.totalRaw - r.feeRaw < krw(1), "and leaves less than one won");
});

test("a market buy is ordered in whole won and counts on the worst allowed fill", () => {
  const r = x.evaluateSpotEntry(marketBuy(), context());
  assert.equal(r.order.amountRaw, krw(19_990)); assert.equal(r.order.quantityRaw, null); assert.equal(r.order.priceRaw, null);
  assert.equal(r.quantityRaw, (krw(19_990) * x.SPOT_SCALE) / raw(1010));
  assert.equal(reason(x.evaluateSpotEntry(marketBuy({ maxSlippageBps: undefined }), context())), "INVALID_INPUT", "slippage has to be stated");
});

test("a buy at the exchange minimum is refused, because a small fall would make it unsellable", () => {
  // 5,003 won buys 5,000 won of coins. At a 4 percent stop they are worth 4,800 won, below the minimum order.
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: krw(5_003) }), context())), "UNSELLABLE_AT_STOP");
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: krw(4_000) }), context())), "BELOW_MINIMUM_TOTAL");
  // Added to coins already held, the same small buy is fine: both parts are sold together. The minimum order itself still holds.
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: krw(5_003), heldRaw: raw(1) }), context())), "FEASIBLE"); assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: krw(4_000), heldRaw: raw(100) }), context())), "BELOW_MINIMUM_TOTAL");
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ heldRaw: -1n }), context())), "INVALID_INPUT");
  // A market buy that would pass at the quote fails once the allowed slippage is counted.
  const budgetRaw = krw(5_230);
  assert.equal(reason(x.evaluateSpotEntry(marketBuy({ budgetRaw, maxSlippageBps: 0n }), context())), "FEASIBLE");
  assert.equal(reason(x.evaluateSpotEntry(marketBuy({ budgetRaw, maxSlippageBps: 100n }), context())), "UNSELLABLE_AT_STOP");
});

test("warned, ending and named caution markets take no new buy, but a held position can still be sold", () => {
  for (const [state, expected] of [
    [{ warning: true }, "MARKET_WARNING"], [{ cautions: ["PRICE_FLUCTUATIONS"] }, "MARKET_CAUTION"],
    [{ tradingEndsAtMs: NOW + DAY }, "TRADING_ENDS_BEFORE_EXIT"], [{ tradingEndsAtMs: NOW + DAY - 1 }, "TRADING_ENDS_BEFORE_EXIT"],
  ]) {
    assert.equal(reason(x.evaluateSpotEntry(limitBuy(), context({ state }))), expected);
    assert.equal(reason(x.evaluateSpotExit(sell(), context({ state }))), "FEASIBLE", `${expected}: selling stays open`);
  }
  assert.equal(reason(x.evaluateSpotEntry(limitBuy(), context({ state: { tradingEndsAtMs: NOW + DAY + 1 } }))), "FEASIBLE");
  assert.equal(reason(x.evaluateSpotEntry(limitBuy(), context({ state: { cautions: ["TRADING_VOLUME_SOARING"] } }))), "FEASIBLE", "only the flags the policy names");
  assert.equal(reason(x.evaluateSpotExit(sell(), context({ state: { tradingEndsAtMs: NOW } }))), "TRADING_ENDED");
});

test("stale, future, mixed up or unknown facts block both sides; only a market sell, which names no price, goes without a tick", () => {
  const cases = [
    [{ rules: { observedAtMs: NOW - DAY - 1 } }, "RULES_STALE"], [{ state: { observedAtMs: NOW - 600_001 } }, "MARKET_STATE_STALE"],
    [{ quote: { observedAtMs: NOW - 5_001 } }, "QUOTE_STALE"], [{ quote: { observedAtMs: NOW + 1 } }, "QUOTE_STALE"],
    [{ rules: { market: "KRW-BTC" } }, "MARKET_MISMATCH"], [{ state: { market: "KRW-BTC" } }, "MARKET_MISMATCH"], [{ quote: { market: "KRW-BTC" } }, "MARKET_MISMATCH"],
    [{ rules: { quantityStepRaw: null } }, "QUANTITY_STEP_UNKNOWN"], [{ rules: { tickBands: [] } }, "TICK_UNKNOWN"],
    [{ rules: { currentTickRaw: raw(5) } }, "TICK_RULE_CONFLICT"], [{ quote: { bidRaw: raw(1001) } }, "BOOK_INVALID"], [{ quote: { bidRaw: 0n } }, "BOOK_INVALID"], [{ quote: { askRaw: 0n } }, "BOOK_INVALID"], [{ rules: { feePpm: 1_000_000n } }, "INVALID_INPUT"],
  ];
  for (const [change, expected] of cases) {
    assert.equal(reason(x.evaluateSpotEntry(limitBuy(), context(change))), expected, `buy ${expected}`);
    assert.equal(reason(x.evaluateSpotEntry(marketBuy(), context(change))), expected, `market buy ${expected}`);
    assert.equal(reason(x.evaluateSpotExit(sell({ type: "LIMIT", limitPriceRaw: raw(990) }), context(change))), expected, `limit sell ${expected}`);
    const free = expected.startsWith("TICK_"), out = x.evaluateSpotExit(sell(), context(change)); assert.equal(reason(out), free ? "FEASIBLE" : expected, `market sell ${expected}`);
    if (free) assert.deepEqual(out, x.evaluateSpotExit(sell(), context()), "the same order as with a tick");
  }
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ limitPriceRaw: raw(100), stopPriceRaw: raw(95) }), context({ rules: { currentTickRaw: raw(0.1) }, quote: { bidRaw: raw(99.9), askRaw: raw(100) } }))), "FEASIBLE", "bid and ask in two bands");
});

test("a partial sell may not strand a remainder, and a crash can leave nothing sellable", () => {
  assert.equal(reason(x.evaluateSpotExit(sell({ quantityRaw: raw(16) }), context())), "REMAINDER_UNSELLABLE");
  assert.equal(reason(x.evaluateSpotExit(sell({ quantityRaw: raw(10) }), context())), "FEASIBLE");
  assert.equal(reason(x.evaluateSpotExit(sell({ quantityRaw: raw(21) }), context())), "EXCEEDS_POSITION");
  // The rest of a partly filled sell is a new decision on what is still held.
  assert.equal(reason(x.evaluateSpotExit(sell({ positionRaw: raw(4), quantityRaw: raw(4) }), context())), "BELOW_MINIMUM_TOTAL");
  assert.equal(reason(x.evaluateSpotExit(sell(), context({ quote: { bidRaw: raw(249), askRaw: raw(250) } }))), "BELOW_MINIMUM_TOTAL");
  const coarse = x.evaluateSpotExit(sell({ positionRaw: raw(20.5), quantityRaw: raw(20.5) }), context({ rules: { quantityStepRaw: raw(1) } }));
  assert.equal(coarse.order.quantityRaw, raw(20)); assert.equal(coarse.dustRaw, raw(0.5));
  assert.equal(x.evaluateSpotExit(sell({ type: "LIMIT", limitPriceRaw: raw(99.95) }), context({ quote: { bidRaw: raw(990), askRaw: raw(1000) }, rules: { minTotalRaw: krw(1_000) } })).order.priceRaw, raw(100), "rounded up into the next band");
});

test("malformed requests are refused", () => {
  for (const change of [{ budgetRaw: 0n }, { budgetRaw: 20_000 }, { limitPriceRaw: undefined }, { stopPriceRaw: raw(990), limitPriceRaw: raw(980) }, { heldRaw: null }, { latestExitAtMs: NOW }, { type: "BEST" }, { maxSlippageBps: 1n }]) assert.equal(reason(x.evaluateSpotEntry(limitBuy(change), context())), "INVALID_INPUT");
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: krw(2_000_000_000) }), context())), "ABOVE_MAXIMUM_TOTAL");
  assert.equal(reason(x.evaluateSpotExit(sell({ limitPriceRaw: raw(1000) }), context())), "INVALID_INPUT");
});

test("a buy whose stop the bid has already reached is refused: it would have to be sold at once, and may be unsellable", () => {
  const wide = context({ quote: { bidRaw: raw(50), askRaw: raw(100) } }), fallen = context({ quote: { bidRaw: raw(60), askRaw: raw(61) } }), small = krw(6_000);
  assert.equal(reason(x.evaluateSpotEntry(marketBuy({ budgetRaw: small, maxSlippageBps: 0n, stopPriceRaw: raw(99) }), wide)), "STOP_ALREADY_REACHED", "a wide spread");
  assert.equal(reason(x.evaluateSpotExit(sell({ positionRaw: raw(59), quantityRaw: raw(59) }), wide)), "BELOW_MINIMUM_TOTAL", "what that buy would have left behind");
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: small, limitPriceRaw: raw(110), stopPriceRaw: raw(100) }), fallen)), "STOP_ALREADY_REACHED", "a limit left over from before a fall");
  for (const buy of [limitBuy, marketBuy]) { assert.equal(reason(x.evaluateSpotEntry(buy({ stopPriceRaw: raw(999) }), context())), "STOP_ALREADY_REACHED", "at the bid"); assert.equal(reason(x.evaluateSpotEntry(buy({ stopPriceRaw: raw(998) }), context())), "FEASIBLE"); }
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ limitPriceRaw: raw(900), stopPriceRaw: raw(860) }), context())), "FEASIBLE", "a limit waiting below the market");
});

test("facts of the wrong shape are refused, not thrown", () => {
  for (const c of [{}, { ...context(), quote: null }, context({ rules: { tickBands: undefined } }), context({ rules: { tickBands: {} } })]) { assert.equal(reason(x.evaluateSpotEntry(limitBuy(), c)), "INVALID_INPUT"); assert.equal(reason(x.evaluateSpotExit(sell({ type: "LIMIT", limitPriceRaw: raw(990) }), c)), "INVALID_INPUT"); assert.equal(reason(x.evaluateSpotExit(sell(), c)), c.quote ? "FEASIBLE" : "INVALID_INPUT", "only the tick is broken: a market sell goes"); }
  for (const currentTickRaw of [null, 0n, -1n, 5]) { const c = context({ rules: { currentTickRaw } }); for (const [check, request] of [[x.evaluateSpotEntry, limitBuy()], [x.evaluateSpotEntry, marketBuy()], [x.evaluateSpotExit, sell({ type: "LIMIT", limitPriceRaw: raw(990) })]]) assert.equal(reason(check(request, c)), "INVALID_INPUT"); assert.deepEqual(x.evaluateSpotExit(sell(), c), x.evaluateSpotExit(sell(), context())); }
  assert.equal(reason(x.evaluateSpotExit(sell({ market: undefined }), context())), "INVALID_INPUT");
});

// Every field, every list element and every object of a request and its facts, replaced by every wrong value in turn.
const WRONG = [undefined, null, true, 0, -1, 1.5, NaN, Infinity, "", "x", 0n, -1n, [], {}, [null], [undefined], [{}], [, 1], () => 1, Symbol("s")];
function* spoiled(value, rebuild = (v) => v) {
  for (const wrong of WRONG) yield rebuild(wrong);
  if (Array.isArray(value)) for (let i = 0; i < value.length; i += 1) yield* spoiled(value[i], (v) => rebuild(value.with(i, v)));
  else if (value !== null && typeof value === "object") for (const key of Object.keys(value)) yield* spoiled(value[key], (v) => rebuild({ ...value, [key]: v }));
}

test("no wrong value anywhere in the request or the facts throws, and none of them makes an order the unspoiled facts would not", () => {
  const full = context({ rules: { currentTickRaw: raw(1) }, state: { cautions: ["GLOBAL_PRICE_DIFFERENCES"] } }), seen = { FEASIBLE: 0, BLOCKED: 0 };
  for (const [check, request] of [[x.evaluateSpotEntry, limitBuy({ heldRaw: 0n })], [x.evaluateSpotEntry, marketBuy()], [x.evaluateSpotExit, sell()], [x.evaluateSpotExit, sell({ type: "LIMIT", limitPriceRaw: raw(1000) })]]) {
    const good = check(request, full); assert.equal(good.status, "FEASIBLE");
    for (const facts of spoiled(full)) { const r = check(request, facts); seen[r.status] += 1; if (r.status === "FEASIBLE" && facts.rules.feePpm !== 0n) assert.deepEqual(r.order, good.order); } // a fee of zero is a valid value
    for (const bad of spoiled(request)) { const r = check(bad, full); seen[r.status] += 1; if (r.status === "FEASIBLE") assert.equal(typeof r.totalRaw, "bigint"); }
  }
  assert.ok(seen.BLOCKED > 2_000, JSON.stringify(seen));
});

test("a broken tick band blocks everything that names or checks a price with INVALID_INPUT, also in the helpers, and never a market sell", () => {
  const good = bands[0];
  for (const tickBands of [[null], [undefined], [, good], [good, null], [{}], [{ ...good, minPriceRaw: 0 }], [{ ...good, minPriceRaw: -1n }], [{ ...good, tickRaw: 1 }], [{ ...good, tickRaw: undefined }], [good, { ...good, tickRaw: good.tickRaw * 2n }]]) {
    for (const [check, request] of [[x.evaluateSpotEntry, limitBuy()], [x.evaluateSpotEntry, marketBuy()], [x.evaluateSpotExit, sell({ type: "LIMIT", limitPriceRaw: raw(990) })]]) assert.equal(reason(check(request, context({ rules: { tickBands } }))), "INVALID_INPUT"); assert.deepEqual(x.evaluateSpotExit(sell(), context({ rules: { tickBands } })), x.evaluateSpotExit(sell(), context()));
    assert.equal(x.tickAt(tickBands, raw(1000)), null); assert.equal(x.smallestSellableBudget(context({ rules: { tickBands } }).rules, raw(1000), raw(960)), null);
  }
  for (const flags of [[null], [1], [, "x"]]) for (const c of [context({ state: { cautions: flags } }), context({ policy: { ...policy, blockingCautions: flags } })]) assert.equal(reason(x.evaluateSpotEntry(limitBuy(), c)), "INVALID_INPUT", "a flag that cannot be read");
  for (const wrong of [undefined, null, 500, -1n]) assert.equal(x.smallestSellableBudget(context({ rules: { feePpm: wrong } }).rules, raw(1000), raw(960)), null);
});

test("bands that do not fit together are refused: a rounded price could be invalid in the band it lands in", () => {
  const list = (...b) => b.map(([from, tick]) => ({ minPriceRaw: krw(from), tickRaw: krw(tick) })), at110 = { quote: { bidRaw: raw(110), askRaw: raw(110) } };
  // A buy at 110 came out at 90, and a sell at 90 at 140. Neither price fits the tick that applies there.
  for (const tickBands of [list([0, 60], [100, 30]), list([0, 70], [100, 100]), list([100, 100], [0, 70]), list([7, 2])]) {
    for (const [check, request] of [[x.evaluateSpotEntry, limitBuy({ limitPriceRaw: raw(110), stopPriceRaw: raw(50) })], [x.evaluateSpotExit, sell({ type: "LIMIT", positionRaw: raw(200), quantityRaw: raw(200), limitPriceRaw: raw(90) })]]) assert.equal(reason(check(request, context({ rules: { tickBands }, ...at110 }))), "INVALID_INPUT");
    assert.equal(x.tickAt(tickBands, raw(110)), null);
  }
});

test("10,000 random band lists: every price a limit order gets fits the tick that applies at that price, and the smallest budget is always accepted", () => {
  const rand = mulberry32(20270101), pick = (n) => Math.floor(rand() * n), seen = { buy: 0, sell: 0, budget: 0, invalid: 0 };
  const fits = (rules, price) => price % x.tickAt(rules.tickBands, price) === 0n;
  for (let i = 0; i < 10_000; i += 1) {
    const unit = [1, 5, 10][pick(3)], tickBands = Array.from({ length: 1 + pick(4) }, (_, k) => ({ minPriceRaw: k === 0 ? 0n : krw(unit * (1 + pick(12)) * 10 * k), tickRaw: krw(unit * [1, 2, 3, 5][pick(4)]) }));
    const spoil = [{}, {}, {}, { feePpm: 1_000_000n }, { feePpm: 2_000_000n }, { maxTotalRaw: 1n }, { maxTotalRaw: krw(5_500) }, { minTotalRaw: 0n }][pick(8)];
    const price = raw((20 + rand() * 900).toFixed(4)), stopPriceRaw = (price * BigInt(40 + pick(50))) / 100n, facts = context({ rules: { tickBands, ...spoil }, quote: { bidRaw: price, askRaw: price } });
    const buy = x.evaluateSpotEntry(limitBuy({ limitPriceRaw: price, stopPriceRaw, budgetRaw: krw(30_000) }), facts), out = x.evaluateSpotExit(sell({ type: "LIMIT", positionRaw: raw(1000), quantityRaw: raw(1000), limitPriceRaw: price }), facts);
    if (buy.status === "FEASIBLE") { seen.buy += 1; assert.ok(fits(facts.rules, buy.order.priceRaw) && buy.order.priceRaw <= price); } else if (buy.reason === "INVALID_INPUT") seen.invalid += 1;
    if (out.status === "FEASIBLE") { seen.sell += 1; assert.ok(fits(facts.rules, out.order.priceRaw) && out.order.priceRaw >= price); }
    const least = x.smallestSellableBudget(facts.rules, price, stopPriceRaw);
    if (least !== null) { seen.budget += 1; assert.equal(reason(x.evaluateSpotEntry(limitBuy({ limitPriceRaw: price, stopPriceRaw, budgetRaw: least }), facts)), "FEASIBLE"); }
  }
  for (const [name, count] of Object.entries(seen)) assert.ok(count > 500, `${name} ${count}`);
});

test("the smallest budget refuses the same rules as the order check", () => {
  const ask = (rules) => x.smallestSellableBudget(context({ rules }).rules, raw(1000), raw(960));
  assert.ok(ask({}) > 0n);
  for (const rules of [{ feePpm: 1_000_000n }, { feePpm: 2_000_000n }, { maxTotalRaw: krw(1) }, { maxTotalRaw: undefined }, { minTotalRaw: 0n }, { minTotalRaw: 5_000 }]) { assert.equal(ask(rules), null); assert.equal(reason(x.evaluateSpotEntry(limitBuy(), context({ rules }))), "INVALID_INPUT"); }
  assert.equal(ask({ maxTotalRaw: krw(5_100) }), null, "an order that large is not accepted");
});

/** A bid is always on a tick, so this is the highest one at which the stop is reached. */
const bidAtStop = (stopPriceRaw) => stopPriceRaw - (stopPriceRaw % x.tickAt(bands, stopPriceRaw));

test("every feasible limit order of 4,000 random cases passes the existing constraint check and stays sellable at its stop", () => {
  const rand = mulberry32(20261230), seen = { FEASIBLE: 0, BLOCKED: 0 };
  for (let i = 0; i < 4_000; i += 1) {
    const price = raw((10 ** (rand() * 11 - 3)).toFixed(8)), step = [1n, raw(0.0001), raw(1)][i % 3], budgetRaw = raw((4_000 + rand() * 30_000).toFixed(2)), stopPriceRaw = (price * BigInt(Math.floor(80 + rand() * 19))) / 100n;
    const tick = x.tickAt(bands, price), quote = { bidRaw: price, askRaw: price }, rules = { quantityStepRaw: step };
    const r = x.evaluateSpotEntry(limitBuy({ budgetRaw, limitPriceRaw: price, stopPriceRaw }), context({ rules, quote })); seen[r.status] += 1;
    const least = x.smallestSellableBudget(context({ rules }).rules, price, stopPriceRaw);
    if (r.status === "BLOCKED") { if (r.reason === "UNSELLABLE_AT_STOP") assert.ok(least > budgetRaw, "the smallest sellable budget explains the refusal"); continue; }
    assert.ok(least <= budgetRaw); assert.ok(r.totalRaw + r.feeRaw <= budgetRaw); assert.ok(r.feeRaw * 1_000_000n >= r.totalRaw * 500n && (r.feeRaw - 1n) * 1_000_000n < r.totalRaw * 500n, "the fee is rounded up, by less than one unit");
    const check = x.validateExchangeConstraints({ symbol: MARKET, orderType: "LIMIT", qtyRaw: r.order.quantityRaw, priceRaw: r.order.priceRaw },
      { symbol: MARKET, minQtyRaw: 0n, maxQtyRaw: 10n ** 24n, qtyStepRaw: step, priceTickRaw: x.tickAt(bands, r.order.priceRaw), minNotionalRaw: krw(5_000) * x.SPOT_SCALE, effectiveAtMs: 0, expiresAtMs: NOW + 1 }, NOW);
    assert.equal(check.type, "ALLOW", `${check.reason} at ${price} tick ${tick}`);
    const out = x.evaluateSpotExit({ market: MARKET, type: "MARKET", positionRaw: r.quantityRaw, quantityRaw: r.quantityRaw }, context({ rules, quote: { bidRaw: bidAtStop(stopPriceRaw), askRaw: bidAtStop(stopPriceRaw) } }));
    assert.equal(out.status, "FEASIBLE", "what was bought can be sold at the first bid at or below the stop");
  }
  assert.ok(seen.FEASIBLE > 1_000 && seen.BLOCKED > 200, JSON.stringify(seen));
});

test("the smallest sellable budget is exact, and shows what a basket needs", () => {
  const { rules } = context(), least = x.smallestSellableBudget(rules, raw(1000), raw(960));
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: least }), context())), "FEASIBLE");
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: least - krw(1) }), context())), "UNSELLABLE_AT_STOP");
  assert.equal(least / x.SPOT_SCALE, 5_210n, "5,000 won is not enough with a 4 percent stop");
  assert.equal(x.smallestSellableBudget({ ...rules, quantityStepRaw: null }, raw(1000), raw(960)), null);
});

// Abnormal markets, as sequences. Each test states what the function decides and what it leaves to its caller (docs/LIVE_GAP_ASSESSMENT_20261031.md, E7).
const all = (positionRaw, change, o = {}) => x.evaluateSpotExit(sell({ positionRaw, quantityRaw: positionRaw, ...o }), context(change));

test("scenario: a fall through the stop. The promise holds down to the stop, not below it", () => {
  const held = x.evaluateSpotEntry(limitBuy({ budgetRaw: krw(5_300) }), context()).quantityRaw;
  assert.equal(reason(all(held, { quote: { bidRaw: raw(960), askRaw: raw(961) } })), "FEASIBLE", "at the stop");
  assert.equal(reason(all(held, { quote: { bidRaw: raw(900), askRaw: raw(901) } })), "BELOW_MINIMUM_TOTAL", "a gap past the stop strands a small position");
  const larger = x.evaluateSpotEntry(limitBuy(), context()).quantityRaw;
  assert.equal(reason(all(larger, { quote: { bidRaw: raw(260), askRaw: raw(261) } })), "FEASIBLE", "four times the minimum survives a fall of 74 percent");
  assert.equal(reason(all(larger, { quote: { bidRaw: raw(249), askRaw: raw(250) } })), "BELOW_MINIMUM_TOTAL");
});

test("scenario: partial fills. A buy that fills in part, or a sell that stops half way, can leave an unsellable rest", () => {
  const asked = x.evaluateSpotEntry(limitBuy(), context()).quantityRaw;
  assert.equal(reason(all(asked / 5n)), "BELOW_MINIMUM_TOTAL", "a fifth of a 20,000 won buy cannot be sold");
  let held = asked; const sold = [];
  for (const share of [40n, 45n]) { const part = (asked * share) / 100n; held -= part; sold.push(reason(all(held))); }
  assert.deepEqual(sold, ["FEASIBLE", "BELOW_MINIMUM_TOTAL"], "after 85 percent is sold the rest is stuck");
});

test("scenario: the feed freezes and comes back. Nothing is sent on an old price, and a held position waits", () => {
  const frozen = { quote: { observedAtMs: NOW - 60_000 } }, held = raw(20);
  assert.equal(reason(x.evaluateSpotEntry(limitBuy(), context(frozen))), "QUOTE_STALE"); assert.equal(reason(all(held, frozen)), "QUOTE_STALE");
  for (const book of [{ bidRaw: 0n }, { askRaw: 0n }, { bidRaw: raw(1001) }]) assert.equal(reason(all(held, { quote: book })), "BOOK_INVALID");
  assert.equal(reason(all(held)), "FEASIBLE");
});

test("scenario: a warning, then an end of trading, are announced while holding", () => {
  const held = raw(20), ends = NOW + DAY, state = { warning: true, tradingEndsAtMs: ends };
  assert.equal(reason(x.evaluateSpotEntry(limitBuy(), context({ state: { warning: true } }))), "MARKET_WARNING");
  assert.equal(reason(all(held, { state })), "FEASIBLE");
  const at = (nowMs) => ({ ...context({ state: { ...state, observedAtMs: nowMs }, quote: { observedAtMs: nowMs }, rules: { observedAtMs: nowMs } }), nowMs });
  assert.equal(reason(x.evaluateSpotExit(sell({ positionRaw: held }), at(ends - 1))), "FEASIBLE", "until the last moment"); assert.equal(reason(x.evaluateSpotExit(sell({ positionRaw: held }), at(ends))), "TRADING_ENDED");
});

test("scenario: the price crosses a tick band and the venue changes its rules while holding", () => {
  const held = raw(2), quote = { bidRaw: raw(9_995), askRaw: raw(10_000) };
  assert.equal(all(held, { quote }, { type: "LIMIT", limitPriceRaw: raw(9_991) }).order.priceRaw, raw(9_995)); assert.equal(all(held, { quote }, { type: "LIMIT", limitPriceRaw: raw(9_996) }).order.priceRaw, raw(10_000));
  assert.equal(all(held, { quote }, { type: "LIMIT", limitPriceRaw: raw(10_001) }).order.priceRaw, raw(10_010));
  assert.equal(reason(all(raw(6))), "FEASIBLE"); assert.equal(reason(all(raw(6), { rules: { minTotalRaw: krw(10_000) } })), "BELOW_MINIMUM_TOTAL", "a higher minimum strands what was fine before");
  const coarse = all(raw(6.7), { rules: { quantityStepRaw: raw(1) } }); assert.equal(coarse.order.quantityRaw, raw(6)); assert.equal(coarse.dustRaw, raw(0.7), "a coarser step leaves dust, and says so");
});

test("a stop between two ticks counts as the tick below it, because no bid lies in between", () => {
  const all = (q, bid) => reason(x.evaluateSpotExit(sell({ positionRaw: q, quantityRaw: q }), context({ quote: { bidRaw: bid, askRaw: bid } })));
  for (const [price, stop, bid] of [["105", "100.9", "100"], ["150", "142.5", "142"], ["1.05", "1.009", "1"], ["5050", "5008", "5005"]]) {
    const facts = context({ quote: { bidRaw: raw(price), askRaw: raw(price) } }), request = (budgetRaw) => limitBuy({ limitPriceRaw: raw(price), stopPriceRaw: raw(stop), budgetRaw }), least = x.smallestSellableBudget(facts.rules, raw(price), raw(stop));
    assert.equal(bidAtStop(raw(stop)), raw(bid)); assert.equal(least, x.smallestSellableBudget(facts.rules, raw(price), raw(bid)));
    const bought = x.evaluateSpotEntry(request(least), facts); assert.equal(bought.status, "FEASIBLE"); assert.equal(all(bought.quantityRaw, raw(bid)), "FEASIBLE", `${price} at ${bid}`);
    assert.equal(reason(x.evaluateSpotEntry(request(least - 1n), facts)), "UNSELLABLE_AT_STOP", "not one unit more than needed");
    const market = marketBuy({ maxSlippageBps: 0n, stopPriceRaw: raw(stop), budgetRaw: least - krw(2) }); assert.equal(reason(x.evaluateSpotEntry(market, facts)), "UNSELLABLE_AT_STOP");
  }
});

test("a stop no tick band covers, or below the first tick, cannot be promised", () => {
  const rules = { tickBands: [{ minPriceRaw: raw(100), tickRaw: raw(1) }] }, facts = context({ rules }), big = krw(200_000);
  for (const buy of [limitBuy, marketBuy]) { assert.equal(reason(x.evaluateSpotEntry(buy({ budgetRaw: big, stopPriceRaw: raw(50) }), facts)), "TICK_UNKNOWN"); assert.equal(reason(x.evaluateSpotEntry(buy({ budgetRaw: big, stopPriceRaw: raw(100) }), facts)), "FEASIBLE"); }
  assert.equal(x.smallestSellableBudget(facts.rules, raw(1000), raw(50)), null);
  const coarse = context({ rules: { tickBands: [{ minPriceRaw: 0n, tickRaw: raw(1) }] } }); assert.equal(reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: big, stopPriceRaw: raw(0.5) }), coarse)), "UNSELLABLE_AT_STOP"); assert.equal(x.smallestSellableBudget(coarse.rules, raw(1000), raw(0.5)), null);
});

test("a buy that would make the whole position too large for one sell at the stop is refused", () => {
  const near = (held) => reason(x.evaluateSpotEntry(limitBuy({ heldRaw: raw(held) }), context())); // one sell holds 1,000,000,000 won, 1,041,666.66 pieces at 960
  assert.equal(near(1_041_600), "FEASIBLE"); assert.equal(near(1_041_660), "UNSELLABLE_AT_STOP");
  const exact = (won) => reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: krw(20_010), heldRaw: raw(980) }), context({ rules: { maxTotalRaw: krw(won) } }))); assert.equal(exact(960_000), "FEASIBLE", "1,000 pieces at 960"); assert.equal(exact(959_999), "UNSELLABLE_AT_STOP");
});

test("limits a mutation run found unprotected: slippage of everything, a remainder worth less at the bid, a fraction below one step", () => {
  for (const maxSlippageBps of [10_000n, 20_000n, -1n]) assert.equal(reason(x.evaluateSpotEntry(marketBuy({ maxSlippageBps }), context())), "INVALID_INPUT");
  assert.equal(reason(x.evaluateSpotExit(sell({ type: "LIMIT", limitPriceRaw: raw(2_000), quantityRaw: raw(16) }), context())), "REMAINDER_UNSELLABLE", "four left are worth 8,000 won at the limit, but 3,996 at the bid");
  const whole = context({ rules: { quantityStepRaw: raw(1) } }), few = (held) => reason(x.evaluateSpotEntry(limitBuy({ budgetRaw: krw(5_100), stopPriceRaw: raw(900), heldRaw: raw(held) }), whole));
  assert.equal(few(0.9), "UNSELLABLE_AT_STOP", "5.9 pieces sell as 5"); assert.equal(few(1), "FEASIBLE");
});

test("the exact edges: the oldest allowed fact, the largest order, a remainder with a fraction of a step, a band below zero", () => {
  assert.equal(reason(x.evaluateSpotExit(sell(), context({ quote: { observedAtMs: NOW - 5_000 } }))), "FEASIBLE"); assert.equal(reason(x.evaluateSpotExit(sell(), context({ quote: { observedAtMs: NOW - 5_001 } }))), "QUOTE_STALE");
  const most = { rules: { maxTotalRaw: krw(19_980) } }; assert.equal(reason(x.evaluateSpotExit(sell(), context(most))), "FEASIBLE", "20 at 999"); assert.equal(reason(x.evaluateSpotExit(sell({ positionRaw: raw(20.1), quantityRaw: raw(20.1) }), context(most))), "ABOVE_MAXIMUM_TOTAL");
  const buyMost = (won) => reason(x.evaluateSpotEntry(marketBuy({ budgetRaw: krw(20_010) }), context({ rules: { maxTotalRaw: krw(won) } }))); assert.equal(buyMost(20_000), "FEASIBLE", "20,000 won and the fee"); assert.equal(buyMost(19_999), "ABOVE_MAXIMUM_TOTAL");
  const whole = { rules: { quantityStepRaw: raw(1) } }; assert.equal(reason(x.evaluateSpotExit(sell({ positionRaw: raw(15.9), quantityRaw: raw(10) }), context(whole))), "REMAINDER_UNSELLABLE", "5.9 left sell as 5, worth 4,995"); assert.equal(reason(x.evaluateSpotExit(sell({ positionRaw: raw(16), quantityRaw: raw(10) }), context(whole))), "FEASIBLE");
  assert.equal(reason(x.evaluateSpotEntry(limitBuy({ limitPriceRaw: raw(900), stopPriceRaw: raw(900) }), context())), reason(x.evaluateSpotEntry(limitBuy({ limitPriceRaw: raw(900), stopPriceRaw: raw(901) }), context())), "a stop at the waiting limit itself"); assert.notEqual(reason(x.evaluateSpotEntry(limitBuy({ limitPriceRaw: raw(900), stopPriceRaw: raw(900) }), context())), "FEASIBLE");
  assert.equal(x.tickAt([{ minPriceRaw: -raw(10), tickRaw: raw(1) }], raw(5)), null);
});

// Found by changing every operator of the compiled file one at a time: the code was right here, but no test would have noticed the check going missing.
test("a check that can go missing unnoticed: warning flags, order kinds, prices and ages of the wrong kind", () => {
  const entry = (o, c = {}) => reason(x.evaluateSpotEntry(o, context(c))), exit = (o, c = {}) => reason(x.evaluateSpotExit(sell(o), context(c)));
  for (const warning of [undefined, null, 0, "", "no"]) { assert.equal(entry(limitBuy(), { state: { warning } }), "INVALID_INPUT", `warning ${String(warning)}`); assert.equal(exit({}, { state: { warning } }), "FEASIBLE", "a warning never stops a sale, so one that cannot be read does not either"); assert.equal(exit({ type: "LIMIT", limitPriceRaw: raw(1000) }, { state: { warning } }), "INVALID_INPUT"); }
  for (const cautions of [undefined, null, "PRICE_FLUCTUATIONS", [1]]) { assert.equal(entry(limitBuy(), { state: { cautions } }), "INVALID_INPUT"); assert.equal(entry(limitBuy(), { policy: { ...policy, blockingCautions: cautions } }), "INVALID_INPUT"); for (const o of [{ state: { cautions } }, { policy: { ...policy, blockingCautions: cautions } }]) { assert.equal(exit({}, o), "FEASIBLE"); assert.equal(entry(marketBuy(), o), "INVALID_INPUT"); } }
  for (const market of ["", " "]) assert.equal(reason(x.evaluateSpotEntry(limitBuy({ market }), context({ rules: { market }, state: { market }, quote: { market } }))), "INVALID_INPUT", "a market without a name");
  for (const type of ["STOP", undefined, null]) assert.equal(exit({ type }), "INVALID_INPUT", `sell of kind ${type}`);
  for (const limitPriceRaw of [undefined, 0n, -1n, 999]) assert.equal(exit({ type: "LIMIT", limitPriceRaw }), "INVALID_INPUT"); assert.equal(exit({ limitPriceRaw: raw(999) }), "INVALID_INPUT", "a market sell has no limit");
  assert.equal(entry(marketBuy({ limitPriceRaw: raw(1000) })), "INVALID_INPUT", "a market buy has no limit"); for (const maxSlippageBps of [undefined, 100, "100"]) assert.equal(entry(marketBuy({ maxSlippageBps })), "INVALID_INPUT");
  for (const key of ["maxRulesAgeMs", "maxMarketStateAgeMs", "maxQuoteAgeMs"]) assert.notEqual(exit({}, { policy: { ...policy, [key]: 0 }, rules: { observedAtMs: NOW }, state: { observedAtMs: NOW }, quote: { observedAtMs: NOW } }), "FEASIBLE", `${key} of zero allows nothing`);
  for (const observedAtMs of [NOW - 0.5, -1, null]) assert.notEqual(exit({}, { quote: { observedAtMs } }), "FEASIBLE"); assert.equal(exit({}, { nowMs: NOW + 0.5 }), "INVALID_INPUT");
  const high = { rules: { tickBands: [{ minPriceRaw: raw(100), tickRaw: raw(1) }] } }; assert.equal(exit({ type: "LIMIT", limitPriceRaw: raw(50) }, high), "TICK_UNKNOWN"); assert.equal(entry(limitBuy({ limitPriceRaw: raw(50), stopPriceRaw: raw(150) }), high), "TICK_UNKNOWN");
  assert.equal(entry(limitBuy({ limitPriceRaw: raw(100), stopPriceRaw: raw(95) }), { rules: { currentTickRaw: raw(1) }, quote: { bidRaw: raw(99.9), askRaw: raw(100) } }), "FEASIBLE", "the published tick of the ask side");
  for (const price of [5, "100", null, undefined]) assert.equal(x.tickAt(bands, price), null);
});

test("the exact edges of a remainder, a free market, one allowed amount and the smallest budget", () => {
  const part = (positionRaw, quantityRaw, price) => x.evaluateSpotExit(sell({ positionRaw, quantityRaw }), context({ rules: { quantityStepRaw: raw(1) }, quote: { bidRaw: raw(price), askRaw: raw(price) } }));
  assert.equal(reason(part(raw(15), raw(10), 1000)), "FEASIBLE", "5 left are worth exactly the minimum"); const one = part(raw(3), raw(2), 5000); assert.equal(one.status, "FEASIBLE", "one step left is a position"); assert.equal(one.dustRaw, 0n);
  assert.equal(reason(part(raw(3), raw(2), 4995)), "REMAINDER_UNSELLABLE", "one step left that is too small to sell");
  const free = x.evaluateSpotEntry(limitBuy(), context({ rules: { feePpm: 0n } })); assert.equal(free.feeRaw, 0n); assert.equal(free.quantityRaw, raw(20));
  assert.equal(reason(x.evaluateSpotExit(sell(), context({ rules: { minTotalRaw: krw(19_980), maxTotalRaw: krw(19_980) } }))), "FEASIBLE", "one single amount is allowed");
  const least = (rules, price, stop) => x.smallestSellableBudget(context({ rules }).rules, price, stop);
  for (const quantityStepRaw of [0n, -1n, 1, undefined]) assert.equal(least({ quantityStepRaw }, raw(1000), raw(960)), null); for (const stop of [raw(1000), raw(1001), 0n, -raw(1), undefined]) assert.equal(least({}, raw(1000), stop), null, String(stop)); assert.equal(least({}, undefined, raw(960)), null);
  const whole = { quantityStepRaw: raw(1) }; assert.equal(least({ ...whole, maxTotalRaw: krw(6_000) }, raw(1000), raw(960)), krw(6_003), "6 pieces at 1,000 and the fee, exactly the largest order"); assert.equal(least({ ...whole, maxTotalRaw: krw(5_999) }, raw(1000), raw(960)), null);
});

test("a market buy may fill better than its worst price, and even then one sell at the stop has to take all of it", () => {
  const buy = (held, won, slip, o = {}) => x.evaluateSpotEntry(marketBuy({ heldRaw: raw(held), budgetRaw: krw(won), maxSlippageBps: slip, ...o }), context());
  assert.equal(reason(buy(1_041_648, 20_000, 1000n)), "UNSELLABLE_AT_STOP"); assert.equal(reason(buy(600_000, 450_000_000, 500n)), "UNSELLABLE_AT_STOP"); assert.equal(reason(buy(1_041_600, 20_000, 1000n)), "FEASIBLE");
  const rand = mulberry32(3), seen = { FEASIBLE: 0, UNSELLABLE_AT_STOP: 0 };
  for (let i = 0; i < 4_000; i += 1) {
    const held = 1_041_666 - Math.floor(rand() * 120), r = buy(held, 6_000 + Math.floor(rand() * 90_000), BigInt(Math.floor(rand() * 1_500))), why = reason(r); seen[why] += 1; if (why !== "FEASIBLE") continue;
    for (const fill of [961, 980, 1000]) { const all = raw(held) + (r.order.amountRaw * x.SPOT_SCALE) / krw(fill), out = x.evaluateSpotExit(sell({ positionRaw: all, quantityRaw: all }), context({ quote: { bidRaw: raw(960), askRaw: raw(961) } })); assert.equal(out.status, "FEASIBLE", `${held} filled at ${fill}`); }
  }
  assert.ok(seen.FEASIBLE > 500 && seen.UNSELLABLE_AT_STOP > 500, JSON.stringify(seen));
});

test("whole pieces only, KRW markets only, and a price text is a text", () => {
  const whole = context({ rules: { quantityStepRaw: raw(1) } }); assert.equal(x.evaluateSpotEntry(marketBuy(), whole).quantityRaw, raw(19), "19.79 pieces at the worst price");
  const dear = context({ rules: { quantityStepRaw: raw(1) }, quote: { bidRaw: raw(9_990), askRaw: raw(10_000) } }); assert.equal(reason(x.evaluateSpotEntry(marketBuy({ budgetRaw: krw(6_000), stopPriceRaw: raw(9_000), heldRaw: raw(1) }), dear)), "UNSELLABLE_AT_STOP", "buys not one piece");
  for (const market of ["BTC-ETH", "USDT-BTC", "KRW-", "krw-btc", "KRW-BTC "]) { const facts = context({ rules: { market }, state: { market }, quote: { market } }); assert.equal(reason(x.evaluateSpotEntry(limitBuy({ market }), facts)), "INVALID_INPUT", market); assert.equal(reason(x.evaluateSpotExit(sell({ market }), facts)), "INVALID_INPUT"); }
  for (const text of [["5000"], 5000, 5000n, { toString: () => "7" }, Symbol("s"), null, undefined]) assert.equal(x.spotRaw(text), null);
});
