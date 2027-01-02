"use strict";
// Invented prices only.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const S = x.SPOT_SCALE, krw = (n) => BigInt(n) * S, NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000, MARKET = "KRW-AAA";
const holding = (o = {}) => ({ market: MARKET, heldRaw: krw(300), openedAtMs: NOW - DAY, stopPriceRaw: krw(96), holdUntilMs: NOW + DAY, strategyExit: false, tradingEndsAtMs: null, exitLeadMs: DAY, exiting: null, ...o });
const quote = (bid = 100, o = {}) => ({ market: MARKET, bidRaw: krw(bid), askRaw: krw(bid + 1), observedAtMs: NOW, ...o });
const clock = { nowMs: NOW, maxQuoteAgeMs: 5_000 };
// Given as rest arguments so that an undefined quote or clock really arrives as undefined.
const say = (h, ...given) => { const r = x.decideSpotExit(h, given.length > 0 ? given[0] : quote(), given.length > 1 ? given[1] : clock); assert.ok(Object.isFrozen(r)); return [r.action, r.reason].filter(Boolean).join(" "); };

test("each reason to sell, at its exact edge", () => {
  assert.equal(say(holding()), "HOLD"); assert.equal(say(holding(), quote(97)), "HOLD"); assert.equal(say(holding(), quote(96)), "EXIT STOP_REACHED"); assert.equal(say(holding(), quote(80)), "EXIT STOP_REACHED");
  assert.equal(say(holding(), quote(96, { bidRaw: krw(96) + 1n })), "HOLD"); assert.equal(say(holding(), quote(95, { askRaw: krw(200) })), "EXIT STOP_REACHED", "the bid counts, not the ask");
  assert.equal(say(holding({ holdUntilMs: NOW + 1 })), "HOLD"); assert.equal(say(holding({ holdUntilMs: NOW })), "EXIT MAX_HOLD_REACHED"); assert.equal(say(holding({ holdUntilMs: null })), "HOLD"); assert.equal(say(holding({ strategyExit: true })), "EXIT STRATEGY_EXIT");
  assert.equal(say(holding({ tradingEndsAtMs: NOW + DAY + 1 })), "HOLD"); assert.equal(say(holding({ tradingEndsAtMs: NOW + DAY })), "EXIT TRADING_ENDS"); assert.equal(say(holding({ tradingEndsAtMs: NOW + 1, exitLeadMs: 0 })), "HOLD"); assert.equal(say(holding({ tradingEndsAtMs: NOW, exitLeadMs: 0 })), "EXIT TRADING_ENDS");
  assert.equal(say(holding({ openedAtMs: NOW }), quote(96)), "EXIT STOP_REACHED"); assert.equal(say(holding({ openedAtMs: NOW })), "HOLD"); for (const reason of ["STOP_REACHED", "STRATEGY_EXIT", "MAX_HOLD_REACHED", "TRADING_ENDS"]) assert.equal(say(holding({ exiting: reason })), `EXIT ${reason}`, "goes on although the price is back");
  assert.equal(say(holding({ heldRaw: 0n, exiting: "STOP_REACHED" }), quote(80)), "FLAT"); assert.equal(say(holding({ heldRaw: 1n }), quote(80)), "EXIT STOP_REACHED");
});

test("a position without a stop says so, and needs no quote", () => {
  assert.deepEqual(x.decideSpotExit(holding(), quote(), clock), { action: "HOLD", stopWatched: true });
  for (const q of [quote(1), null]) assert.deepEqual(x.decideSpotExit(holding({ stopPriceRaw: null }), q, clock), { action: "HOLD", stopWatched: false });
});

