"use strict";
// From planned orders through the real execution service and the real Upbit mapping to fills, parts, memory and ledger. The venue is invented and answers in the
// shapes of Upbit; no network, no key, no real price. The surge pullback is used because its answer carries a stop; it failed its own study and nothing here changes that.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js"), exec = require("../dist/apps/execution/src/durable-execution.js"), upbit = require("../dist/apps/desktop/src/exchange/upbitExecutionRestClient.js"), rest = require("../dist/apps/desktop/src/exchange/upbitRestAdapter.js"), { UpbitAccountReconciliationProvider } = require("../dist/apps/desktop/src/exchange/upbitReconciliationAdapter.js");
const oft = require("../dist/apps/cloud/src/paperSurgePullbackContract.js"), contracts = require("../dist/packages/contracts/src/index.js"), storage = require("../dist/packages/storage/src/index.js"), durable = require("../dist/packages/storage/src/durable-execution.js"), spec = require("../dist/apps/cloud/src/researchVenueSpec.js"), { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const S = x.SPOT_SCALE, krw = (n) => BigInt(n) * S, raw = (n) => x.spotRaw(n.toFixed(8)), MIN = 60_000, HOUR = 60 * MIN, NOW = Date.UTC(2001, 0, 8), A = "KRW-AAA", B = "KRW-BBB", total = (list) => list.reduce((a, b) => a + b, 0n);
const text = (r, places = 8) => { const one = 10n ** BigInt(places), rest = (r % one).toString().padStart(places, "0").replace(/0+$/, ""); return `${r / one}${rest && `.${rest}`}`; };

/** Upbit as the client sees it. Fees are exact, so they have more than eight places; times are whole seconds in Korea; a market buy ends as `cancel`. */
class Venue {
  constructor(cash) { this.cash = cash * S; this.coins = new Map(); this.orders = new Map(); this.price = new Map(); this.now = NOW; this.trades = 0; this.posts = 0; this.lose = false; this.ahead = 0; }
  // Money is kept with sixteen places, so that no result depends on a rounding of this venue.
  /** What no open buy has reserved, its fee included. */
  get free() { return this.cash - total([...this.orders.values()].filter((o) => o.side === "bid" && o.state === "wait").map((o) => o.left + (o.left * 5n) / 10_000n)); }
  accounts() {
    const row = (currency, all, locked) => ({ currency, balance: text(all - locked, currency === "KRW" ? 16 : 8), locked: text(locked, currency === "KRW" ? 16 : 8), avg_buy_price: "0", avg_buy_price_modified: false, unit_currency: "KRW" });
    return [row("KRW", this.cash, this.cash - this.free), ...[...this.coins].map(([market, all]) => row(market.slice(4), all, total([...this.orders.values()].filter((o) => o.market === market && o.side === "ask" && o.state === "wait").map((o) => o.left))))];
  }
  request = async (path, query, _signal, method = "GET", body) => {
    if (method === "POST") {
      this.posts += 1; if (this.orders.has(body.identifier)) throw rest.mapUpbitError(400, { error: { name: "identifier_not_unique", message: "synthetic" } }, "Bad Request");
      const buys = body.side === "bid", wants = buys ? x.spotRaw(body.price) * S : x.spotRaw(body.volume);
      if (buys ? wants + (wants * 5n) / 10_000n > this.free : wants > (this.coins.get(body.market) ?? 0n)) throw rest.mapUpbitError(400, { error: { name: `insufficient_funds_${body.side}`, message: "synthetic" } }, "Bad Request");
      this.orders.set(body.identifier, { ...body, uuid: `o${this.orders.size}`, left: wants, fee: 0n, filled: 0n, trades: [], state: "wait" });
      if (this.lose) { this.lose = false; throw new Error("socket closed after the order was taken"); }
    }
    const order = [...this.orders.values()].find((o) => o.identifier === query?.identifier || o.uuid === query?.uuid || o.identifier === body?.identifier); if (!order) throw rest.mapUpbitError(404, { error: { name: "order_not_found", message: "synthetic" } }, "Not Found");
    if (method === "DELETE" && order.state === "wait") order.state = "cancel";
    return { uuid: order.uuid, identifier: order.identifier, side: order.side, ord_type: order.ord_type, price: order.price ?? null, state: order.state, market: order.market, created_at: "2001-01-08T09:00:00+09:00", volume: order.volume ?? null, remaining_volume: null, reserved_fee: "0", remaining_fee: "0", paid_fee: text(order.fee, 20), locked: "0", executed_volume: text(order.filled), trades_count: order.trades.length, trades: order.trades };
  };
  /** Fills this share of what is left at the best price. `end` closes the order as the venue does: a market buy never ends as done. */
  fill(market, part, end) {
    const order = [...this.orders.values()].find((o) => o.market === market && o.state === "wait"); if (!order) return;
    const buys = order.side === "bid", priceRaw = raw(this.price.get(market) + (buys ? 1 : 0)), q = buys ? (order.left * part) / 100n / priceRaw : (order.left * part) / 100n;
    if (q > 0n) { const gross = q * priceRaw, fee = (gross * 5n) / 10_000n; this.cash += buys ? -(gross + fee) : gross - fee; this.coins.set(market, (this.coins.get(market) ?? 0n) + (buys ? q : -q)); order.fee += gross * 5n; order.filled += q; order.left -= buys ? gross : q; this.trades += 1;
      order.trades.push({ uuid: `t${this.trades}`, volume: text(q), price: text(priceRaw), created_at: new Date(Math.floor((this.now + this.ahead) / 1000) * 1000 + 9 * HOUR).toISOString().replace(".000Z", "+09:00") }); }
    if (!buys && order.left === 0n) order.state = "done"; else if (end) order.state = "cancel";
  }
}
class Client extends upbit.UpbitOrderMutationRestClient { constructor(venue) { super({ credentials: { accessKey: "a", secretKey: "s" }, baseUrl: "https://venue.test", enableMutationTransport: true, fetchImpl: () => { throw new Error("no network"); } }); this.request = venue.request; } }

/** What the venue answers about a market, turned into facts by the code under test. */
const BANDS = spec.UPBIT_KRW_SPOT_SPEC.tickBands.value.map((b) => ({ minPriceRaw: raw(b.minPrice), tickRaw: raw(b.tick) }));
function facts(venue, market, more) {
  const nowMs = venue.now, price = venue.price.get(market), answer = (body) => ({ body, askedAtMs: nowMs }), { context, book, missing } = x.upbitMarketFacts(market, {
    chance: answer({ bid_fee: "0.0005", ask_fee: "0.0005", market: { id: market, state: "active", bid_types: ["limit", "price"], ask_types: ["limit", "market"], bid: { currency: "KRW", min_total: "5000" }, ask: { currency: market.slice(4), min_total: "5000" }, max_total: "1000000000" } }),
    markets: answer([{ market, market_event: { warning: false, caution: { PRICE_FLUCTUATIONS: false } } }]), instruments: answer([{ market, quote_currency: "KRW", tick_size: "1" }]),
    orderbook: answer([{ market, timestamp: nowMs + venue.ahead, level: 0, orderbook_units: [{ ask_price: price + 1, bid_price: price, ask_size: 1e6, bid_size: 1e6 }] }]),
  }, { tickBands: BANDS, quantityStepRaw: 1n, maxOrderRaw: krw(1_000_000_000), tradingEndsAtMs: null, policy: { maxRulesAgeMs: HOUR, maxMarketStateAgeMs: HOUR, maxQuoteAgeMs: 5_000, blockingCautions: [] } }, nowMs); assert.deepEqual(missing, []);
  return { market, orderInFlight: false, maxHoldingRaw: krw(1_000_000), tradingEndsAtMs: null, context, book, ...more };
}

/** One account: what CORE has to keep, and the order of the steps in one round. `signals(held)` gives each strategy its answer. */
class Account {
  constructor(venue, ids, { sqlite = false, markets = [A] } = {}) {
    Object.assign(this, { venue, ids, markets, memory: new Map(), known: [], booked: new Set(), held: [], changed: new Map() }); this.db = new storage.SqliteDatabase(); this.snapshots = new storage.SqliteStrategyPositionSnapshotRepository(this.db);
    this.ledger = new storage.StrategyPositionSnapshotService(this.entries = new storage.SqlitePositionLedgerRepository(this.db), this.snapshots, new storage.SqliteAppliedLedgerMarkerRepository(this.db), this.db); this.repo = sqlite ? new durable.SqliteDurableExecutionRepository(this.db) : new exec.InMemoryExecutionRepository(); this.restart();
  }
  restart() { this.service = new exec.ExecutionService(this.repo, new upbit.UpbitExchangeExecutionPort(new Client(this.venue)), true); }
  kept(id, m) { return this.memory.get(`${id} ${m}`) ?? x.EMPTY_SPOT_STRATEGY_MEMORY; }
  book(id, m) { return this.snapshots.get("w", id, m) ?? contracts.emptyStrategyPositionSnapshot("w", id, m); }
  books() { return this.ids.flatMap((strategyId) => this.markets.map((market) => ({ strategyId, market, heldRaw: this.book(strategyId, market).baseQtyRaw }))); }
  /** The service stamps a change with the clock of this machine; here it gets the time of the invented world. */
  executions() { return this.known.map((id) => { const record = this.repo.get(id), last = this.changed.get(id); if (last?.version !== record.version) this.changed.set(id, { version: record.version, at: this.venue.now }); return { record: { ...record, updatedAt: new Date(this.changed.get(id).at).toISOString() }, fills: this.repo.fills(id), lastReason: this.repo.transitions(id).at(-1).reasonCode, booked: this.booked.has(id) }; }); }
  seen() { return x.readSpotExecutions(this.books(), this.executions(), this.venue.now); }
  /** What the books say against an answer of the venue, through the existing adapter and the existing comparison. The venue leaves out a currency with
   *  nothing in it, and the adapter calls that unavailable unless it has the decimals, so they are given for every asset of the books too. Gives the status or the reason of every asset. */
  compare(start, { rows, askedAtMs } = { rows: this.venue.accounts(), askedAtMs: this.venue.now + 1 }, more = {}) {
    const readAtMs = Math.max(askedAtMs, this.venue.now) + 1, balances = x.spotExpectedBalances({ accountId: "w", moved: [{ asset: "KRW", amountRaw: start }], entries: this.entries.list(), booked: this.books(), executions: this.executions(), seenAssets: rows.map((row) => row.currency), askedAtMs, answeredAtMs: askedAtMs, readAtMs, settleMs: 0, ...more }), provider = new UpbitAccountReconciliationProvider({ snapshot: { accountId: "w", observedAtMs: askedAtMs, balancesComplete: true, accounts: rows }, decimalsByCurrency: Object.fromEntries(balances.map(({ asset }) => [asset, asset === "KRW" ? 16 : 8])) });
    const restrictions = new x.InMemoryOrderOperationalRestrictionRepository(), status = {}, records = new Map(), evidence = { append: (e) => records.set(e.reconciliationId, e), getById: (id) => records.get(id), getLatest: () => undefined };
    for (const { asset, expected, why, shortByAtMostRaw } of balances) {
      if (expected === null) { status[asset] = why; continue; } const finer = asset === "KRW" ? S : 1n;
      status[asset] = x.reconcileBalance({ reconciliationId: `c-${asset}`, restrictionId: `r-${asset}`, local: { ...expected, walletBalanceRaw: expected.walletBalanceRaw * finer, availableBalanceRaw: expected.availableBalanceRaw * finer }, provider, policy: { walletBalanceToleranceRaw: shortByAtMostRaw * finer, availableBalanceToleranceRaw: shortByAtMostRaw * finer }, restrictions, evidence, nowMs: readAtMs }).status;
    }
    assert.equal(restrictions.getActiveForAccount("w") !== undefined, Object.values(status).includes("MISMATCH")); return status;
  }
  /** After a restart and before every round: ask the venue, book, and tell the memories. */
  async settle(again = true) {
    await this.service.replayRecovery(); const read = this.seen();
    for (const b of read.bookings) { const entry = contracts.makePositionLedgerEntry({ id: b.id, walletId: "w", strategyId: b.strategyId, symbol: b.market, side: b.side, baseQtyRaw: b.baseQtyRaw, quoteQtyRaw: b.quoteQtyRaw, ts: b.ts, createdAt: b.ts, sourceTradeId: b.executionId }); this.ledger.appendAndApply(entry); this.ledger.appendAndApply(entry); this.booked.add(b.executionId); }
    for (const id of this.ids) for (const m of this.markets) this.memory.set(`${id} ${m}`, x.rememberSpotFills(this.kept(id, m), x.spotFillsSeen(this.kept(id, m), id, m, read, true)));
    if (again) { const before = JSON.stringify([...this.memory], big), same = await this.settle(false); assert.deepEqual(same.holdings, read.holdings); assert.deepEqual(same.bookings, []); assert.equal(JSON.stringify([...this.memory], big), before, "the same facts twice change nothing"); }
    return read;
  }
  async round(answers, { die = null, cash, limits = {} } = {}) {
    const nowMs = this.venue.now, read = await this.settle(), held = (id, m) => read.holdings.find((h) => h.strategyId === id && h.market === m)?.heldRaw ?? 0n, account = x.upbitAccountFacts(this.venue.accounts(), read.inFlight); assert.deepEqual(account.lockedElsewhere, []);
    const r = x.planSpotSignals({ nowMs, maxQuoteAgeMs: 5_000, exitLeadMs: 0, freeCashRaw: cash ?? account.freeCashRaw, maxExposureRaw: krw(2_000_000), lossLeftRaw: krw(5_000_000), maxSlippageBps: 0n, exitSlippageBps: 100n, gapBps: 1_000n, maxDepthShareBps: 5_000n, toleranceRaw: 0n, maxOrders: 10,
      strategies: this.ids.map((strategyId) => ({ strategyId, sellsBySignal: true, maxAnswerAgeMs: 2 * MIN, maxEntryDelayMs: 3 * MIN, horizonMs: HOUR, maxOrderRaw: krw(100_000), maxLossRaw: krw(5_000), ...limits, parts: this.markets.map((market) => { const { opened, lastEntrySignalAtMs } = this.kept(strategyId, market); return { market, heldRaw: held(strategyId, market), opened, lastEntrySignalAtMs, signal: answers(strategyId, market, held(strategyId, market), opened) }; }) })),
      markets: this.markets.map((m) => facts(this.venue, m, { positionRaw: account.positions.find((p) => p.market === m)?.positionRaw ?? 0n, orderInFlight: read.inFlight.includes(m) })) });
    const planned = x.spotExecutionIntents(r, nowMs); for (const p of r.parts) this.memory.set(`${p.strategyId} ${p.market}`, x.rememberSpotRound(this.kept(p.strategyId, p.market), p, planned.some(({ intent }) => intent.side === "BUY" && intent.strategyId === p.strategyId && intent.market === p.market)));
    if (die === "stored") return { r, planned, read, records: [] };
    const records = []; for (const { intent } of planned) { let e = await this.service.createIntent(intent); this.known.push(e.executionId); if (die !== "made") { await this.service.approveRisk(e.executionId, "synthetic"); await this.service.queue(e.executionId); e = await this.service.submit(e.executionId); } records.push(e); }
    return { r, planned, read, records };
  }
  /** Every coin belongs to a strategy, and every KRW is in the account, in a result or still paid in. Rounding costs at most two units a booking. */
  check(start) {
    const read = this.seen(); for (const m of this.markets) assert.equal(total(read.holdings.filter((h) => h.market === m).map((h) => h.heldRaw)), this.venue.coins.get(m) ?? 0n);
    if (read.inFlight.length + read.feeUnknown.length + read.bookings.length > 0) return false; const books = this.ids.flatMap((id) => this.markets.map((m) => this.book(id, m))), cash = start + total(books.map((b) => b.realizedPnlRaw)) - total(books.map((b) => b.quoteCostRaw)), off = this.venue.cash / S - cash;
    assert.ok(off >= 0n && off <= 2n * BigInt(this.booked.size) + 1n, `off by ${off}`); return true;
  }
}
const big = (_k, v) => (typeof v === "bigint" ? `${v}n` : v), buy = (nowMs, stop, more = {}) => ({ action: "BUY", signalAtMs: nowMs, entryFromMs: nowMs, stop: { priceRaw: krw(stop), watch: "QUOTE" }, holdUntilMs: null, ...more }), say = (action, signalAtMs) => ({ action, signalAtMs });

test("a planned order becomes an intent with exact decimals, in all four shapes, and nothing else does", () => {
  const order = (side, type, priceRaw, quantityRaw, amountRaw) => ({ market: A, side, type, priceRaw, quantityRaw, amountRaw });
  const make = (o, ids = ["S"], parts = [{ strategyId: "S", market: A, entry: { signalAtMs: NOW } }]) => x.spotExecutionIntents({ parts, plan: { plan: { legs: [{ status: "ON_TARGET" }, { status: "ORDER", side: o.side, feasible: { order: o } }] }, legs: [{}, { market: A, strategyIds: ids }] } }, NOW)[0].intent;
  const head = (side, signalId) => ({ strategyId: "S", signalId, market: A, side, createdAt: "2001-01-08T00:00:00.000Z" }), id = x.spotSignalId("S", A, NOW);
  assert.deepEqual(make(order("BUY", "MARKET", null, null, krw(5_000))), { ...head("BUY", id), orderType: "MARKET", requestedQuantity: null, requestedQuoteAmount: "5000", limitPrice: null });
  assert.deepEqual(make(order("SELL", "MARKET", null, 1n, null)), { ...head("SELL", null), orderType: "MARKET", requestedQuantity: "0.00000001", requestedQuoteAmount: null, limitPrice: null });
  assert.deepEqual(make(order("BUY", "LIMIT", raw(0.0512), krw(100_000) + 10n, null)), { ...head("BUY", id), orderType: "LIMIT", requestedQuantity: "100000.0000001", requestedQuoteAmount: null, limitPrice: "0.0512" });
  assert.deepEqual(make(order("SELL", "LIMIT", krw(1_200), raw(0.5), null)), { ...head("SELL", null), orderType: "LIMIT", requestedQuantity: "0.5", requestedQuoteAmount: null, limitPrice: "1200" });
  assert.equal(make(order("SELL", "MARKET", null, 1n, null), ["S", "T"]).strategyId, '["S","T"]', "a sale for two is under the name of neither");
  const random = mulberry32(1); for (let i = 0; i < 2_000; i += 1) { const q = BigInt(Math.floor(random() * 2 ** (1 + Math.floor(random() * 52)))) + 1n; assert.equal(x.spotRaw(make(order("SELL", "MARKET", null, q, null)).requestedQuantity), q); }
  for (const bad of [order("BUY", "MARKET", null, 1n, null), order("BUY", "MARKET", null, 1n, 1n), order("BUY", "MARKET", 1n, null, 1n), order("SELL", "MARKET", null, null, 1n), order("SELL", "LIMIT", null, 1n, null), order("SELL", "MARKET", null, 0n, null), order("SELL", "MARKET", null, 1, null), { ...order("SELL", "MARKET", null, 1n, null), market: B }]) assert.throws(() => make(bad), /SPOT_EXECUTION_ORDER_INVALID/);
  for (const ids of [[], [""], ["[S"], ["S", "[T"]]) assert.throws(() => make(order("SELL", "MARKET", null, 1n, null), ids), /STRATEGY_INVALID/); assert.throws(() => make(order("BUY", "MARKET", null, null, 1n), ["T"]), /SIGNAL_MISSING/);
});

// ---- Reading executions, by hand.
const fill = (quantity, price, more = {}) => ({ fillId: "f", executionId: "e1", exchangeTradeId: "t1", quantity, price, fee: null, feeCurrency: null, executedAt: "2001-01-08T09:00:05+09:00", ...more });
const seen = (record, fills = [], booked = false, lastReason = "RECONCILIATION_MATCH") => ({ lastReason, record: { executionId: "e1", strategyId: "S", signalId: null, market: A, side: "SELL", state: "FILLED", totalFee: "0", feeCurrency: "KRW", createdAt: "2001-01-08T00:00:00.000Z", ...record }, fills, booked });
const BUY = { side: "BUY", signalId: x.spotSignalId("S", A, NOW), state: "CANCELED", totalFee: "1.000000001" };

test("executions read by hand: what is held, what is booked, and the fee rounded against the account", () => {
  const two = [fill("0.5", "1000.5"), fill("0.00000003", "0.1", { fillId: "g", exchangeTradeId: "t2", executedAt: "2001-01-08T09:00:04+09:00" })], r = x.readSpotExecutions([], [seen(BUY, two)], NOW + MIN);
  assert.deepEqual(r.holdings, [{ strategyId: "S", market: A, heldRaw: raw(0.5) + 3n, buy: { signalId: BUY.signalId, firstFillAtMs: NOW + 4_000, ended: true } }]);
  assert.deepEqual(r.bookings, [{ id: '["e1","S"]', executionId: "e1", strategyId: "S", market: A, side: "BUY", baseQtyRaw: raw(0.5) + 3n, quoteQtyRaw: raw(500.25) + 1n + raw(1) + 1n, ts: "2001-01-08T00:00:00.000Z" }]); assert.deepEqual([r.inFlight, r.neverSent, r.feeUnknown], [[], [], []]);
  const sold = x.readSpotExecutions([{ strategyId: "S", market: A, heldRaw: krw(2) }], [seen({ totalFee: "1.000000001" }, two)], NOW + MIN); assert.equal(sold.bookings[0].quoteQtyRaw, raw(500.25) - raw(1) - 1n); assert.equal(sold.holdings[0].heldRaw, krw(2) - raw(0.5) - 3n); assert.equal(sold.holdings[0].buy, null);
  const again = x.readSpotExecutions([{ strategyId: "S", market: A, heldRaw: raw(0.5) + 3n }], [seen(BUY, two, true)], NOW + MIN); assert.deepEqual(again.holdings, r.holdings, "booked: the same holding and the same buy"); assert.deepEqual(again.bookings, []);
  assert.equal(x.readSpotExecutions([], [seen(BUY, [two[0]])], NOW + 1_000).holdings[0].buy.firstFillAtMs, NOW + 1_000, "a venue clock that runs ahead");
  const open = x.readSpotExecutions([], [seen({ ...BUY, state: "PARTIALLY_FILLED" }, two)], NOW); assert.deepEqual([open.inFlight, open.bookings, open.holdings[0].heldRaw, open.holdings[0].buy.ended], [[A], [], raw(0.5) + 3n, false], "held at once, booked when it ends");
  // Shared out in the order of the names: the first is used up, the second keeps a rest.
  const shared = x.readSpotExecutions([{ strategyId: "T", market: A, heldRaw: krw(3) }, { strategyId: "S", market: A, heldRaw: krw(1) }], [seen({ strategyId: '["S","T"]', totalFee: "1" }, [fill("2", "1000")])], NOW); assert.deepEqual(shared.bookings.map((b) => [b.strategyId, b.baseQtyRaw, b.quoteQtyRaw]), [["S", krw(1), raw(999.5)], ["T", krw(1), raw(999.5)]]); assert.deepEqual(shared.holdings.map((h) => h.heldRaw), [krw(2), 0n]);
  assert.deepEqual(x.readSpotExecutions([{ strategyId: "T", market: A, heldRaw: krw(3) }, { strategyId: "S", market: A, heldRaw: krw(1) }], [seen({ strategyId: '["S","T"]' }, [fill("0.5", "1000")])], NOW).bookings.map((b) => b.strategyId), ["S"], "no line for a strategy that sold nothing");
  assert.equal(x.readSpotExecutions([{ strategyId: "S", market: A, heldRaw: krw(1) }], [seen({ totalFee: "5" }, [fill("0.00000001", "1000")])], NOW).bookings[0].quoteQtyRaw, 0n, "a fee above the sale");
});

test("a fee that is not known keeps the money out of the books and nothing else, and what comes later waits behind it", () => {
  const next = { executionId: "e2", createdAt: "2001-01-08T00:01:00.000Z" }, later = (r = {}) => seen({ ...next, totalFee: "1", ...r }, [fill("1", "1000", { executionId: "e2", exchangeTradeId: "t9" })]);
  for (const bad of [{ totalFee: null }, { feeCurrency: null }, { feeCurrency: "BTC" }]) { const r = x.readSpotExecutions([], [seen({ ...BUY, ...bad }, [fill("3", "1000")]), later()], NOW); assert.deepEqual([r.feeUnknown, r.bookings, r.holdings[0].heldRaw, r.inFlight], [["e1"], [], krw(2), []]); }
  const ends = (lastReason, fee = null) => x.readSpotExecutions([{ strategyId: "S", market: A, heldRaw: krw(2) }], [{ ...seen({ totalFee: "0.4" }, [fill("1", "1000", { fee: "0.4", feeCurrency: "KRW" }), fill("1", "1000", { exchangeTradeId: "t2", fee })]), lastReason }], NOW);
  for (const reason of ["FILL_COMPLETE", null, undefined, ""]) assert.deepEqual([ends(reason).feeUnknown, ends(reason).bookings, ends(reason).holdings[0].heldRaw], [["e1"], [], 0n], String(reason)); assert.deepEqual(ends("FILL_COMPLETE", "0").feeUnknown, [], "every fill came with its own fee"); for (const reason of ["RECONCILIATION_MATCH", "CANCEL_RACE_FILLED"]) assert.equal(ends(reason).bookings.length, 1);
  const other = x.readSpotExecutions([{ strategyId: "S", market: B, heldRaw: krw(1) }], [seen({ ...BUY, totalFee: null }, [fill("3", "1000")]), later({ market: B })], NOW); assert.deepEqual(other.bookings.map((b) => b.executionId), ["e2"], "another market does not wait");
});

test("states: what has ended, what was never sent, and what nobody can know yet", () => {
  const of = (state, side = "BUY") => { const r = x.readSpotExecutions([], [seen(side === "BUY" ? { ...BUY, state } : { state })], NOW); return [r.inFlight.length, r.neverSent.length, r.holdings[0]?.buy?.ended]; };
  for (const state of ["RISK_REJECTED", "REJECTED", "CANCELED", "EXPIRED", "FILLED", "RECONCILED"]) assert.deepEqual(of(state), [0, 0, true], state); for (const state of ["INTENT_CREATED", "RISK_APPROVED", "QUEUED"]) assert.deepEqual(of(state), [1, 1, false], state);
  for (const state of ["SUBMITTING", "ACCEPTED", "SUBMISSION_UNKNOWN", "PARTIALLY_FILLED", "CANCEL_REQUESTED", "CANCELING", "RECONCILIATION_REQUIRED", "of tomorrow"]) assert.deepEqual(of(state), [1, 0, false], state); assert.deepEqual(of("ACCEPTED", "SELL"), [1, 0, undefined]);
  assert.deepEqual(Object.keys(exec.allowedExecutionTransitions()).filter((s) => of(s)[0] === 0).sort(), ["CANCELED", "EXPIRED", "FILLED", "RECONCILED", "REJECTED", "RISK_REJECTED"], "the same ends as the execution service");
  const memory = { opened: null, lastEntrySignalAtMs: null, buying: { signalAtMs: NOW, stop: { priceRaw: 1n, watch: "QUOTE" }, holdUntilMs: null } }, none = x.readSpotExecutions([], [], NOW), ask = (m, r, complete) => x.spotFillsSeen(m, "S", A, r, complete);
  assert.deepEqual(ask(memory, none, true), { heldRaw: 0n, buyFirstFillAtMs: null, buyEnded: true }, "never made"); assert.equal(ask(memory, none, false).buyEnded, false); assert.equal(ask(memory, none, undefined).buyEnded, false); assert.equal(ask(x.EMPTY_SPOT_STRATEGY_MEMORY, none, false).buyEnded, true);
  const mine = x.readSpotExecutions([], [seen({ ...BUY, state: "PARTIALLY_FILLED" }, [fill("1", "1000")])], NOW + MIN); assert.deepEqual(ask(memory, mine, true), { heldRaw: krw(1), buyFirstFillAtMs: NOW + 5_000, buyEnded: false }); assert.deepEqual(ask({ ...memory, buying: { ...memory.buying, signalAtMs: NOW + 1 } }, mine, false), { heldRaw: krw(1), buyFirstFillAtMs: null, buyEnded: false }, "the fills of another signal are not taken for this one");
});

test("records that cannot be are an alarm", () => {
  const held = [{ strategyId: "S", market: A, heldRaw: krw(1) }], bad = (list, code, books = held) => assert.throws(() => x.readSpotExecutions(books, list, NOW), new RegExp(code)), one = (more, f = {}) => [seen(more, [fill("1", "1000", f)])];
  bad(one({}, { quantity: "1.00000001" }), "SALE_ABOVE_PARTS"); bad([seen({ strategyId: "T" }, [fill("1", "1000")])], "SALE_ABOVE_PARTS"); bad(one({}, { executionId: "e2" }), "FILLS_INVALID"); bad([seen({}, [fill("0.1", "1"), fill("0.1", "1")])], "FILLS_INVALID"); for (const state of ["QUEUED", "RISK_REJECTED"]) bad(one({ state }), "FILLS_INVALID");
  for (const quantity of ["0", "-1", "", "1e3", "0.000000001", 1, null]) bad(one({}, { quantity }), "FILLS_INVALID"); for (const price of ["0", "x", undefined]) bad(one({}, { price }), "FILLS_INVALID"); bad([seen(BUY, [fill("1", "1", { executedAt: "soon" })])], "FILLS_INVALID"); for (const totalFee of ["", "-1", "x", 1, undefined]) bad(one({ totalFee }), "FEE_INVALID");
  for (const strategyId of ["", "[", "[]", '["S"]', '["S","S"]', '["S",""]', '["S",1]', '["S","[T"]']) bad(one({ strategyId }), "STRATEGY_INVALID"); bad([seen({ ...BUY, strategyId: '["S","T"]' })], "RECORD_INVALID"); bad([seen({ ...BUY, signalId: null })], "RECORD_INVALID"); bad([seen({ side: "sell" })], "RECORD_INVALID"); bad([seen({}), seen({})], "RECORD_INVALID");
  bad([seen({ createdAt: "2001-01-08T00:00:01.000Z" }), seen({ executionId: "e2" })], "RECORD_INVALID"); bad([seen({ state: "ACCEPTED" }), seen({ executionId: "e2" })], "ORDER_OF_EXECUTIONS"); bad([seen({ state: "ACCEPTED" }, [], true)], "ORDER_OF_EXECUTIONS"); bad([...one({ totalFee: null }), seen({ executionId: "e2" }, [], true)], "ORDER_OF_EXECUTIONS");
  bad([], "BOOKS_INVALID", [...held, ...held]); bad([], "BOOKS_INVALID", [{ ...held[0], heldRaw: -1n }]); bad([], "BOOKS_INVALID", [{ ...held[0], heldRaw: 1 }]);
});

// ---- The real surge-pullback evaluator, through the real execution service and the real mapping.
const SPEC = { candidateId: "synthetic", familyId: oft.SURGE_PULLBACK_FAMILY_ID, specificationHash: "a".repeat(64), costModelVersion: "v", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 20, maxSlippageBps: 20 } }, MODEL = { version: "v", feeRate: 0.0005, spreadBps: 10, slippageBps: 5, evidenceSha256: "0".repeat(64) }, SHAPE = [1000, 1000, 1000, 1000, 1040, 1030, 1025, 1028, 1032];
/** The evaluator is told of its own part only: the fills and the fee of its last buy, and what is left of it. */
function surge(account, closes, heldRaw, opened) {
  const now = account.venue.now, bars = closes.map((close, i) => ({ minuteStartAt: NOW + i * MIN, closeAvailableAt: NOW + (i + 1) * MIN, close }));
  if (heldRaw === 0n) return x.spotSignalOfPaperDecision(oft.evaluatePaperSurgePullbackCandidate({ spec: SPEC, market: A, bars, now, positionContext: { status: "FLAT" } }));
  const b = account.book("OFT", A), cost = Number(b.quoteCostRaw) / 1e8, quantity = Number(heldRaw) / 1e8;
  const out = oft.evaluateSurgePullbackExit({ position: { status: "OPEN", market: A, firstEntryFillAt: opened.openedAtMs, quantity, grossAverageEntryPrice: cost / 1.0005 / quantity, entryFees: cost - cost / 1.0005, entryEvidence: { support: Number(opened.stop.priceRaw) / 1e8, costModelVersion: "v" } }, bars, now, retainedFromMinuteStartAt: NOW, costModel: MODEL });
  return x.spotSignalOfPaperDecision({ action: out.action, observedAt: out.observedAt });
}

