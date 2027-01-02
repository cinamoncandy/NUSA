"use strict";
// What may still be lost today, from the ledger and the prices of now. All entries, prices and the venue are invented.
const { test, assert, mulberry32, x, contracts, storage, S, krw, MIN, HOUR, NOW, A, B, total, Venue, Account, buy, say } = require("./helpers/spot-invented-account.js");
const { paperTradingDayKey } = require("../dist/apps/cloud/src/paperTradingDay.js");
const MIDNIGHT = Date.UTC(2001, 0, 8, 15), LIMIT = krw(1_000), iso = (ms) => new Date(ms).toISOString();
let made = 0; const entry = (side, coins, won, at, more = {}) => ({ id: `e${made += 1}`, walletId: "w", strategyId: "S", symbol: A, side, baseQtyRaw: BigInt(coins) * S, quoteQtyRaw: krw(won), ts: iso(at), createdAt: iso(at), ...more });
/** Holdings as the ledger itself adds them up, unless the case is that they differ. */
const heldOf = (entries) => { const held = new Map(); for (const e of entries) { const key = JSON.stringify([e.strategyId, e.symbol]); held.set(key, (held.get(key) ?? 0n) + (e.side === "BUY" ? e.baseQtyRaw : -e.baseQtyRaw)); } return [...held].map(([key, heldRaw]) => ({ strategyId: JSON.parse(key)[0], market: JSON.parse(key)[1], heldRaw, buy: null })); };
const left = (entries, { bid = 1_000, read = {}, ...more } = {}) => x.spotLossLeft({ accountId: "w", entries, read: { holdings: heldOf(entries), inFlight: [], neverSent: [], bookings: [], feeUnknown: [], ...read }, bids: bid === null ? [] : [{ market: A, bidRaw: krw(bid) }, { market: B, bidRaw: krw(500) }], nowMs: NOW + HOUR, dayLimitRaw: LIMIT, fillWithinMs: MIN, ...more });
const won = ({ leftRaw, why, realizedRaw, openLossRaw }) => [leftRaw, realizedRaw, openLossRaw].map((r) => (r === null ? null : Number(r / S))).concat(why ?? []);

test("by hand: what was lost in sales, and what the holdings are below their price", () => {
  const bought = entry("BUY", 10, 10_005, NOW);
  assert.deepEqual(won(left([])), [1_000, 0, 0]);
  assert.deepEqual(won(left([bought])), [995, 0, 5], "the fee of the buy is lost at once");
  assert.deepEqual(won(left([bought], { bid: 950 })), [495, 0, 505]); assert.deepEqual(won(left([bought], { bid: 1_100 })), [1_000, 0, 0]); assert.deepEqual(won(left([bought], { bid: 800 })), [0, 0, 2_005], "never below nothing");
  assert.deepEqual(won(left([bought, entry("SELL", 4, 3_602, NOW + MIN)], { bid: 950 })), [297, -400, 303], "a part is sold with its part of the cost");
  const gain = [bought, entry("SELL", 10, 10_605, NOW + MIN)]; assert.deepEqual(won(left(gain)), [1_000, 600, 0], "a gain never raises the limit");
  assert.deepEqual(won(left([...gain, entry("BUY", 10, 10_000, NOW + 2 * MIN), entry("SELL", 10, 9_100, NOW + 3 * MIN)])), [700, -300, 0], "and makes up for a loss of the same day");
  assert.deepEqual(won(left([bought, entry("BUY", 10, 10_000, NOW, { strategyId: "T" }), entry("BUY", 20, 12_000, NOW, { symbol: B })], { bid: 1_020 })), [0, 0, 2_000], "a holding that is above its price makes up for nothing");
  assert.deepEqual(won(left([bought, entry("BUY", 10, 9_000, NOW, { strategyId: "T" }), entry("SELL", 10, 9_500, NOW + MIN)])), [495, -505, 0], "each strategy has its own cost");
  assert.deepEqual(won(left([entry("SELL", 10, 9_505, NOW + MIN), bought])), [500, -500, 0], "the order of the entries is their time");
});

test("the day is the Korean one, and a sale made just before midnight cannot hide its loss in the old day", () => {
  assert.notEqual(paperTradingDayKey(MIDNIGHT - 1), paperTradingDayKey(MIDNIGHT));
  const at = (sold, now, brings = 9_505) => won(left([entry("BUY", 10, 10_005, NOW), entry("SELL", 10, brings, sold)], { nowMs: now }))[1];
  for (const [sold, now, lost] of [[MIDNIGHT - 1, MIDNIGHT - 1, -500], [MIDNIGHT - MIN - 1, MIDNIGHT, 0], [MIDNIGHT - MIN, MIDNIGHT, -500], [MIDNIGHT, MIDNIGHT, -500], [MIDNIGHT, MIDNIGHT + 24 * HOUR - 1, -500], [MIDNIGHT, MIDNIGHT + 24 * HOUR, 0], [MIDNIGHT + HOUR, MIDNIGHT - MIN, -500]]) assert.equal(at(sold, now), lost, `${iso(sold)} at ${iso(now)}`);
  assert.equal(at(MIDNIGHT - MIN, MIDNIGHT, 10_505), 0, "a gain of before midnight does not count"); assert.equal(at(MIDNIGHT, MIDNIGHT, 10_505), 500);
  const kept = [entry("BUY", 10, 10_005, NOW)]; assert.deepEqual(won(left(kept, { nowMs: MIDNIGHT + HOUR, bid: 950 })), [495, 0, 505], "midnight does not forget what an old holding has lost");
  assert.deepEqual(won(left([...kept, entry("SELL", 10, 9_500, MIDNIGHT + HOUR)], { nowMs: MIDNIGHT + HOUR })), [495, -505, 0], "nor does its sale");
});

