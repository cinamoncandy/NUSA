"use strict";
// The answers of Upbit as facts. The examples are those of its reference (docs.upbit.com/kr, read 2027-01-02). The last test has real answers to requests without a key.
// Changed: the book of the reference is a grouped one (level 10000), which is refused here, so its level is 0 and its second price is invented.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js"), spec = require("../dist/apps/cloud/src/researchVenueSpec.js");
const S = x.SPOT_SCALE, krw = (n) => BigInt(n) * S, raw = (n) => x.spotRaw(n.toFixed(8)), M = "KRW-BTC", TIME = 1751606867762, NOW = TIME + 900, BANDS = spec.UPBIT_KRW_SPOT_SPEC.tickBands.value.map((b) => ({ minPriceRaw: raw(b.minPrice), tickRaw: raw(b.tick) }));
const account = (currency, balance, avg) => ({ currency, balance, locked: "0", avg_buy_price: avg, avg_buy_price_modified: false, unit_currency: "KRW" });
const CHANCE = { bid_fee: "0.0005", ask_fee: "0.0005", maker_bid_fee: "0.0005", maker_ask_fee: "0.0005", market: { id: M, name: "BTC/KRW", order_types: ["limit"], order_sides: ["ask", "bid"], bid_types: ["best_fok", "best_ioc", "limit", "limit_fok", "limit_ioc", "price"], ask_types: ["best_fok", "best_ioc", "limit", "limit_fok", "limit_ioc", "market"], bid: { currency: "KRW", min_total: "5000" }, ask: { currency: "BTC", min_total: "5000" }, max_total: "1000000000", state: "active" }, bid_account: account("KRW", "10000", "0"), ask_account: account("BTC", "0.001", "140000000") };
const CAUTION = { PRICE_FLUCTUATIONS: false, TRADING_VOLUME_SOARING: false, DEPOSIT_AMOUNT_SOARING: false, GLOBAL_PRICE_DIFFERENCES: false, CONCENTRATION_OF_SMALL_ACCOUNTS: false };
const MARKETS = [{ market: M, korean_name: "비트코인", english_name: "Bitcoin", market_event: { warning: false, caution: CAUTION } }, { market: "KRW-ETH", korean_name: "이더리움", english_name: "Ethereum", market_event: { warning: true, caution: CAUTION } }];
const INSTRUMENTS = [{ market: M, quote_currency: "KRW", tick_size: "1000", supported_levels: ["0", "10000"] }, { market: "KRW-ETH", quote_currency: "KRW", tick_size: "1000", supported_levels: ["0"] }];
const BOOK = [{ market: M, timestamp: TIME, total_ask_size: 10.37591054, total_bid_size: 9.49577219, orderbook_units: [{ ask_price: 148520000, bid_price: 148490000, ask_size: 0.0134662, bid_size: 0.04296774 }, { ask_price: 148530000, bid_price: 148480000, ask_size: 1, bid_size: 2 }], level: 0 }];
const POLICY = { maxRulesAgeMs: 60_000, maxMarketStateAgeMs: 60_000, maxQuoteAgeMs: 5_000, blockingCautions: ["PRICE_FLUCTUATIONS"] }, SETTINGS = { tickBands: BANDS, quantityStepRaw: 1n, maxOrderRaw: krw(300_000), tradingEndsAtMs: null, policy: POLICY };
const answers = (more = {}) => { const all = { chance: CHANCE, markets: MARKETS, instruments: INSTRUMENTS, orderbook: BOOK, ...more }; return Object.fromEntries(Object.entries(all).map(([k, body]) => [k, body === null ? null : { body: structuredClone(body), askedAtMs: NOW - 100 }])); };
const facts = (more, settings = {}, market = M) => x.upbitMarketFacts(market, answers(more), { ...SETTINGS, ...settings }, NOW), sell = (f) => { const r = x.evaluateSpotExit({ market: M, type: "MARKET", positionRaw: raw(0.001), quantityRaw: raw(0.001) }, f.context); return r.reason ?? r.status; };
const buy = (f) => { const r = x.evaluateSpotEntry({ market: M, type: "MARKET", budgetRaw: krw(100_000), maxSlippageBps: 0n, stopPriceRaw: krw(140_000_000), latestExitAtMs: NOW + 60_000 }, f.context); return r.reason ?? r.status; };
const edit = (body, path, value) => { const copy = structuredClone(body); let at = copy; for (const k of path.slice(0, -1)) at = at[k]; if (value === undefined) delete at[path.at(-1)]; else at[path.at(-1)] = value; return copy; };

