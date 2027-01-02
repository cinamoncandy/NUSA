"use strict";
// For the spot tests: an invented venue that answers in the shapes of Upbit, and one account on top of it, as CORE would have to keep it: the real execution service,
// the real Upbit mapping, the existing position ledger. No network, no key, no real price.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../../dist/apps/execution/src/index.js"), exec = require("../../dist/apps/execution/src/durable-execution.js"), upbit = require("../../dist/apps/desktop/src/exchange/upbitExecutionRestClient.js"), rest = require("../../dist/apps/desktop/src/exchange/upbitRestAdapter.js"), { UpbitAccountReconciliationProvider } = require("../../dist/apps/desktop/src/exchange/upbitReconciliationAdapter.js");
const oft = require("../../dist/apps/cloud/src/paperSurgePullbackContract.js"), contracts = require("../../dist/packages/contracts/src/index.js"), storage = require("../../dist/packages/storage/src/index.js"), durable = require("../../dist/packages/storage/src/durable-execution.js"), spec = require("../../dist/apps/cloud/src/researchVenueSpec.js"), { mulberry32 } = require("../../scripts/lib/preregisteredStudyStats.js");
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
  constructor(venue, ids, { sqlite = false, markets = [A], db = new storage.SqliteDatabase() } = {}) {
    Object.assign(this, { venue, ids, markets, memory: new Map(), known: [], booked: new Set(), held: [], changed: new Map() }); this.db = db; this.snapshots = new storage.SqliteStrategyPositionSnapshotRepository(this.db);
    this.ledger = new storage.StrategyPositionSnapshotService(this.entries = new storage.SqlitePositionLedgerRepository(this.db), this.snapshots, new storage.SqliteAppliedLedgerMarkerRepository(this.db), this.db); this.repo = sqlite ? new durable.SqliteDurableExecutionRepository(this.db) : new exec.InMemoryExecutionRepository(); this.restart();
  }
  restart() { this.service = new exec.ExecutionService(this.repo, new upbit.UpbitExchangeExecutionPort(new Client(this.venue)), true); }
  /** A new process: nothing is left but the database and the venue. Booked executions are in the ledger; the others had not ended before the recovery ran. */
  async cold({ rows = new Map([...this.memory].map(([key, m]) => [key, x.spotMemoryText(...key.split(" "), m)])), decided = () => null } = {}) {
    const next = new Account(this.venue, this.ids, { sqlite: true, markets: this.markets, db: this.db }), open = next.repo.listActive().map((r) => r.executionId); next.booked = new Set(next.entries.list().map((e) => e.sourceTradeId)); next.changed = this.changed;
    next.known = [...new Set([...next.booked, ...open])].sort((a, b) => (next.repo.get(a).createdAt < next.repo.get(b).createdAt ? -1 : next.repo.get(a).createdAt > next.repo.get(b).createdAt ? 1 : this.known.indexOf(a) - this.known.indexOf(b)));
    await next.service.replayRecovery(); next.recovered = new Map();
    for (const id of this.ids) for (const m of this.markets) { const key = `${id} ${m}`, got = x.recoverSpotMemory({ strategyId: id, market: m, stored: x.readSpotMemoryText(id, m, rows.get(key) ?? null), booked: next.books(), executions: next.executions(), decided: decided(key), nowMs: this.venue.now }); next.recovered.set(key, got); next.memory.set(key, got.memory); }
    return next;
  }
  /** For comparison only: what this process would know now, had it not ended. The new one has booked meanwhile. */
  async outlived() { this.booked = new Set(this.entries.list().map((e) => e.sourceTradeId)); return this.settle(); }
  /** Overridden where the order of the writes matters. */
  together(write) { this.db.transaction(write); }
  made() {}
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
    this.together(() => { for (const b of read.bookings) { const entry = contracts.makePositionLedgerEntry({ id: b.id, walletId: "w", strategyId: b.strategyId, symbol: b.market, side: b.side, baseQtyRaw: b.baseQtyRaw, quoteQtyRaw: b.quoteQtyRaw, ts: b.ts, createdAt: b.ts, sourceTradeId: b.executionId }); this.ledger.appendAndApply(entry); this.ledger.appendAndApply(entry); } }); for (const b of read.bookings) this.booked.add(b.executionId);
    for (const id of this.ids) for (const m of this.markets) this.memory.set(`${id} ${m}`, x.rememberSpotFills(this.kept(id, m), x.spotFillsSeen(this.kept(id, m), id, m, read, true)));
    if (again) { const before = JSON.stringify([...this.memory], big), same = await this.settle(false); assert.deepEqual(same.holdings, read.holdings); assert.deepEqual(same.bookings, []); assert.equal(JSON.stringify([...this.memory], big), before, "the same facts twice change nothing"); }
    return read;
  }
  async round(answers, { die = null, cash, limits = {}, dayLimitRaw = null } = {}) {
    const nowMs = this.venue.now, read = await this.settle(), held = (id, m) => read.holdings.find((h) => h.strategyId === id && h.market === m)?.heldRaw ?? 0n, account = x.upbitAccountFacts(this.venue.accounts(), read.inFlight); assert.deepEqual(account.lockedElsewhere, []);
    const loss = this.loss = dayLimitRaw === null ? null : this.lossLeft(dayLimitRaw);
    const r = x.planSpotSignals({ nowMs, maxQuoteAgeMs: 5_000, exitLeadMs: 0, freeCashRaw: cash ?? account.freeCashRaw, maxExposureRaw: krw(2_000_000), lossLeftRaw: loss === null ? krw(5_000_000) : loss.leftRaw ?? 0n, maxSlippageBps: 0n, exitSlippageBps: 100n, gapBps: 1_000n, maxDepthShareBps: 5_000n, toleranceRaw: 0n, maxOrders: 10,
      strategies: this.ids.map((strategyId) => ({ strategyId, sellsBySignal: true, maxAnswerAgeMs: 2 * MIN, maxEntryDelayMs: 3 * MIN, horizonMs: HOUR, maxOrderRaw: krw(100_000), maxLossRaw: krw(5_000), ...limits, parts: this.markets.map((market) => { const { opened, lastEntrySignalAtMs } = this.kept(strategyId, market); return { market, heldRaw: held(strategyId, market), opened, lastEntrySignalAtMs, signal: answers(strategyId, market, held(strategyId, market), opened) }; }) })),
      markets: this.markets.map((m) => facts(this.venue, m, { positionRaw: account.positions.find((p) => p.market === m)?.positionRaw ?? 0n, orderInFlight: read.inFlight.includes(m) })) });
    const planned = x.spotExecutionIntents(r, nowMs); for (const p of r.parts) this.memory.set(`${p.strategyId} ${p.market}`, x.rememberSpotRound(this.kept(p.strategyId, p.market), p, planned.some(({ intent }) => intent.side === "BUY" && intent.strategyId === p.strategyId && intent.market === p.market)));
    if (die === "stored") return { r, planned, read, records: [] };
    const records = []; for (const { intent } of planned) { let e = await this.service.createIntent(intent); this.known.push(e.executionId); this.made(e.executionId); if (die !== "made") { await this.service.approveRisk(e.executionId, "synthetic"); await this.service.queue(e.executionId); e = await this.service.submit(e.executionId); } records.push(e); }
    return { r, planned, read, records };
  }
  /** What may still be lost today, from the same books and the same prices as the round. */
  lossLeft(dayLimitRaw, read = this.seen(), more = {}) { return x.spotLossLeft({ accountId: "w", entries: this.entries.list(), read, bids: this.markets.map((market) => ({ market, bidRaw: krw(this.venue.price.get(market)) })), nowMs: this.venue.now, dayLimitRaw, fillWithinMs: MIN, ...more }); }
  /** Every coin belongs to a strategy, and every KRW is in the account, in a result or still paid in. Rounding costs at most two units a booking. */
  check(start) {
    const read = this.seen(); for (const m of this.markets) assert.equal(total(read.holdings.filter((h) => h.market === m).map((h) => h.heldRaw)), this.venue.coins.get(m) ?? 0n);
    if (read.inFlight.length + read.feeUnknown.length + read.bookings.length > 0) return false; const books = this.ids.flatMap((id) => this.markets.map((m) => this.book(id, m))), cash = start + total(books.map((b) => b.realizedPnlRaw)) - total(books.map((b) => b.quoteCostRaw)), off = this.venue.cash / S - cash;
    assert.ok(off >= 0n && off <= 2n * BigInt(this.booked.size) + 1n, `off by ${off}`); return true;
  }
}
const big = (_k, v) => (typeof v === "bigint" ? `${v}n` : v), buy = (nowMs, stop, more = {}) => ({ action: "BUY", signalAtMs: nowMs, entryFromMs: nowMs, stop: { priceRaw: krw(stop), watch: "QUOTE" }, holdUntilMs: null, ...more }), say = (action, signalAtMs) => ({ action, signalAtMs });

