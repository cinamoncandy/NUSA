"use strict";
// What is remembered between two rounds: partly filled, late, cancelled and never sent orders, and a restart at any point. Every price is invented.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js"), { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const S = x.SPOT_SCALE, krw = (n) => BigInt(n) * S, MIN = 60_000, NOW = Date.UTC(2001, 0, 8), A = "KRW-AAA", EMPTY = x.EMPTY_SPOT_STRATEGY_MEMORY;
const opens = { stop: { priceRaw: krw(970), watch: "QUOTE" }, holdUntilMs: NOW + 60 * MIN }, flat = { action: "FLAT" };
const outcome = (exit, signalAtMs = null) => ({ strategyId: "S", market: A, exit, noEntry: null, entry: signalAtMs === null ? null : { signalAtMs, size: {}, opens } }), seen = (heldRaw, buyFirstFillAtMs, buyEnded) => ({ heldRaw, buyFirstFillAtMs, buyEnded });
const bought = () => x.rememberSpotRound(EMPTY, outcome(flat, NOW), true), open = (more = {}) => ({ openedAtMs: NOW + 5, ...opens, exiting: null, ...more });

test("a buy: its stop is kept from before it is sent, and becomes the stop of the holding with the first fill", () => {
  const sent = bought(); assert.deepEqual(sent, { opened: null, lastEntrySignalAtMs: null, buying: { signalAtMs: NOW, ...opens } });
  const part = x.rememberSpotFills(sent, seen(krw(1), NOW + 5, false)); assert.deepEqual(part, { opened: open(), lastEntrySignalAtMs: NOW, buying: sent.buying });
  const full = x.rememberSpotFills(part, seen(krw(3), NOW + 5, true)); assert.deepEqual(full, { opened: open(), lastEntrySignalAtMs: NOW, buying: null }); assert.deepEqual(x.rememberSpotFills(full, seen(krw(3), NOW + 5, true)), full, "the same facts twice"); assert.deepEqual(x.rememberSpotFills(full, seen(krw(3), null, true)), full);
  assert.equal(x.rememberSpotFills(part, seen(krw(3), NOW + 2, true)).opened.openedAtMs, NOW + 2, "an earlier fill that became known later"); assert.equal(x.rememberSpotFills(part, seen(krw(3), NOW + 9, true)).opened.openedAtMs, NOW + 5);
  assert.deepEqual(x.rememberSpotRound(EMPTY, outcome(flat, NOW), false), EMPTY, "sized, but no order in this round"); assert.deepEqual(x.rememberSpotRound(EMPTY, outcome(flat), false), EMPTY);
});

test("a buy that ended without a fill leaves the signal unused; one that filled and was sold again does not", () => {
  assert.deepEqual(x.rememberSpotFills(bought(), seen(0n, null, true)), EMPTY); assert.deepEqual(x.rememberSpotFills(bought(), seen(0n, null, false)), bought(), "not known whether more can come");
  assert.deepEqual(x.rememberSpotFills(bought(), seen(0n, NOW + 5, true)), { opened: null, lastEntrySignalAtMs: NOW, buying: null }, "bought and sold before anyone looked");
  const late = x.rememberSpotFills(x.rememberSpotFills(bought(), seen(0n, NOW + 5, false)), seen(krw(2), NOW + 5, true)); assert.deepEqual(late.opened, open(), "a rest that fills after the first part was sold still has its stop");
  assert.equal(x.rememberSpotFills({ ...bought(), lastEntrySignalAtMs: NOW + 1 }, seen(krw(1), NOW + 5, true)).lastEntrySignalAtMs, NOW + 1, "never back to an older signal");
});