test("the documented answers give facts that can be ordered with", () => {
  const f = facts(); assert.deepEqual(f.missing, []); assert.deepEqual(f.context.rules, { market: M, tickBands: BANDS, currentTickRaw: krw(1_000), quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: krw(300_000), feePpm: 500n, observedAtMs: NOW - 100 });
  assert.deepEqual(f.context.state, { market: M, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: NOW - 100 }); assert.deepEqual(f.context.quote, { market: M, bidRaw: krw(148_490_000), askRaw: krw(148_520_000), observedAtMs: TIME }); assert.deepEqual(f.book.asks, [{ priceRaw: krw(148_520_000), quantityRaw: raw(0.0134662) }, { priceRaw: krw(148_530_000), quantityRaw: krw(1) }]); assert.equal(f.book.bids[1].quantityRaw, krw(2));
  assert.deepEqual([buy(f), sell(f)], ["FEASIBLE", "FEASIBLE"]); assert.equal(facts({}, { maxOrderRaw: krw(5_000_000_000) }).context.rules.maxTotalRaw, krw(1_000_000_000), "the venue's maximum when Risk allows more");
  assert.equal(facts({}, { quantityStepRaw: null }).context.rules.quantityStepRaw, null); assert.equal(sell(facts({}, { quantityStepRaw: null })), "QUANTITY_STEP_UNKNOWN", "no page states it, so nobody may guess it here"); assert.equal(buy(facts({}, { tradingEndsAtMs: NOW + 1 })), "TRADING_ENDS_BEFORE_EXIT");
  const eth = x.upbitMarketFacts("KRW-ETH", answers({ chance: edit(CHANCE, ["market", "id"], "KRW-ETH"), orderbook: edit(BOOK, [0, "market"], "KRW-ETH") }), SETTINGS, NOW); assert.equal(eth.context.state.warning, true);
});

test("the higher fee, the larger minimum, rounded against us", () => {
  const rules = (...edits) => facts({ chance: edits.reduce((c, [path, value]) => edit(c, path, value), CHANCE) }).context.rules; for (const side of ["bid_fee", "ask_fee"]) { assert.equal(rules([[side], "0.0025"]).feePpm, 2_500n); assert.equal(rules([[side], "0.00050001"]).feePpm, 501n); assert.equal(rules([[side], "0"]).feePpm, 500n); }
  for (const side of ["bid", "ask"]) assert.equal(rules([["market", side, "min_total"], "5000.5"]).minTotalRaw, raw(5_000.5)); assert.equal(rules([["market", "max_total"], "200000"]).maxTotalRaw, krw(200_000)); assert.equal(rules([["bid_fee"], "0"], [["ask_fee"], "0"]).feePpm, 0n);
});

test("cautions by their names, also one that is new; a warning blocks a buy and not a sale", () => {
  const f = (path, value) => facts({ markets: edit(MARKETS, [0, "market_event", ...path], value) }); assert.deepEqual(f(["caution", "A_NEW_ONE"], true).context.state.cautions, ["A_NEW_ONE"]);
  const price = f(["caution", "PRICE_FLUCTUATIONS"], true); assert.deepEqual([buy(price), sell(price)], ["MARKET_CAUTION", "FEASIBLE"]); const warned = f(["warning"], true); assert.deepEqual([buy(warned), sell(warned)], ["MARKET_WARNING", "FEASIBLE"]); assert.equal(buy(f(["caution", "DEPOSIT_AMOUNT_SOARING"], true)), "FEASIBLE", "which ones stop a buy is the caller's");
  for (const gone of [f(["caution", "PRICE_FLUCTUATIONS"], undefined), f(["caution"], {})]) { assert.deepEqual(gone.missing, []); assert.deepEqual(gone.context.state.cautions, ["PRICE_FLUCTUATIONS"], "a name that stops a buy is gone: not known to be off"); assert.deepEqual([buy(gone), sell(gone)], ["MARKET_CAUTION", "FEASIBLE"]); }
});