test("a loss that is not known is named and never guessed, and nothing throws", () => {
  const bought = entry("BUY", 10, 10_005, NOW), sold = entry("SELL", 5, 4_000, NOW + MIN), is = (why, entries, more) => assert.deepEqual(left(entries, more), { leftRaw: null, why, realizedRaw: null, openLossRaw: null });
  is("ORDER_OPEN", [bought], { read: { inFlight: [B] } }); is("FEE_UNKNOWN", [bought], { read: { feeUnknown: ["e"] } }); is("NOT_BOOKED", [bought], { read: { bookings: [{}] } });
  for (const bid of [null, 0, -1]) is("BID_MISSING", [bought], { bid }); is("BID_MISSING", [bought], { bids: [{ market: A, bidRaw: null }] }); assert.equal(left([bought, entry("SELL", 10, 9_000, NOW)], { bid: null }).why, null, "nothing held, no price needed");
  is("AMOUNT_MISSING", [{ ...bought, quoteQtyRaw: undefined }]);
  for (const entries of [[bought, bought], [{ ...bought, walletId: "v" }], [{ ...bought, strategyId: undefined }], [{ ...bought, side: "GIVE" }], [{ ...bought, ts: "soon" }], [bought, { ...sold, baseQtyRaw: 11n * S }]]) is("LEDGER_INVALID", entries);
  const holds = (heldRaw) => ({ read: { holdings: [{ strategyId: "S", market: A, heldRaw, buy: null }] } }); is("LEDGER_INVALID", [bought], holds(9n * S)); is("LEDGER_INVALID", [], holds(1n)); is("LEDGER_INVALID", [bought], { read: { holdings: [] } });
  for (const more of [{ nowMs: NaN }, { nowMs: -1 }, { fillWithinMs: -1 }, { fillWithinMs: 0.5 }, { dayLimitRaw: -1n }, { dayLimitRaw: 5 }, { dayLimitRaw: undefined }]) is("INPUT_INVALID", [bought], more); assert.equal(left([bought], { dayLimitRaw: 0n }).leftRaw, 0n);
});

test("the same arithmetic as the positions that the existing ledger makes", () => {
  const random = mulberry32(7), int = (n) => BigInt(Math.floor(random() * n));
  for (let world = 0; world < 300; world += 1) {
    const books = new Map(), entries = []; let before = 0n;
    for (let i = 0; i < 30; i += 1) {
      const strategyId = random() < 0.5 ? "S" : "T", symbol = random() < 0.5 ? A : B, key = `${strategyId} ${symbol}`, book = books.get(key) ?? contracts.emptyStrategyPositionSnapshot("w", strategyId, symbol), sells = book.baseQtyRaw > 0n && random() < 0.5;
      const baseQtyRaw = sells ? (random() < 0.3 ? book.baseQtyRaw : 1n + int(Number(book.baseQtyRaw))) : 1n + int(5e9), at = NOW + i * HOUR, e = entry(sells ? "SELL" : "BUY", 1, 1, at, { strategyId, symbol, baseQtyRaw, quoteQtyRaw: int(9e12) });
      if (at < MIDNIGHT) before = 0n; books.set(key, storage.applyLedgerEntryToSnapshot(book, e)); entries.push(e); if (at < MIDNIGHT) before = total([...books.values()].map((b) => b.realizedPnlRaw));
      else books.before ??= before;
    }
    const all = [...books.values()], bids = [{ market: A, bidRaw: krw(900) }, { market: B, bidRaw: krw(40) }], lossOf = (b) => { const worth = (b.baseQtyRaw * bids.find((q) => q.market === b.symbol).bidRaw) / S; return b.quoteCostRaw > worth ? b.quoteCostRaw - worth : 0n; };
    const nowMs = MIDNIGHT + 23 * HOUR, r = left(entries, { bids, nowMs, fillWithinMs: 0, dayLimitRaw: 10n ** 20n }); assert.equal(r.realizedRaw, total(all.map((b) => b.realizedPnlRaw)) - books.before); assert.equal(r.openLossRaw, total(all.map(lossOf)));
  }
});