for (const sqlite of [false, true]) test(`surge pullback from the signal to an empty account, ${sqlite ? "SQLite" : "in memory"}: bought in pieces, lost answer, restart, a sale cancelled half way`, async () => {
  const venue = new Venue(krw(1_000_000)), account = new Account(venue, ["OFT"], { sqlite }), closes = [], minute = (close) => { closes.push(close); venue.price.set(A, close); venue.now = NOW + closes.length * MIN + 300; }, go = (options) => account.round((_id, _m, held, opened) => surge(account, closes, held, opened), options);
  for (const close of SHAPE.slice(0, -1)) { minute(close); assert.equal((await go()).planned.length, 0); }
  minute(SHAPE.at(-1)); venue.lose = true; const bought = await go(); assert.equal(bought.records[0].state, "SUBMISSION_UNKNOWN", "the venue took the order and the answer was lost"); assert.equal(bought.planned[0].intent.orderType, "MARKET"); assert.equal(venue.orders.size, 1);
  const support = account.kept("OFT", A).buying.stop; assert.deepEqual(support, { priceRaw: krw(1_025), watch: "STRATEGY" });
  account.restart(); venue.now += 400; venue.fill(A, 40n, false); let read = await account.settle(); assert.deepEqual([read.inFlight, account.booked.size], [[A], 0]); assert.ok(read.holdings[0].heldRaw > 0n); assert.deepEqual(account.kept("OFT", A).opened, { openedAtMs: NOW + 9 * MIN, stop: support, holdUntilMs: null, exiting: null }, "held with its stop from the first piece on");
  assert.equal((await go()).planned.length, 0, "nothing while the order is open"); assert.equal(venue.posts, 1, "never sent twice");
  venue.fill(A, 100n, true); await account.settle(); assert.equal(account.repo.get(account.known[0]).state, "CANCELED", "a market buy ends as cancelled and has bought"); assert.equal(account.book("OFT", A).baseQtyRaw, venue.coins.get(A)); assert.equal(account.kept("OFT", A).buying, null); account.check(krw(1_000_000));
  minute(1_030); assert.equal((await go()).planned.length, 0); minute(1_024); const sale = await go(); assert.equal(sale.r.parts[0].exit.reason, "STRATEGY_EXIT"); assert.equal(sale.planned[0].intent.side, "SELL");
  venue.now += 500; venue.fill(A, 30n, false); await account.settle(); const id = account.known.at(-1); assert.equal(account.repo.get(id).state, "PARTIALLY_FILLED"); await account.service.requestCancel(id); assert.equal((await account.service.cancel(id)).state, "CANCELED"); await account.settle(); account.check(krw(1_000_000));
  minute(1_040); const last = await go(); assert.equal(last.r.parts[0].exit.action, "EXIT", "a sale once begun goes on, although the price came back"); assert.equal(last.planned[0].intent.requestedQuantity, text(venue.coins.get(A)));
  venue.fill(A, 100n, false); await account.settle(); assert.equal(venue.coins.get(A), 0n); assert.deepEqual(account.kept("OFT", A), { opened: null, lastEntrySignalAtMs: NOW + 9 * MIN, buying: null }); assert.equal(account.booked.size, 3); account.check(krw(1_000_000));
  const result = account.book("OFT", A); assert.equal(result.quoteCostRaw, 0n); assert.ok(venue.cash / S - krw(1_000_000) - result.realizedPnlRaw <= 6n, "the result of the strategy is the change of the cash");
});