test("what is missing is named, and without the tick alone a sale goes on", () => {
  for (const [key, name] of [["chance", "ORDER_RULES"], ["markets", "MARKET_STATE"], ["orderbook", "ORDER_BOOK"]]) for (const body of [null, {}, [], "x", 5]) { const f = facts({ [key]: body }); assert.deepEqual([f.missing, f.context], [[name], null], `${key} ${JSON.stringify(body)}`); }
  for (const body of [null, {}, [], [INSTRUMENTS[1]], edit(INSTRUMENTS, [0, "tick_size"], 1000), edit(INSTRUMENTS, [0, "tick_size"], "0"), edit(INSTRUMENTS, [0, "quote_currency"], "BTC"), [INSTRUMENTS[0], INSTRUMENTS[0]]]) { const f = facts({ instruments: body }); assert.deepEqual(f.missing, ["TICK"]); assert.deepEqual([buy(f), sell(f)], ["TICK_UNKNOWN", "FEASIBLE"]); }
  assert.equal(buy(facts({ instruments: edit(INSTRUMENTS, [0, "tick_size"], "100") })), "TICK_RULE_CONFLICT"); assert.deepEqual(facts({ chance: null, markets: null, instruments: null, orderbook: null }).missing, ["ORDER_RULES", "MARKET_STATE", "TICK", "ORDER_BOOK"]); for (const askedAtMs of [NaN, -1, undefined, "1"]) assert.equal(x.upbitMarketFacts(M, Object.fromEntries(Object.entries(answers()).map(([k, a]) => [k, { ...a, askedAtMs }])), SETTINGS, NOW).missing.length, 4);
  assert.deepEqual(facts({ chance: edit(CHANCE, ["market", "max_total"], "4999") }).missing, ["ORDER_RULES"]); assert.deepEqual(facts({ chance: edit(CHANCE, ["market", "max_total"], "5000") }).missing, []);
  assert.deepEqual(x.upbitMarketFacts(M, Object.fromEntries(Object.entries(answers()).map(([k, a]) => [k, { ...a, askedAtMs: 0 }])), SETTINGS, NOW).missing, []);
});

test("one value broken at a time: never a fact made of it", () => {
  const wrong = [undefined, null, "", "x", "-1", "1e3", " 5", "1.123456789", -1, NaN, true, [], {}], check = (key, body, path, name, fine = []) => { for (const value of [...wrong, 0, "0"]) { if (fine.includes(value) || (fine.includes("{}") && JSON.stringify(value) === "{}")) continue; assert.deepEqual(facts({ [key]: edit(body, path, value) }).missing, [name], `${path.join(".")} ${String(value)}`); } };
  for (const path of [["bid_fee"], ["ask_fee"]]) { check("chance", CHANCE, path, "ORDER_RULES", ["0"]); for (const fee of ["1", "0.", "5"]) assert.deepEqual(facts({ chance: edit(CHANCE, path, fee) }).missing, ["ORDER_RULES"]); } for (const path of [["market", "id"], ["market", "state"], ["market", "bid"], ["market", "ask"], ["market", "bid", "currency"], ["market", "bid", "min_total"], ["market", "ask", "min_total"], ["market", "max_total"], ["market"]]) check("chance", CHANCE, path, "ORDER_RULES");
  assert.deepEqual(facts({ chance: edit(CHANCE, ["market", "state"], "paused") }).missing, ["ORDER_RULES"]); for (const path of [[0, "market"], [0, "market_event"], [0, "market_event", "warning"], [0, "market_event", "caution", "PRICE_FLUCTUATIONS"]]) check("markets", MARKETS, path, "MARKET_STATE", path.length === 3 || path.length === 4 ? [true, ...(path.length === 4 ? [undefined] : [])] : []); check("markets", MARKETS, [0, "market_event", "caution"], "MARKET_STATE", ["{}"]);
  for (const path of [[0, "timestamp"], [0, "orderbook_units", 0, "ask_price"], [0, "orderbook_units", 0, "bid_price"], [0, "orderbook_units", 0, "ask_size"], [0, "orderbook_units", 1, "bid_size"]]) check("orderbook", BOOK, path, "ORDER_BOOK", [0]); for (const level of [undefined, 10_000, "10000", "x"]) assert.deepEqual(facts({ orderbook: edit(BOOK, [0, "level"], level) }).missing, ["ORDER_BOOK"]); assert.deepEqual(facts({ orderbook: [BOOK[0], BOOK[0]] }).missing, ["ORDER_BOOK"]);
});