test("missing or old data is UNKNOWN, never HOLD", () => {
  assert.equal(say(holding(), null), "UNKNOWN QUOTE_MISSING"); assert.equal(say(holding(), quote(100, { observedAtMs: NOW - 5_000 })), "HOLD"); assert.equal(say(holding(), quote(100, { observedAtMs: NOW - 5_001 })), "UNKNOWN QUOTE_STALE"); assert.equal(say(holding(), quote(80, { observedAtMs: NOW + 1 })), "UNKNOWN QUOTE_STALE");
  assert.equal(say(holding(), quote(80, { market: "KRW-BBB" })), "UNKNOWN MARKET_MISMATCH"); assert.equal(say(holding({ strategyExit: null })), "UNKNOWN STRATEGY_UNKNOWN");
  for (const o of [{ bidRaw: 0n }, { askRaw: 0n }, { bidRaw: krw(95), askRaw: krw(94) }, { bidRaw: 95 }]) assert.equal(say(holding(), quote(95, o)), "UNKNOWN BOOK_INVALID"); assert.equal(say(holding(), quote(96, { askRaw: krw(96) })), "EXIT STOP_REACHED");
  // The stop was seen as reached while the position was held: that stays true however old it is. The order check still refuses to send on an old quote.
  assert.equal(say(holding(), quote(95, { observedAtMs: NOW - 3_600_000 })), "EXIT STOP_REACHED"); assert.equal(say(holding(), quote(95, { observedAtMs: NOW - DAY })), "EXIT STOP_REACHED"); assert.equal(say(holding(), quote(95, { observedAtMs: NOW - DAY - 1 })), "UNKNOWN QUOTE_BEFORE_ENTRY");
});

test("one certain reason is enough, whatever else is missing or broken", () => {
  for (const q of [null, quote(100, { observedAtMs: 0 }), "broken"]) { assert.equal(say(holding({ holdUntilMs: NOW }), q), "EXIT MAX_HOLD_REACHED"); assert.equal(say(holding({ tradingEndsAtMs: NOW }), q), "EXIT TRADING_ENDS"); assert.equal(say(holding({ strategyExit: true }), q), "EXIT STRATEGY_EXIT"); assert.equal(say(holding({ exiting: "MAX_HOLD_REACHED" }), q), "EXIT MAX_HOLD_REACHED"); }
  assert.equal(say(holding({ holdUntilMs: "x", tradingEndsAtMs: "x", exitLeadMs: "x", strategyExit: "x", exiting: "x" }), quote(95)), "EXIT STOP_REACHED"); assert.equal(say(holding({ stopPriceRaw: 96, holdUntilMs: NOW })), "EXIT MAX_HOLD_REACHED"); assert.equal(say(holding({ tradingEndsAtMs: NOW, exitLeadMs: -1 })), "EXIT TRADING_ENDS");
  assert.equal(say(holding({ strategyExit: true }), quote(), null), "EXIT STRATEGY_EXIT"); assert.equal(say(holding({ exiting: "STOP_REACHED" }), quote(), undefined), "EXIT STOP_REACHED");
});

test("broken input is a reason, not an exception, and never HOLD", () => {
  const bad = [undefined, 5, "5", [5n], -1n, NaN, {}, true];
  for (const [key, wrong] of [["market", bad], ["heldRaw", bad], ["openedAtMs", [undefined, null, "5", -1, 1.5, NOW + 1, 5n]], ["stopPriceRaw", [...bad, 0n]], ["holdUntilMs", [undefined, "5", -1, 1.5, NaN, 5n]], ["strategyExit", [undefined, "true", 1, 0]], ["tradingEndsAtMs", [undefined, "5", -1, NaN]], ["exitLeadMs", [undefined, null, "5", -1, NaN]], ["exiting", [undefined, "", "OTHER", true, ["STOP_REACHED"]]]])
    for (const value of wrong) assert.equal(say(holding({ [key]: value })), "UNKNOWN INVALID_INPUT", `${key} ${String(value)}`);
  assert.equal(say(holding({ market: "BTC-AAA" })), "UNKNOWN INVALID_INPUT"); for (const h of [null, undefined, 3, "x"]) assert.equal(say(h), "UNKNOWN INVALID_INPUT");
  for (const c of [null, undefined, {}, { nowMs: NOW }, { ...clock, nowMs: -1 }, { ...clock, nowMs: "5" }, { ...clock, maxQuoteAgeMs: -1 }]) assert.equal(say(holding(), quote(), c), "UNKNOWN INVALID_INPUT"); for (const q of [undefined, 3, {}, quote(100, { observedAtMs: "5" })]) assert.equal(say(holding(), q), "UNKNOWN INVALID_INPUT");
});