/** Days of falling and rising prices, two strategies in two markets, a stop under every buy. What each Korean day lost in its sales, by the positions of the ledger. */
async function days(seed, rounds, forgets = false) {
  const random = mulberry32(seed), venue = new Venue(krw(1_000_000)), account = new Account(venue, ["S", "T"], { markets: [A, B] }), start = krw(1_000_000), seen = { blocked: 0, buys: 0, stops: 0 }, dayLimitRaw = krw(2_000), lost = new Map(); let realized = 0n;
  for (const m of [A, B]) venue.price.set(m, 1_000); const known = account.lossLeft.bind(account); if (forgets) account.lossLeft = (limit) => { const loss = known(limit); return { ...loss, leftRaw: loss.leftRaw + loss.openLossRaw }; };
  for (let round = 0; round < rounds; round += 1) {
    const last = round > rounds - 3, { r, planned } = await account.round((id, m, heldRaw) => (last ? say("SELL", venue.now) : heldRaw === 0n && random() < 0.3 ? buy(venue.now, Math.round(venue.price.get(m) * (0.9 + random() * 0.08))) : say("HOLD", venue.now)), { dayLimitRaw, limits: { maxLossRaw: krw(300 + Math.floor(random() * 900)) } });
    seen.blocked += r.parts.filter((p) => p.noEntry === "NO_ROOM").length; seen.buys += planned.filter((p) => p.intent.side === "BUY").length; seen.stops += planned.filter((p) => p.intent.side === "SELL").length;
    for (const m of [A, B]) venue.fill(m, 100n, true); await account.settle(); account.check(start);
    const now = total(["S", "T"].flatMap((id) => [A, B].map((m) => account.book(id, m).realizedPnlRaw))), day = paperTradingDayKey(venue.now); lost.set(day, (lost.get(day) ?? 0n) + now - realized); realized = now;
    // Less than one percent a round, which is what the round was told that a sale may cost; and mostly down.
    venue.now += 20 * MIN; for (const m of [A, B]) { const p = venue.price.get(m), next = p + Math.round(p * 0.009 * (random() * 2 - (round % 90 < 60 ? 1.3 : 0.5))); venue.price.set(m, Math.min(4_000, Math.max(300, next))); }
  }
  return { ...seen, worst: [...lost.values()].reduce((a, b) => (a < b ? a : b), 0n), days: lost.size, limit: dayLimitRaw };
}

test("no day loses more than its limit, whatever is bought, as long as the sales bring what the round was told", async () => {
  const seen = { blocked: 0, buys: 0, stops: 0, worst: 0n };
  const from = Number(process.env.SPOT_LOSS_FROM ?? 1); for (let seed = from; seed < from + Number(process.env.SPOT_LOSS_WORLDS ?? 6); seed += 1) { const r = await days(seed, 220); assert.ok(r.days > 3); assert.ok(-r.worst <= r.limit, `world ${seed}: ${Number(r.worst) / 1e8}`); for (const k of ["blocked", "buys", "stops"]) seen[k] += r[k]; if (r.worst < seen.worst) seen.worst = r.worst; }
  assert.ok(seen.blocked > 50 && seen.buys > 30 && seen.stops > 30 && -seen.worst > krw(1_500), JSON.stringify(seen, (_k, v) => (typeof v === "bigint" ? Number(v) / 1e8 : v)));
  if (process.env.SPOT_LOSS_WORLDS) console.log(JSON.stringify(seen, (_k, v) => (typeof v === "bigint" ? Number(v) / 1e8 : v)));
});

test("with the sales of the day alone, and not what the holdings have lost already, the same worlds break the limit", async () => {
  let broken = 0; for (let seed = 1; seed <= 6; seed += 1) { const { worst, limit } = await days(seed, 220, true); if (-worst > limit) broken += 1; } assert.ok(broken > 0, "the term is needed");
});

test("when the loss is not known nothing is bought and every stop still goes", async () => {
  const venue = new Venue(krw(1_000_000)), account = new Account(venue, ["S", "T"], { markets: [A, B] }), dayLimitRaw = krw(5_000), wants = (id, m, heldRaw) => (heldRaw === 0n && (m === B || venue.now === NOW) && (id === "S" || m === B) ? buy(venue.now, 950) : say("HOLD", venue.now));
  for (const m of [A, B]) venue.price.set(m, 1_000); const first = await account.round((id, m, held) => (m === B ? say("HOLD", venue.now) : wants(id, m, held)), { dayLimitRaw }); assert.deepEqual(first.planned.map((p) => p.intent.side), ["BUY"]); venue.fill(A, 100n, true);
  venue.now += MIN; venue.price.set(A, 945); const known = account.lossLeft.bind(account); account.lossLeft = (limit) => known(limit, { ...account.seen(), feeUnknown: ["e"] });
  const { r, planned } = await account.round(wants, { dayLimitRaw }); assert.equal(account.loss.why, "FEE_UNKNOWN"); assert.deepEqual(planned.map((p) => [p.intent.side, p.intent.market]), [["SELL", A]]); assert.deepEqual(r.parts.filter((p) => p.market === B).map((p) => p.noEntry), ["NO_ROOM", "NO_ROOM"]);
  account.lossLeft = known; venue.fill(A, 100n, true); venue.now += MIN; const again = await account.round(wants, { dayLimitRaw }); assert.equal(account.loss.why, null); assert.ok(again.planned.some((p) => p.intent.side === "BUY"), "known again, and there is something left");
});