test("the book: exact prices, thin sides, and the older of two clocks", () => {
  const unit = (ask_price, bid_price, ask_size = 1, bid_size = 1) => ({ ask_price, bid_price, ask_size, bid_size }), book = (units, more = {}) => facts({ orderbook: [{ ...BOOK[0], orderbook_units: units, ...more }] });
  const small = book([unit(0.00001235, 0.00001234, 1234567.123456789, 1e-9)]); assert.deepEqual(small.book.asks, [{ priceRaw: 1_235n, quantityRaw: 123_456_712_345_678n }]); assert.deepEqual(small.book.bids, [], "a level smaller than the smallest quantity"); assert.equal(book([unit(0.1 + 0.2, 0.1)]).book, null, "no price of eight places"); assert.equal(book([unit(1e15, 1)]).book, null); for (const broken of [null, 5, "x", [1, 1]]) assert.equal(book([unit(2, 1), broken]).book, null);
  const thin = book([unit(1_001, 1_000), unit(0, 999, 0, 1), unit(0, 0, 0, 0)]); assert.deepEqual([thin.book.asks.length, thin.book.bids.length], [1, 2]); assert.equal(book([unit(1_001, 1_000), unit(0, 999, 0), unit(1_002, 998)]).book, null, "a hole"); const empty = book([unit(0, 1_000, 0, 1)]); assert.equal(empty.context.quote.askRaw, 0n); assert.equal(sell(empty), "BOOK_INVALID"); assert.equal(sell(book([])), "BOOK_INVALID");
  assert.equal(book([unit(1_001, 1_000)], { timestamp: NOW + 9_000 }).book.observedAtMs, NOW - 100); assert.equal(sell(book([unit(1_001, 1_000)], { timestamp: NOW - 5_001 })), "QUOTE_STALE"); assert.equal(book([unit(1_001, 1_000)], { level: "0" }).missing.length, 0);
});

test("the account: what is free, what is ours in an order, and what somebody else has locked", () => {
  const row = (currency, balance, locked = "0.0") => ({ currency, balance, locked, avg_buy_price: "0", avg_buy_price_modified: false, unit_currency: "KRW" }), read = (rows, inFlight = []) => x.upbitAccountFacts(rows, inFlight);
  assert.deepEqual(read([row("KRW", "1000000.0"), row("BTC", "2.0")]), { freeCashRaw: krw(1_000_000), positions: [{ market: M, positionRaw: krw(2) }], lockedElsewhere: [], cashLockedElsewhere: false }, "the documented example"); assert.deepEqual(read([]), { freeCashRaw: 0n, positions: [], lockedElsewhere: [], cashLockedElsewhere: false });
  const both = [row("KRW", "10.999999999", "500"), row("BTC", "1.5", "0.5"), row("ETH", "0", "0")]; assert.deepEqual(read(both, [M]), { freeCashRaw: raw(10.99999999), positions: [{ market: M, positionRaw: krw(2) }], lockedElsewhere: [], cashLockedElsewhere: false }, "an order of ours: still held");
  assert.deepEqual(read(both, ["KRW-ETH"]), { freeCashRaw: 0n, positions: [{ market: M, positionRaw: raw(1.5) }], lockedElsewhere: [M], cashLockedElsewhere: false }, "not ours: only what is free can be sold, and nothing is bought"); assert.deepEqual(read([row("BTC", "0", "1")]).positions, [{ market: M, positionRaw: 0n }]);
  const paid = [row("KRW", "10", "0.00000001"), row("BTC", "2")]; assert.deepEqual(read(paid), { freeCashRaw: 0n, positions: [{ market: M, positionRaw: krw(2) }], lockedElsewhere: [], cashLockedElsewhere: true }, "money in an order that is not known: nothing is bought, all can be sold");
  for (const open of [M, "KRW-ETH"]) assert.deepEqual(read(paid, [open]), { freeCashRaw: krw(10), positions: [{ market: M, positionRaw: krw(2) }], lockedElsewhere: [], cashLockedElsewhere: false }, "it may be ours");
  for (const bad of [null, {}, "x", [null], [{}], [row("KRW", 5)], [row("KRW", "5", null)], [row("KRW", "-5")], [row("KRW", "1e3")], [row("", "5")], [row("btc", "5")], [row("BTC", "1"), row("BTC", "1")], [{ ...row("BTC", "1"), locked: undefined }]]) assert.equal(read(bad), null, JSON.stringify(bad));
});