// One small account against an invented venue. Every round: read, decide, size, plan, fill a part, remember.
test("from a signal to an empty account: size, buy, part fills, gaps in the quotes, and the sale", () => {
  const random = mulberry32(5), pick = (list) => list[Math.floor(random() * list.length)], FEE = 500n, fee = (v) => (v * FEE + 999_999n) / 1_000_000n, count = {}, stops = []; let kept = 0;
  for (let run = 0; run < 400; run += 1) {
    const stop = krw(96), maxLossRaw = krw(1_000 + Math.floor(random() * 2_000)), openAt = NOW + run * DAY * 3, until = openAt + 60 * MIN; let cash = krw(200_000), held = 0n, cost = 0n, opened = null, exiting = null, bid = 100, unread = false;
    for (let step = 0; step < 150; step += 1) {
      const now = openAt + step * MIN; bid = Math.max(60, bid + pick(step < 3 ? [0] : [-1, -1, 0, 0, 1])); const lost = random() < 0.2; unread = lost;
      const context = { rules: { market: MARKET, tickBands: [{ minPriceRaw: 0n, tickRaw: S }], quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: krw(1_000_000_000), feePpm: FEE, observedAtMs: now }, state: { market: MARKET, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: now },
        quote: { market: MARKET, bidRaw: krw(bid), askRaw: krw(bid + 1), observedAtMs: now }, policy: { maxRulesAgeMs: DAY, maxMarketStateAgeMs: DAY, maxQuoteAgeMs: 5_000, blockingCautions: [] }, nowMs: now }, q = lost ? null : context.quote;
      const decision = x.decideSpotExit({ market: MARKET, heldRaw: held, openedAtMs: opened ?? now, stopPriceRaw: stop, holdUntilMs: until, strategyExit: false, tradingEndsAtMs: null, exitLeadMs: 0, exiting }, q, { nowMs: now, maxQuoteAgeMs: 5_000 });
      count[decision.action] = (count[decision.action] ?? 0) + 1;
      if (held > 0n && !lost && krw(bid) <= stop) assert.equal(decision.action, "EXIT"); if (held > 0n && now >= until) assert.equal(decision.action, "EXIT"); if (exiting !== null && held > 0n) assert.equal(decision.reason, exiting, "a sale once begun goes on");
      if (decision.action === "EXIT") { if (exiting === null) { exiting = decision.reason; stops.push(exiting); } } else if (decision.action === "FLAT") { if (exiting !== null) break; }
      let target = (held * krw(bid)) / S;
      if (decision.action === "EXIT") target = 0n;
      else if (decision.action !== "UNKNOWN" && !lost && now < until && step < 10) { const sized = x.sizeSpotEntry({ market: MARKET, stopPriceRaw: stop, latestExitAtMs: until, maxSlippageBps: 0n, exitSlippageBps: 0n, gapBps: 0n, maxDepthShareBps: 10_000n, heldRaw: held, heldCostRaw: cost, limits: { freeCashRaw: cash, maxOrderRaw: krw(100_000), maxPositionRaw: krw(100_000), exposureLeftRaw: krw(100_000), maxLossRaw, lossLeftRaw: krw(10_000) } }, context, { market: MARKET, observedAtMs: now, asks: [{ priceRaw: krw(bid + 1), quantityRaw: krw(1_000_000) }], bids: [{ priceRaw: krw(bid), quantityRaw: krw(1_000_000) }] }); if (sized.status === "SIZED") target = sized.targetRaw; }
      const plan = x.planSpotRebalance({ freeCashRaw: cash, legs: [{ market: MARKET, targetRaw: target, positionRaw: held, stopPriceRaw: stop, latestExitAtMs: Math.max(until, now + 1), context: lost ? null : context }], toleranceRaw: krw(1), maxSlippageBps: 0n, maxOrders: 1 });
      if (lost || decision.action === "UNKNOWN") assert.equal(plan.orders.length, 0); if (decision.action === "EXIT") assert.ok(plan.orders.every((o) => o.side === "SELL"), "never buys while selling");
      const order = plan.orders[0]; if (order === undefined) { if (decision.action === "EXIT" && !lost) { assert.equal(plan.legs[0].reason, "BELOW_MINIMUM_TOTAL", "only a rest too small for the venue stays"); } continue; }
      if (order.side === "BUY") { const amount = pick([order.feasible.totalRaw, order.feasible.totalRaw / 2n, 0n]); if (amount === 0n) continue; held += (amount * S) / krw(bid + 1); cost += amount + fee(amount); cash -= amount + fee(amount); opened ??= now; assert.ok(cost - ((held * stop) / S - fee((held * stop) / S)) <= maxLossRaw, "bought inside the loss limit"); }
      else { const part = pick([order.feasible.quantityRaw, order.feasible.quantityRaw / 2n, 0n]); held -= part; const got = (part * krw(bid)) / S; cash += got - fee(got); if (held === 0n) { cost = 0n; } }
      assert.ok(cash >= 0n && held >= 0n);
    }
    if (held > 0n) { kept += 1; assert.notEqual(exiting, null); assert.ok((held * krw(bid)) / S < krw(5_000), `a sellable rest was left${unread ? " unread" : ""}`); }
  }
  for (const a of ["FLAT", "HOLD", "EXIT", "UNKNOWN"]) assert.ok(count[a] > 100, `${a} ${count[a]}`); for (const r of ["STOP_REACHED", "MAX_HOLD_REACHED"]) assert.ok(stops.includes(r), r);
  assert.ok(kept > 0, "a part sale can leave a rest that is too small to sell: reported, not hidden");
});