test("a reason to sell stays, the first one, until nothing is held", () => {
  const held = { opened: open(), lastEntrySignalAtMs: NOW, buying: null }, exit = (reason) => outcome({ action: "EXIT", reason }), selling = x.rememberSpotRound(held, exit("STOP_REACHED"), false);
  assert.deepEqual(selling.opened, open({ exiting: "STOP_REACHED" })); for (const next of [exit("STRATEGY_EXIT"), outcome({ action: "HOLD", stopWatched: true }), outcome({ action: "UNKNOWN", reason: "QUOTE_STALE" })]) assert.deepEqual(x.rememberSpotRound(selling, next, false), selling);
  assert.deepEqual(x.rememberSpotFills(selling, seen(krw(1), null, true)), selling, "a part sold"); assert.deepEqual(x.rememberSpotFills(selling, seen(0n, null, true)), { opened: null, lastEntrySignalAtMs: NOW, buying: null });
  assert.deepEqual(x.rememberSpotRound(EMPTY, exit("STRATEGY_EXIT"), false), EMPTY, "a holding whose memory is lost"); assert.deepEqual(x.rememberSpotFills(EMPTY, seen(krw(1), null, true)), EMPTY, "no stop is made up for it");
});

test("what cannot be is refused", () => {
  const held = { opened: open(), lastEntrySignalAtMs: NOW, buying: null }; assert.throws(() => x.rememberSpotRound(EMPTY, outcome(flat), true), /NOTHING_WAS_SIZED/); assert.throws(() => x.rememberSpotRound(bought(), outcome(flat, NOW + 1), true), /BUY_STILL_OPEN/); assert.throws(() => x.rememberSpotRound(held, outcome(flat, NOW + 1), true), /ALREADY_HELD/);
  for (const bad of [seen(-1n, null, true), seen(1, null, true), seen(0n, -1, true), seen(0n, undefined, true), seen(0n, NaN, true), seen(0n, null, null), seen(0n, null, undefined)]) assert.throws(() => x.rememberSpotFills(EMPTY, bad), /FILLS_INVALID/);
});