/** Everything a caller has to keep is in the one database: the memories, and the ids of executions that are not booked yet. */
class Kept extends Account {
  constructor(venue, ids, options) {
    super(venue, ids, { ...options, sqlite: true }); this.options = options; this.db.connection.exec("CREATE TABLE IF NOT EXISTS memories (name TEXT PRIMARY KEY, body TEXT); CREATE TABLE IF NOT EXISTS unbooked (id TEXT PRIMARY KEY)");
    const put = (key, m) => this.db.connection.prepare("INSERT INTO memories VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET body = excluded.body").run(key, x.spotMemoryText(...key.split(" "), m)); this.memory = new (class extends Map { set(key, m) { if (this.get(key) !== m) put(key, m); return super.set(key, m); } })();
  }
  made(id) { if (this.options.noIds !== true) this.db.connection.prepare("INSERT INTO unbooked VALUES (?)").run(id); }
  together(write) { if (this.options.apart === true) write(); else super.together(write); }
  /** A change that the table of the service allows and that none of its methods makes. */
  close(id, state, reasonCode) { const record = this.repo.get(id); this.repo.save({ ...record, state, version: record.version + 1 }, { transitionId: `${id}-${reasonCode}`, executionId: id, fromState: record.state, toState: state, reasonCode, metadata: {}, createdAt: record.updatedAt, sequence: record.version + 1 }); }
  async start() {
    const all = (sql) => this.db.connection.prepare(sql).all(), rows = new Map(all("SELECT name, body FROM memories").map((row) => [row.name, row.body])), ids = [...this.entries.list().map((e) => e.sourceTradeId), ...all("SELECT id FROM unbooked").map((row) => row.id), ...this.repo.listActive().map((e) => e.executionId)];
    this.booked = new Set(this.entries.list().map((e) => e.sourceTradeId)); this.known = [...new Set(ids)].sort((a, b) => (this.repo.get(a).createdAt < this.repo.get(b).createdAt ? -1 : 1)); this.lost = [];
    // SUBMITTING is saved before an order is sent, so these never were. PR 3787 gives the service closeNeverSent. Without it there is a way out only for the first of the three states; the other two go along its own table of allowed changes.
    if (this.options.leave !== true) for (const id of x.readSpotExecutions(this.books(), this.executions(), this.venue.now).neverSent) { if (this.service.closeNeverSent) { await this.service.closeNeverSent(id); continue; } if (this.repo.get(id).state === "INTENT_CREATED") { await this.service.rejectRisk(id, "synthetic", "NEVER_SENT"); continue; } if (this.repo.get(id).state === "RISK_APPROVED") await this.service.queue(id); this.close(id, "CANCELED", "NEVER_SENT"); }
    await this.service.replayRecovery(); this.neverArrived = 0;
    // Sent, as far as this process knows, and the venue has no such order. Nothing closes it, and how long to wait before is a decision of CORE. Here it is certain that nothing is still on its way.
    if (this.options.closeUnknown === true) for (const { executionId, clientOrderId, state } of this.repo.listActive()) if (state === "SUBMISSION_UNKNOWN") { const error = await new Client(this.venue).getOrderByIdentifier(clientOrderId).then(() => null, (e) => e); if (error?.code === "order_not_found") { this.close(executionId, "REJECTED", "NEVER_ARRIVED"); this.neverArrived += 1; } }
    for (const id of this.ids) for (const m of this.markets) { const key = `${id} ${m}`, got = x.recoverSpotMemory({ strategyId: id, market: m, stored: x.readSpotMemoryText(id, m, rows.get(key) ?? null), booked: this.books(), executions: this.executions(), decided: null, nowMs: this.venue.now }); if (rows.size > 0) this.lost.push(...got.lost); this.memory.set(key, rows.size > 0 ? got.memory : x.EMPTY_SPOT_STRATEGY_MEMORY); }
    return this;
  }
}