test("not enough money at the venue: nothing is held, the signal is not used up, and the next try is smaller", async () => {
  const venue = new Venue(krw(30_000)), account = new Account(venue, ["S"]), signal = buy(NOW, 950); venue.price.set(A, 1_000);
  const first = await account.round(() => signal, { cash: krw(200_000) }); assert.equal(first.records[0].state, "REJECTED"); assert.ok(x.spotRaw(first.planned[0].intent.requestedQuoteAmount) > krw(30_000)); assert.notEqual(account.kept("S", A).buying, null);
  venue.now += 1_000; const second = await account.round(() => signal); assert.equal(second.records[0].state, "ACCEPTED"); assert.ok(x.spotRaw(second.planned[0].intent.requestedQuoteAmount) < krw(30_000)); venue.fill(A, 100n, true); await account.settle(); assert.equal(account.kept("S", A).lastEntrySignalAtMs, NOW); account.check(krw(30_000));
  const poor = new Account(new Venue(krw(5_001)), ["S"]); poor.venue.price.set(A, 1_000); const none = await poor.round(() => signal); assert.equal(none.planned.length, 0); assert.notEqual(none.r.parts[0].noEntry, null);
});

test("a process that dies between two steps: before the intent nothing was sent, and an intent that was never sent keeps its market closed until it is closed", async () => {
  const venue = new Venue(krw(1_000_000)), account = new Account(venue, ["S"]); venue.price.set(A, 1_000); await account.round(() => buy(NOW, 950), { die: "stored" }); assert.notEqual(account.kept("S", A).buying, null);
  account.restart(); venue.now += 1_000; await account.settle(); assert.deepEqual(account.kept("S", A), x.EMPTY_SPOT_STRATEGY_MEMORY); await account.round(() => buy(NOW, 950), { die: "made" }); assert.equal(venue.posts, 0);
  account.restart(); venue.now += 1_000; const read = await account.settle(); assert.deepEqual([read.neverSent, read.inFlight], [account.known, [A]]); assert.equal((await account.round(() => buy(NOW, 950))).r.parts[0].noEntry, "ORDER_IN_FLIGHT"); assert.equal(account.repo.get(account.known[0]).state, "INTENT_CREATED", "the recovery of the execution service leaves it as it is");
  await account.service.rejectRisk(account.known[0], "synthetic", "NEVER_SENT"); const after = await account.round(() => buy(NOW, 950)); assert.equal(after.records[0].state, "ACCEPTED"); venue.fill(A, 100n, true); await account.settle(); account.check(krw(1_000_000));
});