test("a stop that the quote shows is certain, whatever is wrong with the age limit; a quote from now needs no time of opening", () => {
  for (const maxQuoteAgeMs of [undefined, null, -1, NaN, "5"]) { const c = { nowMs: NOW, maxQuoteAgeMs }; assert.equal(say(holding(), quote(96), c), "EXIT STOP_REACHED"); assert.equal(say(holding(), quote(80, { observedAtMs: NOW - 60_000 }), c), "EXIT STOP_REACHED"); assert.equal(say(holding(), quote(97), c), "UNKNOWN INVALID_INPUT"); assert.equal(say(holding(), null, c), "UNKNOWN INVALID_INPUT"); }
  for (const openedAtMs of [undefined, null, "5", -1, NOW + 1]) { assert.equal(say(holding({ openedAtMs }), quote(96)), "EXIT STOP_REACHED"); assert.equal(say(holding({ openedAtMs }), quote(97)), "UNKNOWN INVALID_INPUT"); assert.equal(say(holding({ openedAtMs }), quote(80, { observedAtMs: NOW - 1 })), "UNKNOWN INVALID_INPUT", "it may be from before the purchase"); assert.equal(say(holding({ openedAtMs }), null), "UNKNOWN INVALID_INPUT"); }
  assert.equal(say(holding(), quote(80, { observedAtMs: NOW - DAY - 1 })), "UNKNOWN QUOTE_BEFORE_ENTRY"); assert.equal(say(holding({ stopPriceRaw: 0n }), quote(80)), "UNKNOWN INVALID_INPUT");
});