/** Twenty-six rounds of two strategies: they buy, reach their stops, share sales in pieces, and buy again. What the market does before a round, and what they answer. */
function turn(venue, round) { venue.now += MIN; venue.price.set(A, round < 7 ? 1_000 : round < 16 ? 900 : 1_000); if (round % 3 !== 1) venue.fill(A, round % 3 === 0 ? 40n : round < 14 ? 70n : 100n, round % 3 === 2); }
const answersAt = (round, nowMs) => (id, _market, heldRaw) => { const at = NOW + (round < 7 ? 1 : 17) * MIN; return (round < 7 || (round > 16 && round < 21)) && heldRaw === 0n && nowMs >= at ? buy(at, round >= 7 ? 940 : id === "S" ? 950 : 930) : say(round >= 22 ? "SELL" : "HOLD", nowMs); };
const LATE = { limits: { maxEntryDelayMs: 10 * MIN } };
/** What is wrong at the end, by name. A fee that the service did not save leaves the cash open, and the account says so. */
function result(account, start, lost, left) {
  const bought = new Map(); for (const { record, fills } of account.executions()) if (record.side === "BUY" && fills.length > 0) bought.set(record.signalId, (bought.get(record.signalId) ?? 0) + 1);
  const { inFlight, feeUnknown } = account.seen(), balances = account.compare(start), waits = (asset, status) => feeUnknown.length > 0 && asset === "KRW" && ["AMOUNT_MISSING", "NOT_BOOKED"].includes(status);
  return { shared: account.executions().filter((e) => e.record.strategyId.startsWith("[") && e.fills.length > 0).length, bought: bought.size, feeUnknown: feeUnknown.length,
    bad: [...lost, ...inFlight, ...(left > 0n ? ["COINS LEFT"] : []), ...Object.entries(balances).filter(([asset, status]) => status !== "MATCHED" && !waits(asset, status)).map(([asset, status]) => `${asset} ${status}`), ...([...bought.values()].some((n) => n > 1) ? ["BOUGHT TWICE"] : [])] };
}

module.exports = { test, assert, x, exec, upbit, rest, UpbitAccountReconciliationProvider, oft, contracts, storage, durable, spec, mulberry32, S, krw, raw, MIN, HOUR, NOW, A, B, total, text, Venue, Client, BANDS, facts, Account, big, buy, say, Kept, turn, answersAt, LATE, result };