test("two strategies in one market: each has its own part, one sale for both is shared out, and a stop of one leaves the other alone", async () => {
  const venue = new Venue(krw(1_000_000)), account = new Account(venue, ["S", "T"]), at = (price) => { venue.now += MIN; venue.price.set(A, price); }; venue.price.set(A, 1_000);
  const answers = (sell) => (id) => (sell.includes(id) ? say("SELL", venue.now) : say("HOLD", venue.now)), fillAll = async (part = 100n, end = true) => { venue.fill(A, part, end); await account.settle(); account.check(krw(1_000_000)); };
  await account.round((id) => buy(venue.now, id === "S" ? 900 : 950)); await fillAll(); at(1_001); await account.round((id, _m, held) => (held > 0n ? say("HOLD", venue.now) : buy(venue.now, 950))); await fillAll();
  const part = (id) => account.book(id, A).baseQtyRaw, both = [part("S"), part("T")]; assert.ok(both.every((n) => n > 0n)); assert.equal(both[0] + both[1], venue.coins.get(A));
  at(1_002); const sale = await account.round(answers(["S", "T"])); assert.equal(sale.planned.length, 1); assert.deepEqual(sale.planned[0].strategyIds, ["S", "T"]); assert.equal(sale.planned[0].intent.strategyId, '["S","T"]'); await fillAll(60n);
  assert.equal(part("S"), 0n); assert.equal(both[1] - part("T"), ((both[0] + both[1]) * 60n) / 100n - both[0], "the first is sold out, the second has the rest"); assert.equal(account.kept("S", A).opened, null); assert.equal(account.kept("T", A).opened.exiting, "STRATEGY_EXIT");
  at(1_003); const rest = await account.round(answers([])); assert.deepEqual(rest.planned[0].strategyIds, ["T"]); await fillAll(); assert.equal(venue.coins.get(A), 0n);
  at(1_000); await account.round((id) => buy(venue.now, id === "S" ? 950 : 900)); await fillAll(); at(1_001); await account.round((id, _m, held) => (held > 0n ? say("HOLD", venue.now) : buy(venue.now, 900))); await fillAll(); const t = part("T"); at(940); const stop = await account.round(answers([])); assert.deepEqual(stop.planned.map((p) => p.strategyIds), [["S"]]); assert.equal(stop.r.parts[0].exit.reason, "STOP_REACHED"); await fillAll(); assert.equal(part("T"), t); assert.equal(part("S"), 0n);
});

