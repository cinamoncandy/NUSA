"use strict";
// Invented prices only.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js");
const { UPBIT_KRW_SPOT_SPEC: spec } = require("../dist/apps/cloud/src/researchVenueSpec.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const NOW = 1_800_000_000_000, DAY = 86_400_000, S = x.SPOT_SCALE, raw = (n) => x.spotRaw(n.toFixed(8)), krw = (n) => BigInt(n) * S;
const bands = spec.tickBands.value.map(({ minPrice, tick }) => ({ minPriceRaw: raw(minPrice), tickRaw: raw(tick) })), ample = krw(1_000_000_000);
const setup = ({ bid = 100, ask = bid + 1, rules = {}, state = {}, asks, bids } = {}) => {
  const market = "KRW-AAA", context = {
    rules: { market, tickBands: [{ minPriceRaw: 0n, tickRaw: S }], quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: ample, feePpm: 500n, observedAtMs: NOW, ...rules },
    state: { market, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: NOW, ...state }, quote: { market, bidRaw: raw(bid), askRaw: raw(ask), observedAtMs: NOW },
    policy: { maxRulesAgeMs: DAY, maxMarketStateAgeMs: DAY, maxQuoteAgeMs: 5_000, blockingCautions: ["PRICE"] }, nowMs: NOW };
  const levels = (list) => list.map(([price, quantity]) => ({ priceRaw: raw(price), quantityRaw: raw(quantity) }));
  return { context, book: { market, asks: levels(asks ?? [[ask, 100_000_000]]), bids: levels(bids ?? [[bid, 100_000_000]]), observedAtMs: NOW } };
};
const open = { freeCashRaw: ample, maxOrderRaw: ample, maxPositionRaw: ample, exposureLeftRaw: ample, maxLossRaw: ample, lossLeftRaw: ample };
const ask = (limits = {}, o = {}) => ({ market: "KRW-AAA", stopPriceRaw: krw(96), latestExitAtMs: NOW + DAY, maxSlippageBps: 0n, exitSlippageBps: 0n, gapBps: 0n, maxDepthShareBps: 10_000n, heldRaw: 0n, heldCostRaw: 0n, limits: { ...open, ...limits }, ...o });
const size = (request, world = setup()) => x.sizeSpotEntry(request, world.context, world.book);
const why = (r) => [r.status, r.reason, r.limit].filter(Boolean).join(" ");

// Recomputed here from the venue's side, not with the module's own helpers.
const sellAll = (quantity, price, step, feePpm) => { const q = quantity - (quantity % step), gross = (q * price) / S; return gross - (gross * feePpm + 999_999n) / 1_000_000n; };

test("the loss limit gives the amount, by hand", () => {
  // bid = ask = 100, stop 96, no slippage, no fee: each KRW spent loses 4 percent, so a loss of 1,000 allows 25,000.
  const world = setup({ bid: 100, ask: 100, rules: { feePpm: 0n } }), r = size(ask({ maxLossRaw: krw(1_000) }), world);
  assert.equal(r.status, "SIZED"); assert.equal(r.boundBy, "MAX_LOSS"); assert.ok(r.budgetRaw === krw(25_000) || r.budgetRaw === krw(24_999)); assert.ok(r.lossAtStopRaw <= krw(1_000) && r.lossAtStopRaw > krw(999));
  // With 0.05 percent on both sides and a sell 1 percent below the stop: 1.0005 - 0.96 * 0.99 * 0.9995 = 0.0505752 per KRW.
  const costs = size(ask({ maxLossRaw: krw(1_000) }, { exitSlippageBps: 100n, gapBps: 1_000n }), setup({ bid: 100, ask: 100 }));
  assert.equal(costs.feasible.totalRaw / S, 19_772n); assert.ok(costs.lossAtGapRaw > krw(2_700) && costs.lossAtGapRaw < krw(2_800), "ten percent below the stop loses more than the limit, and is said");
});

test("a loss of exactly the limit is allowed, one unit less is not", () => {
  const a = krw(20_000), back = sellAll((a * S) / krw(101), krw(96), 1n, 500n), loss = a + krw(10) - back;
  for (const name of ["maxLossRaw", "lossLeftRaw"]) { assert.equal(size(ask({ [name]: loss })).feasible.totalRaw, a); assert.equal(size(ask({ [name]: loss })).lossAtStopRaw, loss); assert.equal(size(ask({ [name]: loss - 1n })).feasible.totalRaw, a - S); }
  assert.deepEqual(size(ask({}, { stopPriceRaw: null })), { status: "BLOCKED", reason: "STOP_MISSING", limit: null }); assert.deepEqual(size(ask(), setup({ state: { warning: true } })), { status: "BLOCKED", reason: "MARKET_WARNING", limit: null });
});

test("each limit binds alone, and is named", () => {
  const book = { asks: [[101, 300], [102, 1_000]], bids: [[100, 400], [99, 1_000]] };
  for (const [name, limits, o, world, amount] of [
    ["FREE_CASH", { freeCashRaw: krw(20_010) }, {}, {}, 20_000n], ["MAX_ORDER", { maxOrderRaw: krw(20_000) }, {}, {}, 20_000n], ["MAX_POSITION", { maxPositionRaw: krw(20_000) }, {}, {}, 20_000n], ["EXPOSURE_LEFT", { exposureLeftRaw: krw(20_000) }, {}, {}, 20_000n],
    ["MAX_POSITION", { maxPositionRaw: krw(50_000) }, { heldRaw: krw(300), heldCostRaw: krw(30_000) }, {}, 20_000n], ["ENTRY_DEPTH", {}, {}, { asks: book.asks }, 30_300n], ["ENTRY_DEPTH", {}, { maxDepthShareBps: 5_000n }, { asks: book.asks }, 15_150n],
    ["ENTRY_DEPTH", {}, { maxSlippageBps: 100n }, { asks: book.asks }, 132_300n], ["EXIT_DEPTH", {}, {}, { bids: book.bids }, 40_400n], ["EXIT_DEPTH", {}, { exitSlippageBps: 100n, gapBps: 100n }, { bids: book.bids }, 141_400n], ["VENUE_MAXIMUM", {}, {}, { rules: { maxTotalRaw: krw(30_000) } }, 30_000n],
    ["VENUE_MAXIMUM", {}, { heldRaw: krw(100), heldCostRaw: krw(10_000) }, { rules: { maxTotalRaw: krw(30_000) } }, 20_400n],
  ]) { const r = size(ask(limits, o), setup(world)); assert.equal(`${r.boundBy} ${r.feasible?.totalRaw / S}`, `${name} ${amount}`); }
  const from = size(ask({ lossLeftRaw: krw(1_000) })), whole = size(ask({ maxLossRaw: krw(1_000) })); assert.equal(from.boundBy, "LOSS_LEFT"); assert.equal(from.budgetRaw, whole.budgetRaw, "with nothing held both losses are the same");
});

test("a size too small for the venue or for the stop is blocked with the limit that caused it, never raised", () => {
  assert.equal(why(size(ask({ maxOrderRaw: krw(4_999) }))), "BLOCKED BELOW_MINIMUM_TOTAL MAX_ORDER"); assert.equal(why(size(ask({ maxOrderRaw: krw(5_100) }))), "BLOCKED UNSELLABLE_AT_STOP MAX_ORDER");
  // 5,300 is worth 5,037 at the stop and 4,986 half a percent below it, where the limits still claim to hold.
  assert.equal(size(ask({ maxOrderRaw: krw(5_300) })).status, "SIZED"); assert.equal(why(size(ask({ maxOrderRaw: krw(5_300) }, { exitSlippageBps: 100n, gapBps: 100n }))), "BLOCKED UNSELLABLE_AT_STOP MAX_ORDER");
  assert.equal(why(size(ask({ maxLossRaw: krw(100) }))), "BLOCKED BELOW_MINIMUM_TOTAL MAX_LOSS"); assert.equal(why(size(ask({ maxLossRaw: 0n }))), "BLOCKED NO_ROOM MAX_LOSS"); assert.equal(why(size(ask({ freeCashRaw: 0n }))), "BLOCKED NO_ROOM FREE_CASH");
  assert.equal(why(size(ask({ maxPositionRaw: krw(20_000) }, { heldRaw: krw(300), heldCostRaw: krw(30_000) }))), "BLOCKED NO_ROOM MAX_POSITION");
});

test("without a stop there is no size, and the checks before an order still hold", () => {
  assert.equal(why(size(ask({}, { stopPriceRaw: null }))), "BLOCKED STOP_MISSING"); assert.equal(why(size(ask({}, { stopPriceRaw: krw(100) }))), "BLOCKED STOP_ALREADY_REACHED"); assert.equal(why(size(ask(), setup({ state: { warning: true } }))), "BLOCKED MARKET_WARNING");
  assert.equal(why(size(ask(), setup({ state: { cautions: ["PRICE"] } }))), "BLOCKED MARKET_CAUTION"); assert.equal(why(size(ask(), setup({ state: { tradingEndsAtMs: NOW + 1 } }))), "BLOCKED TRADING_ENDS_BEFORE_EXIT");
  // The stop has a known price step, the worst counted exit below it has none: no limit is the cause.
  assert.deepEqual(size(ask({}, { exitSlippageBps: 100n, gapBps: 100n }), setup({ rules: { tickBands: [{ minPriceRaw: krw(96), tickRaw: S }] } })), { status: "BLOCKED", reason: "TICK_UNKNOWN", limit: null });
  assert.equal(why(size(ask(), setup({ rules: { quantityStepRaw: null } }))), "BLOCKED QUANTITY_STEP_UNKNOWN");
  assert.equal(why(size(ask(), setup({ rules: { tickBands: [{ minPriceRaw: krw(97), tickRaw: S }] } }))), "BLOCKED TICK_UNKNOWN"); const old = setup(); old.context.nowMs = NOW + 5_001; assert.equal(why(size(ask(), old)), "BLOCKED QUOTE_STALE");
});

test("the book must be whole and be the one the quote came from", () => {
  const good = setup(); for (const change of [{ market: "KRW-BBB" }, { observedAtMs: NOW - 1 }, { asks: setup({ ask: 102 }).book.asks }, { bids: setup({ bid: 99 }).book.bids }]) assert.equal(why(x.sizeSpotEntry(ask(), good.context, { ...good.book, ...change })), "BLOCKED BOOK_MISMATCH");
  const level = good.book.asks[0]; for (const asks of [undefined, [], [null], new Array(1), [level, level], [{ ...level, quantityRaw: 0n }], [{ ...level, priceRaw: 101 }], [{ ...level, quantityRaw: 5 }]]) assert.equal(why(x.sizeSpotEntry(ask(), good.context, { ...good.book, asks })), "BLOCKED BOOK_INVALID");
  const bid = good.book.bids[0]; for (const bids of [[], [bid, bid], [bid, { ...bid, priceRaw: bid.priceRaw + 1n }], [bid, { ...bid, priceRaw: 0n }]]) assert.equal(why(x.sizeSpotEntry(ask(), good.context, { ...good.book, bids })), "BLOCKED BOOK_INVALID"); for (const b of [null, undefined, 3]) assert.equal(why(x.sizeSpotEntry(ask(), good.context, b)), "BLOCKED BOOK_INVALID");
});

test("broken requests and limits are refused with a reason, not an exception", () => {
  const { context, book } = setup(), bad = [undefined, null, 5, "5", [5n], -1n, NaN];
  for (const key of ["maxSlippageBps", "exitSlippageBps", "gapBps", "maxDepthShareBps", "heldRaw", "heldCostRaw"]) for (const value of bad) assert.equal(why(x.sizeSpotEntry(ask({}, { [key]: value }), context, book)), "BLOCKED INVALID_INPUT", key);
  for (const key of Object.keys(open)) for (const value of bad) assert.equal(why(x.sizeSpotEntry(ask({ [key]: value }), context, book)), "BLOCKED INVALID_INPUT", key);
  for (const o of [{ maxSlippageBps: 10_000n }, { exitSlippageBps: 10_000n, gapBps: 10_000n }, { exitSlippageBps: 5n, gapBps: 4n }, { maxDepthShareBps: 0n }, { maxDepthShareBps: 10_001n }, { heldRaw: 1n }, { heldRaw: 1n, heldCostRaw: undefined }, { heldRaw: undefined, heldCostRaw: 1n }, { heldCostRaw: 1n }, { stopPriceRaw: 0n }, { stopPriceRaw: 96 }, { stopPriceRaw: undefined }, { latestExitAtMs: NOW }, { limits: null }]) assert.equal(why(x.sizeSpotEntry(ask({}, o), context, book)), "BLOCKED INVALID_INPUT");
  for (const value of [null, undefined, 1]) { assert.equal(why(x.sizeSpotEntry(value, context, book)), "BLOCKED INVALID_INPUT"); assert.equal(why(x.sizeSpotEntry(ask(), value, book)), "BLOCKED INVALID_INPUT"); } assert.ok(Object.isFrozen(size(ask())) && Object.isFrozen(size(ask({ maxLossRaw: 0n }))));
});

test("random worlds: no fill within the stated slippage loses more than the limits, and one KRW more would break the named one", () => {
  const random = mulberry32(20270102), pick = (list) => list[Math.floor(random() * list.length)]; let sized = 0; const named = new Set();
  for (let i = 0; i < 6_000; i += 1) {
    const mid = raw(10 ** (random() * 7 - 1)), tick = x.tickAt(bands, mid), bidRaw = mid - (mid % tick), askRaw = bidRaw + tick * BigInt(pick([1, 1, 2])); if (bidRaw === 0n || askRaw % x.tickAt(bands, askRaw) !== 0n) continue;
    const step = pick([1n, 1n, 10_000n, S]), world = setup({ rules: { tickBands: bands, quantityStepRaw: step } }), { context } = world, depth = (sign, best) => { const t = x.tickAt(bands, best); let p = best; const out = []; for (let k = 0; k < 5 && p > 0n; k += 1, p += sign * t) out.push({ priceRaw: p, quantityRaw: (krw(Math.ceil(random() * 400_000)) * S) / p + 1n }); return out; };
    context.quote = { ...context.quote, bidRaw, askRaw }; const book = { market: "KRW-AAA", observedAtMs: NOW, asks: depth(1n, askRaw), bids: depth(-1n, bidRaw) };
    const holds = random() < 0.4, heldRaw = holds ? ((krw(Math.ceil(random() * 50_000)) * S) / bidRaw / step) * step + (random() < 0.3 ? step / 3n : 0n) : 0n, heldCostRaw = heldRaw === 0n ? 0n : (((heldRaw * bidRaw) / S) * BigInt(900 + Math.floor(random() * 200))) / 1_000n + 1n, limit = (top) => krw(Math.ceil(random() * top));
    const limits = { freeCashRaw: limit(300_000), maxOrderRaw: limit(300_000), maxPositionRaw: limit(400_000), exposureLeftRaw: limit(300_000), maxLossRaw: limit(20_000), lossLeftRaw: limit(20_000) };
    const request = ask({}, { limits, heldRaw, heldCostRaw, stopPriceRaw: (bidRaw * BigInt(850 + Math.floor(random() * 145))) / 1_000n, maxSlippageBps: BigInt(Math.floor(random() * 100)), exitSlippageBps: BigInt(Math.floor(random() * 200)), gapBps: 1_000n, maxDepthShareBps: pick([1_000n, 5_000n, 10_000n]) });
    const r = x.sizeSpotEntry(request, context, book); if (r.status !== "SIZED") { if (r.limit !== null) named.add(r.limit); continue; }
    sized += 1; named.add(r.boundBy); const amount = r.feasible.totalRaw, spent = amount + (amount * 500n + 999_999n) / 1_000_000n, stopBid = request.stopPriceRaw - (request.stopPriceRaw % x.tickAt(bands, request.stopPriceRaw)), exit = (stopBid * (10_000n - request.exitSlippageBps)) / 10_000n, worst = (askRaw * (10_000n + request.maxSlippageBps) + 9_999n) / 10_000n;
    assert.ok(spent <= limits.freeCashRaw && r.budgetRaw === spent); assert.ok(amount <= limits.maxOrderRaw && amount <= limits.exposureLeftRaw);
    for (const fill of [askRaw, (askRaw + worst) / 2n, worst]) {
      const bought = ((amount * S) / fill / step) * step, back = sellAll(heldRaw + bought, exit, step, 500n), now = (heldRaw * bidRaw) / S; assert.ok(((heldRaw + bought) * bidRaw) / S <= limits.maxPositionRaw);
      assert.ok(heldCostRaw + spent - back <= limits.maxLossRaw, "whole position"); assert.ok(now + spent - back <= limits.lossLeftRaw, "from now on"); assert.ok(heldCostRaw + spent - back <= r.lossAtStopRaw, "the reported loss is the worst one"); if (fill === worst) assert.equal(r.lossAtStopRaw, heldCostRaw + spent - back);
    }
    // What the worst fill leaves can be sold in one order at the stop and at the worst counted exit.
    const least = heldRaw + ((amount * S) / worst / step) * step; for (const price of [stopBid, exit - (exit % x.tickAt(bands, exit))]) { const at = { ...context, quote: { ...context.quote, bidRaw: price, askRaw: price + x.tickAt(bands, price) } }; assert.equal(x.evaluateSpotExit({ market: "KRW-AAA", type: "MARKET", positionRaw: least, quantityRaw: least - (least % step) }, at).status, "FEASIBLE"); }
    // The book can fill it within the slippage: walk the levels.
    let left = amount; for (const l of book.asks) if (l.priceRaw <= worst) left -= (l.priceRaw * l.quantityRaw) / S; assert.ok(left <= 0n);
    const more = amount + S, fee = (a) => (a * 500n + 999_999n) / 1_000_000n, back = (a) => sellAll(heldRaw + ((a * S) / worst / step) * step, exit, step, 500n), sum = (list, ok, of) => (list.filter(ok).reduce((t, l) => t + of(l), 0n) * request.maxDepthShareBps) / 10_000n;
    const broken = { FREE_CASH: more + fee(more) > limits.freeCashRaw, MAX_ORDER: more > limits.maxOrderRaw, MAX_POSITION: (heldRaw * bidRaw) / S + more > limits.maxPositionRaw, EXPOSURE_LEFT: more > limits.exposureLeftRaw, MAX_LOSS: heldCostRaw + more + fee(more) - back(more) > limits.maxLossRaw, LOSS_LEFT: (heldRaw * bidRaw) / S + more + fee(more) - back(more) > limits.lossLeftRaw,
      ENTRY_DEPTH: more > sum(book.asks, (l) => l.priceRaw <= worst, (l) => (l.priceRaw * l.quantityRaw) / S), EXIT_DEPTH: heldRaw + (more * S) / askRaw > sum(book.bids, (l) => l.priceRaw * 10_000n >= bidRaw * (10_000n - request.exitSlippageBps), (l) => l.quantityRaw) };
    assert.equal(broken[r.boundBy], true, r.boundBy);
  }
  assert.ok(sized > 1_500, String(sized)); for (const name of ["FREE_CASH", "MAX_ORDER", "MAX_POSITION", "EXPOSURE_LEFT", "MAX_LOSS", "LOSS_LEFT", "ENTRY_DEPTH", "EXIT_DEPTH"]) assert.ok(named.has(name), name);
});

test("from a signal to orders over three rounds: a part fill, a top-up inside the same loss limit, and the stop", () => {
  const limits = { maxLossRaw: krw(1_000), lossLeftRaw: krw(2_000), maxPositionRaw: krw(50_000) }, FEE = 500n; let cash = krw(100_000), held = 0n, cost = 0n;
  const round = (bid, signal) => {
    const world = setup({ bid }), sized = signal ? size(ask({ ...limits, freeCashRaw: cash }, { heldRaw: held, heldCostRaw: cost, maxSlippageBps: 50n, exitSlippageBps: 50n, gapBps: 1_000n }), world) : null;
    const targetRaw = !signal ? 0n : sized.status === "SIZED" ? sized.targetRaw : (held * raw(bid)) / S;
    return { sized, plan: x.planSpotRebalance({ freeCashRaw: cash, legs: [{ market: "KRW-AAA", targetRaw, positionRaw: held, stopPriceRaw: krw(96), latestExitAtMs: NOW + DAY, context: world.context }], toleranceRaw: krw(100), maxSlippageBps: 50n, maxOrders: 1 }) };
  };
  const one = round(100, true), order = one.plan.orders[0]; assert.equal(order.feasible.totalRaw, one.sized.feasible.totalRaw, "the planner orders exactly the sized amount");
  // Two fifths of the order fill at the ask.
  const part = (order.feasible.totalRaw * 2n) / 5n, paid = part + (part * FEE) / 1_000_000n; held = (part * S) / krw(101); cost = paid; cash -= paid;
  const two = round(100, true); assert.equal(two.sized.boundBy, "MAX_LOSS"); const rest = two.plan.orders[0].feasible.totalRaw; assert.ok(rest < order.feasible.totalRaw); held += (rest * S) / krw(101); const paid2 = rest + (rest * FEE) / 1_000_000n + 1n; cost += paid2; cash -= paid2;
  assert.ok(cost - sellAll(held, krw(96) * 9_950n / 10_000n, 1n, FEE) <= limits.maxLossRaw, "both parts together stay inside the limit");
  // The price falls without reaching the stop: the loss already taken leaves no room to buy more.
  const three = round(97, true); assert.equal(three.sized.status, "BLOCKED"); assert.equal(three.sized.limit, "MAX_LOSS"); assert.equal(three.plan.orders.length, 0);
  const out = round(95, false); assert.equal(out.plan.orders[0].side, "SELL"); assert.equal(out.plan.orders[0].feasible.quantityRaw, held);
});