test("restarts at any point, orders in pieces, late and never sent: every holding has the stop of its own buy, no signal buys twice, and a sale once begun ends at nothing", () => {
  const facts = (bidRaw, nowMs, positionRaw, orderInFlight) => ({ market: A, positionRaw, orderInFlight, maxHoldingRaw: krw(1_000_000), tradingEndsAtMs: null, context: { rules: { market: A, tickBands: [{ minPriceRaw: 0n, tickRaw: S }], quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: krw(1_000_000_000), feePpm: 500n, observedAtMs: nowMs }, state: { market: A, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: nowMs }, quote: { market: A, bidRaw, askRaw: bidRaw + S, observedAtMs: nowMs }, policy: { maxRulesAgeMs: MIN, maxMarketStateAgeMs: MIN, maxQuoteAgeMs: 5_000, blockingCautions: [] }, nowMs },
    book: { market: A, asks: [{ priceRaw: bidRaw + S, quantityRaw: krw(1_000_000) }], bids: [{ priceRaw: bidRaw, quantityRaw: krw(1_000_000) }], observedAtMs: nowMs } });
  const count = { buys: 0, unfilled: 0, unsent: 0, pieces: 0, restarts: 0, lateFill: 0, stops: 0, ended: 0, tries: 0 };
  const store = (memory) => JSON.parse(JSON.stringify(memory, (_k, v) => (typeof v === "bigint" ? `big:${v}` : v)), (_k, v) => (typeof v === "string" && v.startsWith("big:") ? BigInt(v.slice(4)) : v));
  for (let run = 0; run < 150; run += 1) {
    const random = mulberry32(run + 1), filled = new Map(); let stored = store(EMPTY), heldRaw = 0n, order = null, truth = null, price = 1_000, signal = null, selling = false;
    const look = () => { const buy = order?.side === "BUY" ? order : null; stored = store(x.rememberSpotFills(stored, { heldRaw, buyFirstFillAtMs: buy?.firstFillAtMs ?? null, buyEnded: buy === null || buy.ended })); if (order?.ended) order = null; };
    for (let i = 0; i < 120; i += 1) {
      const nowMs = NOW + i * MIN; price = Math.max(200, Math.round(price * (1 + (random() - 0.5) * 0.03)));
      // The venue: a piece, all, an end with what is there, or silence.
      if (order !== null && !order.ended) { const r = random(), move = r < 0.3 ? order.leftRaw / 3n : r < 0.7 ? order.leftRaw : 0n;
        if (move > 0n) { if (order.side === "BUY") { if (heldRaw === 0n) truth = order.signalAtMs; heldRaw += move; if (order.firstFillAtMs === null) { order.firstFillAtMs = nowMs; assert.ok(!filled.has(order.signalAtMs), "a signal bought twice"); filled.set(order.signalAtMs, true); } } else heldRaw -= move; order.leftRaw -= move; if (order.leftRaw > 0n) count.pieces += 1; if (i - order.round > 1) count.lateFill += 1; }
        if (order.leftRaw === 0n || r > 0.85) { order.ended = true; if (order.side === "BUY" && order.firstFillAtMs === null) count.unfilled += 1; } }
      if (random() < 0.15) count.restarts += 1; else if (random() < 0.9) look(); // not every change is seen at once
      if (random() < 0.15 || order !== null) look(); // and always once before a round while an order was out, as after a restart
      if (random() < 0.3) signal = { action: "BUY", signalAtMs: nowMs, entryFromMs: nowMs, stop: { priceRaw: krw(Math.floor(price * 0.98)), watch: "QUOTE" }, holdUntilMs: nowMs + 20 * MIN };
      const memory = stored, r = x.planSpotSignals({ nowMs, maxQuoteAgeMs: 5_000, exitLeadMs: 0, strategies: [{ strategyId: "S", sellsBySignal: false, maxAnswerAgeMs: MIN, maxEntryDelayMs: 5 * MIN, horizonMs: 60 * MIN, maxOrderRaw: krw(100_000), maxLossRaw: krw(5_000), parts: [{ market: A, heldRaw, opened: memory.opened, lastEntrySignalAtMs: memory.lastEntrySignalAtMs, signal }] }], markets: [facts(krw(price), nowMs, heldRaw, order !== null)], freeCashRaw: krw(1_000_000), maxExposureRaw: krw(1_000_000), lossLeftRaw: krw(1_000_000), maxSlippageBps: 0n, exitSlippageBps: 100n, gapBps: 1_000n, maxDepthShareBps: 5_000n, toleranceRaw: 0n, maxOrders: 5 });
      if (heldRaw > 0n) { assert.notEqual(memory.opened, null, "a holding without memory"); assert.equal(r.parts[0].exit.action === "UNKNOWN", false); assert.equal(memory.lastEntrySignalAtMs, truth, "the stop belongs to another buy"); if (selling) assert.equal(r.parts[0].exit.action, "EXIT", "a sale once begun goes on"); } else { assert.equal(memory.opened, null); selling = false; }
      const leg = r.plan.plan.legs.find((l) => l.status === "ORDER"), buys = leg?.side === "BUY"; if (buys && memory.buying === null && filled.size > 0) count.tries += 1;
      stored = store(x.rememberSpotRound(memory, r.parts[0], buys)); // stored first
      if (r.parts[0].exit.action === "EXIT") { selling = true; count[r.parts[0].exit.reason === "STOP_REACHED" ? "stops" : "ended"] += 1; }
      if (leg === undefined) continue;
      if (buys && random() < 0.1) { count.unsent += 1; order = { side: "BUY", signalAtMs: r.parts[0].entry.signalAtMs, leftRaw: 0n, firstFillAtMs: null, ended: true, round: i }; continue; } // the process died between storing and sending
      if (buys) { count.buys += 1; assert.ok(!filled.has(r.parts[0].entry.signalAtMs)); }
      order = { side: leg.side, signalAtMs: r.parts[0].entry?.signalAtMs ?? null, leftRaw: buys ? (leg.feasible.totalRaw * S) / krw(price + 1) : leg.feasible.order.quantityRaw, firstFillAtMs: null, ended: false, round: i };
    }
  }
  for (const [k, n] of Object.entries(count)) assert.ok(n >= 50, `${k} ${JSON.stringify(count)}`);
});