for (const [name, first] of [["in one go", null], ["in pieces", 40n]]) for (const how of ["found by the recovery", "found by a cancel"]) test(`a sale filled ${name} whose end is saved without the last fee, ${how}: it is reported, not booked with too small a fee`, async () => {
  const venue = new Venue(krw(1_000_000)), account = new Account(venue, ["S"]); venue.price.set(A, 1_000); await account.round(() => buy(NOW, 950)); venue.fill(A, 100n, true); venue.now += MIN; await account.round(() => say("SELL", venue.now)); const id = account.known.at(-1), held = account.book("S", A).baseQtyRaw; assert.ok(held > 0n);
  if (first !== null) { venue.fill(A, first, false); await account.settle(); assert.equal(account.repo.get(id).state, "PARTIALLY_FILLED"); } const partFee = account.repo.get(id).totalFee; if (how === "found by a cancel") await account.service.requestCancel(id); venue.fill(A, 100n, false);
  const save = account.repo.save.bind(account.repo); account.repo.save = (record, transition) => { const done = save(record, transition); if (record.state === "FILLED") { account.repo.save = save; throw new Error("the process dies here"); } return done; };
  const read = await account.settle(); assert.equal(account.repo.get(id).state, "FILLED"); assert.equal(account.repo.get(id).totalFee, partFee, "the fee of the first piece or none, and no recovery looks at an execution that has ended");
  assert.deepEqual([read.feeUnknown, read.bookings, read.inFlight, read.holdings[0].heldRaw], [[id], [], [], 0n]); assert.equal(account.book("S", A).baseQtyRaw, held); assert.equal(account.kept("S", A).opened, null);
});