const held = (heldRaw, stop) => ({ market: M, heldRaw, lastEntrySignalAtMs: null, signal: { action: "HOLD", signalAtMs: NOW }, opened: { openedAtMs: TIME - 1_000, stop: { priceRaw: krw(stop), watch: "QUOTE" }, holdUntilMs: null, exiting: null } });
const strategy = (strategyId, ...parts) => ({ strategyId, sellsBySignal: true, maxAnswerAgeMs: 60_000, maxEntryDelayMs: 60_000, horizonMs: 60_000, maxOrderRaw: krw(100_000), maxLossRaw: krw(5_000), parts });
const round = (markets, strategies, freeCashRaw = krw(1_000_000)) => x.planSpotSignals({ nowMs: NOW, maxQuoteAgeMs: 5_000, exitLeadMs: 0, strategies, markets: markets.map(([market, positionRaw, f]) => ({ market, positionRaw, orderInFlight: false, maxHoldingRaw: krw(1_000_000), tradingEndsAtMs: null, context: f.context, book: f.book })), freeCashRaw, maxExposureRaw: krw(1_000_000), lossLeftRaw: krw(1_000_000), maxSlippageBps: 0n, exitSlippageBps: 100n, gapBps: 1_000n, maxDepthShareBps: 5_000n, toleranceRaw: 0n, maxOrders: 5 });
const sent = (r) => x.spotExecutionIntents(r, NOW).map(({ intent: i }) => [i.symbol ?? i.market, i.side, i.requestedQuantity]);

test("no limit and no missing fact that only matters to a buy keeps a stop from being planned", () => {
  const signal = { action: "BUY", signalAtMs: NOW, entryFromMs: NOW, stop: { priceRaw: krw(140_000_000), watch: "QUOTE" }, holdUntilMs: null }, types = (side, value) => ({ chance: edit(CHANCE, ["market", side], value) });
  const stop = (f) => sent(round([[M, raw(0.001), f]], [strategy("S", held(raw(0.001), 149_000_000))])), entry = (f) => sent(round([[M, 0n, f]], [strategy("S", { market: M, heldRaw: 0n, lastEntrySignalAtMs: null, signal, opened: null })]));
  assert.equal(stop(facts()).length, 1); assert.equal(entry(facts()).length, 1, "both work when nothing is wrong, or the rest proves nothing");
  for (const [name, f] of [["limit 0", facts({}, { maxOrderRaw: 0n })], ["limit below the minimum", facts({}, { maxOrderRaw: krw(4_999) })], ["limit unknown", facts({}, { maxOrderRaw: undefined })], ["no tick", facts({ instruments: null })], ["no market buy", facts(types("bid_types", ["limit"]))], ["no market sale", facts(types("ask_types", ["limit"]))], ["types not stated", facts(types("bid_types", undefined))], ["types broken", facts(types("ask_types", "market"))]]) {
    assert.deepEqual([stop(f).length, entry(f).length], [1, 0], name); assert.equal(stop(f)[0][1], "SELL");
  }
  assert.equal(facts({}, { maxOrderRaw: 0n }).context.rules.maxTotalRaw, krw(1_000_000_000)); assert.equal(buy(facts({}, { maxOrderRaw: 0n })), "MARKET_CAUTION"); assert.equal(facts({}, { maxOrderRaw: krw(5_000) }).context.rules.maxTotalRaw, krw(5_000)); assert.deepEqual(facts({}, { maxOrderRaw: krw(5_000) }).context.state.cautions, []); assert.deepEqual(POLICY.blockingCautions, ["PRICE_FLUCTUATIONS"]);
  assert.deepEqual(facts({ ...types("bid_types", []) }, { maxOrderRaw: 0n }).context.state.cautions, ["ORDER_LIMIT_BELOW_MINIMUM", "MARKET_ORDERS_NOT_TAKEN"]);
});

