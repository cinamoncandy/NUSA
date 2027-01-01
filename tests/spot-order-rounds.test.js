"use strict";
// The rounds an order needs from the first buy to the last sale, as a table another implementation can run too (tests/fixtures/spot-order-rounds/scenarios.json).
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js"), table = require("./fixtures/spot-order-rounds/scenarios.json");
const NOW = Date.UTC(2001, 0, 1), DAY = 86_400_000, { rules, defaults } = table;
const raw = (text) => { const v = x.spotRaw(text); assert.notEqual(v, null, `not a plain decimal: ${text}`); return v; };

function planOf(round) {
  const legs = round.legs.map(({ market, price, target, held, stop = defaults.stop, warning = false, quoteAgeMs = 0 }) => ({
    market, targetRaw: raw(target), positionRaw: raw(held), stopPriceRaw: raw(stop), latestExitAtMs: NOW + DAY,
    context: price === null ? null : {
      rules: { market, tickBands: [{ minPriceRaw: 0n, tickRaw: raw(rules.tick) }], quantityStepRaw: raw(rules.quantityStep), minTotalRaw: raw(rules.minTotal), maxTotalRaw: raw(rules.maxTotal), feePpm: BigInt(rules.feePpm), observedAtMs: NOW },
      state: { market, warning, cautions: [], tradingEndsAtMs: null, observedAtMs: NOW }, quote: { market, bidRaw: raw(price), askRaw: raw(price), observedAtMs: NOW - quoteAgeMs },
      policy: { maxRulesAgeMs: DAY, maxMarketStateAgeMs: DAY, maxQuoteAgeMs: rules.maxQuoteAgeMs, blockingCautions: [] }, nowMs: NOW } }));
  return x.planSpotRebalance({ freeCashRaw: raw(round.cash), legs, toleranceRaw: raw(defaults.tolerance), maxSlippageBps: BigInt(defaults.maxSlippageBps), maxOrders: defaults.maxOrders });
}

for (const { id, rounds } of table.scenarios) test(`${id}: every round gives the written orders, and the cash and holdings add up`, () => {
  let cash = null; const held = new Map();
  rounds.forEach((round, n) => {
    const at = `${id} round ${n + 1}`, plan = planOf(round);
    assert.deepEqual(plan.legs.map((l) => [l.status, l.side, l.reason].filter(Boolean).join(" ")), round.outcomes, at);
    assert.deepEqual(plan.orders.map((o) => [o.market, o.side, o.side === "BUY" ? o.feasible.order.amountRaw : o.feasible.order.quantityRaw]), round.orders.map((o) => [o.market, o.side, raw(o.side === "BUY" ? o.amount : o.quantity)]), at);
    assert.equal(plan.complete, round.complete === true, `${at} complete`);
    // The table itself: what a round starts with is what the fills before it left.
    const total = raw(round.cash) + raw(round.reserved ?? "0"); if (cash === null) cash = total; assert.equal(total, cash, `${at} cash`);
    for (const l of round.legs) { if (!held.has(l.market)) held.set(l.market, raw(l.held)); assert.equal(raw(l.held), held.get(l.market), `${at} holding of ${l.market}`); }
    if (round.wrongCall !== undefined) assert.equal(round.fills, undefined, `${at} a wrong call is not carried out`);
    for (const f of round.fills ?? []) {
      const sign = f.side === "BUY" ? 1n : -1n, value = raw(f.value), fee = raw(f.fee); assert.equal(fee, (value * BigInt(rules.feePpm)) / 1_000_000n, `${at} fee`);
      held.set(f.market, held.get(f.market) + sign * raw(f.quantity)); cash -= sign * value + fee; assert.ok(held.get(f.market) >= 0n && cash >= 0n, `${at} nothing below zero`);
    }
  });
});

test("the table names each scenario once and holds the callers' mistakes that matter", () => {
  const ids = table.scenarios.map((s) => s.id); assert.equal(new Set(ids).size, ids.length); assert.ok(table.scenarios.every((s) => s.text && s.rounds.length > 1));
  assert.deepEqual(table.scenarios.filter((s) => s.rounds.some((r) => r.wrongCall)).map((s) => s.id), ["BUY_STILL_OPEN", "SELL_STILL_OPEN", "HOLDING_LEFT_OUT", "STOP_REACHED", "PRICE_FALLS_DURING_HOLD"]);
});