test("random worlds: pieces, lost answers, restarts, cancels, no money and clocks that differ, with two strategies in two markets", async () => {
  const count = {}, add = (k, n = 1) => { count[k] = (count[k] ?? 0) + n; };
  for (let run = 0; run < 60; run += 1) {
    const random = mulberry32(run + 1), start = krw(300_000), venue = new Venue(start), markets = [A, B], account = new Account(venue, ["S", "T"], { markets, sqlite: run % 10 === 0 }), stops = new Map(); for (const m of markets) venue.price.set(m, 1_000); venue.ahead = Math.floor((random() - 0.5) * 6_000);
    for (let i = 0; i < 40; i += 1) {
      const early = { rows: venue.accounts(), askedAtMs: venue.now + 1 }, compare = (when, answer) => { for (const [asset, status] of Object.entries(account.compare(start, answer))) { assert.notEqual(status, "MISMATCH", `${run} ${i} ${when} ${asset}`); add(`${when} ${asset === "KRW" ? "cash" : "coin"} ${status}`); } };
      venue.now = NOW + i * MIN + Math.floor(random() * 999); for (const m of markets) { venue.price.set(m, Math.max(200, Math.round(venue.price.get(m) * (1 + (random() - 0.5) * 0.06)))); if (random() < 0.8) { const open = [...venue.orders.values()].find((o) => o.market === m && o.state === "wait"); venue.fill(m, random() < 0.4 ? 37n : 100n, open?.filled > 0n || random() < 0.5); } }
      if (random() < 0.2) { account.restart(); add("restart"); } if (random() < 0.15) venue.lose = true;
      for (const e of await account.service.listActiveExecutions()) if (e.state === "PARTIALLY_FILLED" && random() < 0.5) { await account.service.requestCancel(e.executionId); await account.service.cancel(e.executionId); add("cancel"); }
      const out = await account.round((id, m, held) => { if (held > 0n) { assert.deepEqual(account.kept(id, m).opened.stop, stops.get(`${id} ${m} ${account.kept(id, m).lastEntrySignalAtMs}`), "the stop of its own buy"); return say(random() < 0.15 ? "SELL" : "HOLD", venue.now); } const stop = buy(venue.now, Math.floor(venue.price.get(m) * 0.97)); if (random() < 0.5) return say("HOLD", venue.now); stops.set(`${id} ${m} ${venue.now}`, stop.stop); return stop; }, { cash: random() < 0.1 ? krw(900_000) : undefined });
      venue.lose = false; account.check(start); compare("now"); compare("early", early); for (const e of out.records) add(e.state); for (const p of out.planned) add(p.strategyIds.length > 1 ? "shared" : p.intent.side); for (const p of out.r.parts) if (p.exit.action === "EXIT") add(p.exit.reason);
      for (const h of out.read.holdings) if (h.heldRaw > 0n) assert.ok(account.kept(h.strategyId, h.market).opened.openedAtMs <= venue.now, "never opened in the future");
    }
    venue.now += MIN; for (const m of markets) venue.fill(m, 100n, true); const last = await account.settle(); assert.deepEqual([last.inFlight, last.feeUnknown], [[], []]); assert.ok(account.check(start)); for (const id of account.ids) for (const m of markets) { const a = account.book(id, m), b = account.ledger.rebuildFromLedger("w", id, m); assert.deepEqual([b.baseQtyRaw, b.quoteCostRaw, b.realizedPnlRaw], [a.baseQtyRaw, a.quoteCostRaw, a.realizedPnlRaw]); } assert.equal(venue.orders.size + (count.REJECTED ?? 0) - (count.before ?? 0), venue.posts); count.before = count.REJECTED ?? 0; account.db.close?.();
  }
  for (const k of ["BUY", "SELL", "shared", "cancel", "restart", "ACCEPTED", "REJECTED", "SUBMISSION_UNKNOWN", "STOP_REACHED", "STRATEGY_EXIT", "now cash MATCHED", "now coin MATCHED", "now cash ORDER_OPEN", "now coin ORDER_OPEN", "early cash MATCHED", "early coin MATCHED", "early cash JUST_CHANGED", "early coin JUST_CHANGED"]) assert.ok((count[k] ?? 0) >= 20, `${k} ${JSON.stringify(count)}`);
});