test("a market whose answers are missing does not take the stop of another one with it", () => {
  const E = "KRW-ETH", none = x.upbitMarketFacts(E, answers({ chance: null, orderbook: null }), SETTINGS, NOW); assert.deepEqual([none.context, none.book], [null, null]);
  assert.deepEqual(sent(round([[E, krw(1), none], [M, raw(0.001), facts()]], [strategy("S", { ...held(krw(1), 149_000_000), market: E }, held(raw(0.001), 149_000_000))])), [[M, "SELL", "0.001"]]);
});

test("coins locked by hand: the stop still sells what is free, nothing is bought, and the other strategy keeps its part", () => {
  const rows = [["KRW", "1000000", "0"], ["BTC", "0.0015", "0.0005"]].map(([currency, balance, locked]) => ({ currency, balance, locked })), a = x.upbitAccountFacts(rows, []), f = facts();
  const r = round([[M, a.positions[0].positionRaw, f]], [strategy("S", held(raw(0.0012), 149_000_000)), strategy("T", held(raw(0.0008), 1_000_000))], a.freeCashRaw);
  const [sale] = x.spotExecutionIntents(r, NOW); assert.deepEqual([sale.intent.strategyId, sale.intent.side, sale.intent.requestedQuantity], ["S", "SELL", "0.0007"]); assert.equal(r.plan.differences[0].differenceRaw, -raw(0.0005));
});

test("real answers: the flags and ticks are read as they came, and one refused list leaves no market with a book", () => {
  const real = require("./fixtures/upbit-public-answers/2027-01-03.json"), ALL = Object.keys(CAUTION), settings = { ...SETTINGS, policy: { ...POLICY, blockingCautions: ALL } };
  const read = (market, more = {}) => x.upbitMarketFacts(market, answers({ chance: edit(CHANCE, ["market", "id"], market), orderbook: edit(BOOK, [0, "market"], market), markets: real.marketAll, instruments: real.instruments, ...more }), settings, NOW);
  const seen = real.marketAll.filter((m) => m.market.startsWith("KRW-")).map(({ market, market_event: { warning, caution } }) => {
    assert.deepEqual(Object.keys(caution), ALL, "the names are those of the reference"); const f = read(market), on = ALL.filter((name) => caution[name]), { state } = f.context; assert.deepEqual([state.warning, state.cautions], [warning, on], market);
    assert.deepEqual(f.missing, real.instruments.some((i) => i.market === market) ? [] : ["TICK"]); return [market.slice(4), warning, on.length];
  });
  assert.deepEqual(seen, [["USDT", false, 0], ["XAUT", false, 0], ["0G", true, 1], ["META2", false, 1], ["WAVES", true, 2], ["DOGE", false, 1], ["AHT", true, 0], ["ATH", false, 2], ["ELF", false, 1]]);
  assert.deepEqual(["KRW-USDT", "KRW-XAUT"].map((m) => read(m).context.rules.currentTickRaw), [krw(1), krw(1_000)]);
  for (const { body } of [real.unknownMarketInAList, real.noKey]) { for (const [key, name] of [["chance", "ORDER_RULES"], ["markets", "MARKET_STATE"], ["instruments", "TICK"], ["orderbook", "ORDER_BOOK"]]) assert.deepEqual(read("KRW-USDT", { [key]: body }).missing, [name]); assert.equal(x.upbitAccountFacts(body, []), null); }
  const both = ["KRW-USDT", "KRW-XAUT"], stops = (orderbook) => sent(round(both.map((m) => [m, krw(1), read(m, orderbook === undefined ? {} : { orderbook })]), [strategy("S", ...both.map((market) => ({ ...held(krw(1), 149_000_000), market })))])).map(([m]) => m);
  assert.deepEqual(stops(), both); assert.deepEqual(stops(real.unknownMarketInAList.body), [], "a third market that is gone takes the stops of both with it, so the caller has to ask again one by one");
  const one = edit(BOOK, [0, "market"], "KRW-USDT")[0]; assert.deepEqual(read("KRW-USDT", { orderbook: [one, one] }).missing, ["ORDER_BOOK"], "a market named twice comes back twice");
});