test("the account against the books: everything that is not in the books is found, and a deposit that is told is not", async () => {
  const start = krw(300_000), venue = new Venue(start), account = new Account(venue, ["S", "T"], { markets: [A, B] }), ok = { AAA: "MATCHED", BBB: "MATCHED", KRW: "MATCHED" }; for (const m of [A, B]) venue.price.set(m, 1_000);
  await account.round((id) => (id === "S" ? buy(venue.now, 950) : say("HOLD", venue.now))); venue.now += 1_000; for (const m of [A, B]) venue.fill(m, 100n, true); await account.settle(); venue.now += 1_000;
  assert.deepEqual(account.compare(start), ok); const rows = venue.accounts(), now = venue.now + 1, change = (currency, row) => ({ askedAtMs: now, rows: rows.map((r) => (r.currency === currency ? { ...r, ...row(r) } : r)) }), less = (r) => ({ balance: (Number(r.balance) - 1).toFixed(8) });
  assert.deepEqual(account.compare(start, change("AAA", less)), { ...ok, AAA: "MISMATCH" }); assert.deepEqual(account.compare(start, change("KRW", less)), { ...ok, KRW: "MISMATCH" });
  assert.deepEqual(account.compare(start, { askedAtMs: now, rows: rows.filter((r) => r.currency !== "BBB") }), { ...ok, BBB: "MISMATCH" }, "coins that are gone from the answer");
  assert.deepEqual(account.compare(start, { askedAtMs: now, rows: [...rows, { ...rows[1], currency: "CCC", balance: "0.5", locked: "0" }] }), { ...ok, CCC: "MISMATCH" }, "a coin nobody knows");
  assert.deepEqual(account.compare(start, change("AAA", (r) => ({ balance: "0", locked: r.balance }))), { ...ok, AAA: "MISMATCH" }, "locked by an order that is not ours");
  venue.cash += krw(7) * S; assert.deepEqual(account.compare(start), { ...ok, KRW: "MISMATCH" }); assert.deepEqual(account.compare(start + krw(7)), ok); venue.cash -= krw(7) * S;
  const known = account.known; account.known = []; assert.deepEqual(account.compare(start), ok, "executions that are booked and long over need not be given"); account.known = known;
  const lost = account.known.at(-1), m = account.repo.get(lost).market, entries = account.entries.list().filter((e) => e.symbol !== m), booked = account.books().filter((b) => b.market !== m), executions = account.executions().filter((e) => e.record.executionId !== lost);
  assert.deepEqual(account.compare(start, undefined, { entries, booked, executions }), { ...ok, [m.slice(4)]: "MISMATCH", KRW: "MISMATCH" }, "an execution that the books do not know");
  assert.throws(() => account.compare(start, undefined, { entries }), /SPOT_ACCOUNT_LEDGER_AND_POSITIONS_DIFFER/);
});
