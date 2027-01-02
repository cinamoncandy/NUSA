"use strict";
// What a new process finds after the old one died: the stored memories, the executions, the venue. The venue and all prices are invented.
const { test, assert, mulberry32, x, exec, rest, storage, durable, S, krw, MIN, NOW, A, B, text, Venue, Account, buy, say, Kept, turn, answersAt, LATE, result } = require("./helpers/spot-invented-account.js");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { fork } = require("node:child_process");

// ---- A new process that has only the database and the venue.
const rowsOf = (account) => new Map([...account.memory].map(([key, m]) => [key, x.spotMemoryText(...key.split(" "), m)]));

test("a cold start with the stored memory goes on as if nothing had happened, at every point of a trade", async () => {
  const venue = new Venue(krw(1_000_000)); let account = new Account(venue, ["S"], { sqlite: true }); venue.price.set(A, 1_000); const same = async (what) => { const before = account; account = await account.cold(); await account.settle(); await before.outlived(); assert.deepEqual([...account.memory], [...before.memory], what); assert.equal(account.recovered.get(`S ${A}`).from, "STORED"); assert.deepEqual(account.seen().holdings[0].heldRaw, before.seen().holdings[0].heldRaw); };
  await account.settle(); await same("nothing yet"); await account.round(() => buy(NOW, 950)); await same("a buy is open"); venue.now += 1_000; venue.fill(A, 40n, false); await same("partly bought, not seen yet"); venue.fill(A, 100n, true); await same("bought, not seen yet"); await same("held");
  venue.now += MIN; venue.price.set(A, 940); const stop = await account.round(() => say("HOLD", venue.now)); assert.equal(stop.r.parts[0].exit.reason, "STOP_REACHED"); await same("a sale is open"); venue.fill(A, 50n, true); venue.price.set(A, 1_000); await same("half sold, and the price came back"); venue.now += MIN; const rest = await account.round(() => say("HOLD", venue.now)); assert.equal(rest.planned[0].intent.side, "SELL", "the sale goes on"); venue.fill(A, 100n, true); await same("sold"); assert.equal(venue.coins.get(A), 0n);
  venue.now += 1_000; assert.equal((await account.round(() => buy(NOW, 950, { entryFromMs: venue.now }))).planned.length, 0, "the same signal does not buy twice");
});

test("a cold start without the memory: what is lost is named, no stop is made up, and no signal from before buys", async () => {
  const venue = new Venue(krw(1_000_000)), first = new Account(venue, ["S"], { sqlite: true }), key = `S ${A}`, lose = { rows: new Map() }; venue.price.set(A, 1_000); const signal = buy(NOW, 950), got = (a) => a.recovered.get(key), decided = { signalAtMs: NOW, stop: signal.stop, holdUntilMs: null };
  const empty = await first.cold(lose); assert.deepEqual(got(empty), { memory: { opened: null, lastEntrySignalAtMs: NOW, buying: null }, from: "EXECUTIONS", because: "MISSING", lost: [] }); venue.now += 1; assert.equal((await empty.round(() => signal)).planned.length, 0); venue.now -= 1;
  await first.round(() => signal); const open = await first.cold(lose); assert.deepEqual([got(open).lost, got(open).memory.buying], [["STOP"], null]); assert.deepEqual(got(await first.cold({ ...lose, decided: () => decided })), { memory: { opened: null, lastEntrySignalAtMs: NOW, buying: decided }, from: "EXECUTIONS", because: "MISSING", lost: [] }); assert.deepEqual(got(await first.cold({ ...lose, decided: () => ({ ...decided, signalAtMs: NOW + 1 }) })).lost, ["STOP"], "what was decided for another signal is not taken");
  venue.now += 1_000; venue.fill(A, 100n, true); await first.settle(); const held = await first.cold(lose); assert.deepEqual([got(held).lost, got(held).memory.opened], [["STOP"], null]); venue.now += MIN; venue.price.set(A, 900); const quiet = await held.round(() => say("HOLD", venue.now)); assert.equal(quiet.r.parts[0].exit.action, "UNKNOWN", "far below the stop, and it says that it does not know"); assert.equal(quiet.planned.length, 0);
  const again = await first.cold({ ...lose, decided: () => decided }); assert.deepEqual(got(again).memory.opened, { openedAtMs: NOW + 1_000, stop: signal.stop, holdUntilMs: null, exiting: null }); const sale = await again.round(() => say("HOLD", venue.now)); assert.equal(sale.r.parts[0].exit.reason, "STOP_REACHED"); venue.fill(A, 50n, true); await again.settle();
  assert.deepEqual(got(await again.cold(lose)).lost, ["STOP", "EXITING"]); assert.deepEqual(got(await again.cold({ ...lose, decided: () => decided })).lost, ["EXITING"]); const sold = await (await again.cold(lose)).round(() => say("SELL", venue.now)); assert.equal(sold.planned[0].intent.side, "SELL", "the strategy itself can always end it");
});

test("a memory from before the last buy is not used, and a broken or strange row is not read as an empty one", async () => {
  const venue = new Venue(krw(1_000_000)), account = new Account(venue, ["S"], { sqlite: true }), key = `S ${A}`; venue.price.set(A, 1_000); const trade = async (at, stop) => { await account.round(() => buy(at, stop)); venue.now += 1_000; venue.fill(A, 100n, true); await account.settle(); }, out = async () => { venue.now += MIN; await account.round(() => say("SELL", venue.now)); venue.fill(A, 100n, true); await account.settle(); venue.now += MIN; };
  const blank = rowsOf(account); await account.round(() => buy(venue.now, 950)); venue.now += 1_000; await account.service.requestCancel(account.known[0]); const unfilled = (await account.cold({ rows: new Map([[key, x.spotMemoryText("S", A, x.EMPTY_SPOT_STRATEGY_MEMORY)]]) })).recovered.get(key); assert.deepEqual([unfilled.from, unfilled.because, unfilled.lost], ["STORED", null, []], "a buy that got nothing makes no memory old"); await account.settle(); assert.equal(account.repo.get(account.known[0]).state, "CANCELED"); venue.now += MIN; await trade(venue.now, 950); const old = rowsOf(account); await out(); const flat = rowsOf(account); assert.deepEqual((await account.cold({ rows: new Map() })).recovered.get(key).lost, [], "all sold: nothing is lost that matters"); await trade(venue.now, 970); for (const rows of [blank, old, flat]) { const r = (await account.cold({ rows })).recovered.get(key); assert.deepEqual([r.because, r.lost, r.memory.opened], [rows === blank ? "MISSING" : "STALE", ["STOP"], null], "the stop of an older buy is not put on this one"); }
  const text = rowsOf(account).get(key), change = (f) => { const row = JSON.parse(text); f(row); return JSON.stringify(row); }, read = (t) => x.readSpotMemoryText("S", A, t); assert.deepEqual(read(text), { status: "STORED", memory: account.kept("S", A) }); assert.deepEqual(read(null), { status: "MISSING" }); assert.deepEqual(read(x.spotMemoryText("S", A, x.EMPTY_SPOT_STRATEGY_MEMORY)), { status: "STORED", memory: x.EMPTY_SPOT_STRATEGY_MEMORY });
  const buying = { signalAtMs: 1, stop: { priceRaw: "5", watch: "STRATEGY" }, holdUntilMs: 9 }; assert.deepEqual(read(change((r) => { r.buying = buying; })).memory.buying, { signalAtMs: 1, stop: { priceRaw: 5n, watch: "STRATEGY" }, holdUntilMs: 9 });
  for (const bad of ["", "{", "null", "5", "[]", text.slice(0, -1), ...[(r) => { r.version = 2; }, (r) => { r.strategyId = "T"; }, (r) => { r.market = B; }, (r) => { delete r.opened; }, (r) => { delete r.buying; }, (r) => { r.opened = 5; }, (r) => { r.lastEntrySignalAtMs = null; }, (r) => { r.lastEntrySignalAtMs = "1"; }, (r) => { delete r.lastEntrySignalAtMs; }, (r) => { r.opened.openedAtMs = -1; }, (r) => { delete r.opened.stop; }, (r) => { r.opened.stop.priceRaw = 5; }, (r) => { r.opened.stop.priceRaw = "0"; }, (r) => { r.opened.stop.priceRaw = "-5"; }, (r) => { r.opened.stop.watch = "x"; }, (r) => { delete r.opened.holdUntilMs; }, (r) => { r.opened.exiting = "toString"; }, (r) => { delete r.opened.exiting; }, (r) => { r.buying = { ...buying, stop: null }; }, (r) => { r.buying = { ...buying, signalAtMs: null }; }, (r) => { r.buying = { ...buying, holdUntilMs: "9" }; }].map(change)]) assert.deepEqual(read(bad), { status: "UNREADABLE" }, bad);
  assert.equal((await account.cold({ rows: new Map([[key, "{"]]) })).recovered.get(key).because, "UNREADABLE");
  const bare = { opened: { openedAtMs: 1, stop: null, holdUntilMs: 5, exiting: "MAX_HOLD_REACHED" }, lastEntrySignalAtMs: 1, buying: null }; assert.deepEqual(read(x.spotMemoryText("S", A, bare)), { status: "STORED", memory: bare }, "a holding known to have no stop is not a lost one");
  // Only the executions of this strategy in this market count, and their signals have to be its own.
  const ask = (o) => x.recoverSpotMemory({ strategyId: "S", market: A, stored: { status: "MISSING" }, booked: account.books(), executions: account.executions(), decided: null, nowMs: venue.now, ...o }); for (const o of [{ market: B }, { strategyId: "T" }]) assert.deepEqual(ask(o).lost, [], "another one holds nothing"); assert.deepEqual(ask({}).lost, ["STOP"]);
  for (const signalId of [x.spotSignalId("T", A, venue.now), x.spotSignalId("S", B, venue.now), "x", null]) assert.throws(() => ask({ executions: account.executions().map((e) => ({ ...e, record: { ...e.record, signalId } })) }), signalId === null ? /SPOT_EXECUTION_RECORD_INVALID/ : /SPOT_RECOVERY_SIGNAL_INVALID/);
});

test("an execution that ended and was not booked before the process died again cannot be found, and the account shows it", async () => {
  const start = krw(1_000_000), venue = new Venue(start), account = new Account(venue, ["S"], { sqlite: true }); venue.price.set(A, 1_000); await account.round(() => buy(NOW, 950)); venue.now += 1_000; venue.fill(A, 100n, true); await account.service.replayRecovery(); assert.equal(account.repo.get(account.known[0]).state, "CANCELED"); venue.now += 1_000;
  const next = await account.cold(); assert.deepEqual(next.known, []); assert.equal(next.seen().holdings[0].heldRaw, 0n); assert.deepEqual(next.compare(start), { AAA: "MISMATCH", KRW: "MISMATCH" });
  next.known = account.known; await next.settle(); assert.deepEqual(next.compare(start), { AAA: "MATCHED", KRW: "MATCHED" }, "with its id everything is found again");
});

// On main there is no way from ACCEPTED to CANCELED, and replayRecovery says nothing about it. PR 3787 of CORE adds it (note 36); then the order ends by itself.
for (const refuses of [false, true]) test(`an order that ended at the venue without a fill keeps its market in flight, until a cancel is asked for, which the venue ${refuses ? "refuses" : "answers"}`, { skip: exec.allowedExecutionTransitions().ACCEPTED.includes("CANCELED") && "PR 3787 is in" }, async () => {
  const venue = new Venue(krw(1_000_000)), plain = venue.request, refused = []; if (refuses) venue.request = async (...call) => { if (call[3] === "DELETE") { refused.push(call); throw rest.mapUpbitError(400, { error: { name: "order_not_found", message: "synthetic" } }, "Bad Request"); } return plain(...call); };
  const account = new Account(venue, ["S"]), hold = () => account.round(() => say("HOLD", venue.now)); venue.price.set(A, 1_000); await account.round(() => buy(NOW, 950)); venue.now += 1_000; venue.fill(A, 100n, true); await account.settle(); venue.now += MIN; venue.price.set(A, 900); assert.equal((await hold()).planned[0].intent.side, "SELL");
  const id = account.known.at(-1); venue.fill(A, 0n, true); for (let i = 0; i < 3; i += 1) { venue.now += MIN; const stuck = await hold(); assert.deepEqual([account.repo.get(id).state, stuck.r.parts[0].exit.action, stuck.planned.length], ["ACCEPTED", "EXIT", 0], "the stop is reached and nothing can be sent"); } await assert.rejects(account.service.reconcile(id), /INVALID_EXECUTION_TRANSITION:ACCEPTED->CANCELED/);
  await account.service.requestCancel(id); await account.service.cancel(id); await account.settle(); assert.deepEqual([account.repo.get(id).state, refused.length], ["CANCELED", refuses ? 1 : 0]); venue.now += MIN; assert.equal((await hold()).planned[0].intent.side, "SELL", "the stop goes again");
});

test("the states of an order and what the venue has: after a restart it ends as the venue says, except where the venue knows no such order", async () => {
  const fill = (id, n, quantity) => ({ fillId: `${id}:t${n}`, executionId: id, exchangeTradeId: `t${n}`, quantity, price: "100", fee: null, feeCurrency: null, executedAt: "2027-01-02T00:00:00.000Z" }), fixed = exec.allowedExecutionTransitions().ACCEPTED.includes("CANCELED");
  const truths = { none: null, open: ["ACCEPTED", [], "ACCEPTED"], part: ["PARTIALLY_FILLED", ["1"], "PARTIALLY_FILLED"], done: ["FILLED", ["1", "9"], "FILLED"], ended: ["CANCELED", [], "CANCELED"], endedPart: ["CANCELED", ["1"], "CANCELED"], endedFull: ["CANCELED", ["1", "9"], "FILLED"] }, unknown = async () => ({ status: "UNKNOWN", reasonCode: "X" }), died = () => new Promise(() => {}), turn = () => new Promise((done) => setImmediate(done));
  const reach = { SUBMITTING: async (s, p, id) => { p.submitOrder = died; s.submit(id); await turn(); }, SUBMISSION_UNKNOWN: async (s, p, id) => { p.submitOrder = unknown; await s.submit(id); }, ACCEPTED: async (s, p, id) => { await s.submit(id); }, CANCEL_REQUESTED: async (s, p, id) => { await s.submit(id); await s.requestCancel(id); },
    CANCELING: async (s, p, id) => { await s.submit(id); await s.requestCancel(id); p.cancelOrder = died; s.cancel(id); await turn(); }, RECONCILIATION_REQUIRED: async (s, p, id) => { await s.submit(id); await s.requestCancel(id); p.cancelOrder = unknown; await s.cancel(id); } };
  for (const sqlite of [false, true]) for (const [name, go] of Object.entries(reach)) for (const [what, truth] of Object.entries(truths)) {
    const now = { truth: null }, port = () => { const p = { getOrder: async (q) => { if (now.truth === null) throw new Error("order_not_found"); return { executionId: q.executionId, clientOrderId: q.clientOrderId, exchangeOrderId: "o", state: now.truth[0], fills: now.truth[1].map((quantity, n) => fill(q.executionId, n, quantity)), totalFee: "1", feeCurrency: "KRW" }; }, submitOrder: async () => ({ status: "ACCEPTED", exchangeOrderId: "o" }) };
      p.cancelOrder = async (q) => { if (now.truth === null) return unknown(); if (["ACCEPTED", "PARTIALLY_FILLED"].includes(now.truth[0])) now.truth = ["CANCELED", now.truth[1]]; const { state, ...more } = await p.getOrder(q); return { status: state, ...more }; }; return p; };
    const repo = sqlite ? new durable.SqliteDurableExecutionRepository(new storage.SqliteDatabase()) : new exec.InMemoryExecutionRepository(), first = port(), service = new exec.ExecutionService(repo, first, true), { executionId: id } = await service.createIntent({ strategyId: "S", signalId: "x", market: A, side: "SELL", orderType: "MARKET", requestedQuantity: "10" }); await service.approveRisk(id, "d"); await service.queue(id); await go(service, first, id); assert.equal(repo.get(id).state, name);
    now.truth = truth; for (let i = 0; i < 3; i += 1) await new exec.ExecutionService(repo, port(), true).replayRecovery(); const { state } = repo.get(id), active = repo.listActive().length, wanted = name.startsWith("CANCEL") || name === "RECONCILIATION_REQUIRED" ? "CANCELED" : truth?.[2];
    if (what === "none") assert.equal(active, 1, "never closed on its own: the order could still arrive"); else if (name === "ACCEPTED" && what === "ended" && !fixed) assert.equal(state, "ACCEPTED"); else assert.equal(state, truth[2] === "FILLED" ? "FILLED" : wanted, `${name}, ${what}`); assert.equal(repo.fills(id).length, truth?.[1].length ?? 0);
  }
});

/** Two strategies buy, reach their stops, share sales in pieces, and buy again. The process dies at the write `at`, and a second time `again` writes later. */
// The service saves the end of a sale twice (told to CORE). Between the two the fee is not known: the cash then waits, and says so, and the coins are right.
async function powerCut(at, again, options = {}) {
  const start = krw(1_000_000), venue = new Venue(start), db = new storage.SqliteDatabase(), { connection } = db, prepare = connection.prepare.bind(connection), exec_ = connection.exec.bind(connection), request = venue.request; let writes = 0, dead = false, deaths = 0, next = at;
  const log = [], step = (sql) => { log.push(/position_ledger/.test(sql) && /^\s*INSERT/i.test(sql) ? "book" : "other"); if (dead) throw new Error("POWER"); if (++writes === next) { dead = true; deaths += 1; next = again === null || deaths > 1 ? null : writes + again; throw new Error("POWER"); } };
  connection.prepare = (sql) => { const statement = prepare(sql); if (/^\s*(SELECT|PRAGMA)/i.test(sql)) return statement; const run = statement.run.bind(statement); statement.run = (...values) => { step(sql); return run(...values); }; return statement; }; connection.exec = (sql) => { if (/^COMMIT/.test(sql)) step(sql); return exec_(sql); };
  venue.request = async (...call) => { if (dead) throw new Error("POWER"); return request(...call); }; const begin = async () => { for (;;) { dead = false; try { const account = await new Kept(venue, ["S", "T"], { ...options, db }).start(); if (!dead) { lost.push(...account.lost); return account; } } catch (error) { if (!dead) throw error; } } };
  const lost = []; let account = await begin();
  for (let round = 0; round < 26; round += 1) {
    turn(venue, round);
    try { await account.round(answersAt(round, venue.now), LATE); } catch (error) { if (!dead) throw error; }
    if (dead) account = await begin();
  }
  venue.now += MIN; venue.fill(A, 100n, true); next = null; for (let i = 0; i < 4; i += 1) { await account.settle(); venue.now += MIN; await account.round(() => say("SELL", venue.now)); venue.now += MIN; venue.fill(A, 100n, true); } await account.settle();
  return { log, deaths, ...result(account, start, lost, venue.coins.get(A) ?? 0n) };
}


test("the process dies at a write, and again a few writes later: nothing is lost, bought twice, sold of another or left behind", async () => {
  const [from, by] = (process.env.SPOT_POWER ?? "1 23").split(" ").map(Number), base = await powerCut(null, null), seen = { deaths: 0, feeUnknown: 0 }; assert.deepEqual([base.bad, base.deaths, base.feeUnknown], [[], 0, 0]); assert.ok(base.shared > 1 && base.bought > 2);
  for (let at = from; at <= base.log.length; at += by) for (const again of [null, 1 + (at % 11)]) { const r = await powerCut(at, again); assert.deepEqual(r.bad, [], `write ${at}, again after ${again}`); seen.deaths += r.deaths; seen.feeUnknown += r.feeUnknown; }
  if (process.env.SPOT_POWER) console.log(JSON.stringify({ writes: base.log.length, ...seen }));
});

test("what the order of the writes is for: each rule left out shows in the account", async () => {
  const points = (log) => log.flatMap((kind, i) => (kind === "book" ? [i + 1] : [])), all = async (options) => { const found = new Set(); for (const at of points((await powerCut(null, null, options)).log)) for (const bad of (await powerCut(at, null, options)).bad) found.add(bad); return [...found].sort(); };
  assert.deepEqual(await all({}), []); assert.ok((await all({ apart: true })).includes("AAA MISMATCH"), "a shared sale booked for one strategy only"); assert.ok((await all({ noIds: true })).includes("AAA MISMATCH"), "ended, not booked, and its id not kept");
  const base = await powerCut(null, null), stuck = new Set(); for (let at = 1; at < 80; at += 3) for (const bad of (await powerCut(at, null, { leave: true })).bad) stuck.add(bad); assert.ok(stuck.has(A) && base.bad.length === 0, "an order made and never sent blocks its market until it is closed");
});

test("the process is killed by the system at any moment, with its database on the disk: the next one goes on with the same account", async () => {
  const runs = Number(process.env.SPOT_KILL_RUNS ?? 2), random = mulberry32(Number(process.env.SPOT_KILL_SEED ?? 1)), seen = { kills: 0, unanswered: 0, neverArrived: 0, feeUnknown: 0, bought: 0, shared: 0 };
  for (let run = 0; run < runs; run += 1) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-spot-kill-")), start = krw(1_000_000), venue = new Venue(start), lost = []; let child = null, take = null;
    // The venue is not part of the process: what has reached it is done, whether anybody is left to hear the answer or not.
    const spawn = () => { const mine = child = fork(require.resolve("./helpers/spot-killed-process.js"), [path.join(directory, "account.sqlite"), start.toString()], { stdio: ["ignore", "ignore", "inherit", "ipc"] }); mine.gone = Promise.all(["exit", "disconnect"].map((name) => new Promise((done) => mine.on(name, done)))).then(() => null); // all it sent has arrived
      mine.on("message", async (message) => { if (message.ask === undefined) { take(message); return; } let answer; try { answer = { value: await venue.request(...message.ask) }; } catch (error) { answer = { error: [error.status, error.code] }; } if (mine.killed) seen.unanswered += 1; else mine.send({ ...answer, id: message.id }, () => {}); }); };
    /** One piece of work, and null when the process was killed meanwhile, or right after it. */
    const tell = async (message, kill = null) => { const mine = child, said = new Promise((done) => { take = done; }); mine.send({ ...message, now: venue.now, price: venue.price.get(A) ?? 1_000, rows: venue.accounts() }, () => {}); const timer = kill === null ? null : setTimeout(() => mine.kill("SIGKILL"), kill), answer = await Promise.race([said, mine.gone]); clearTimeout(timer);
      if (mine.killed) { await mine.gone; seen.kills += 1; return null; } assert.ok(answer !== null, "it ended by itself"); assert.equal(answer.failed, undefined, answer.failed); return answer; };
    const begin = async (again) => { for (;;) { spawn(); const said = await tell({ do: "start" }, again && random() < 0.5 ? 60 + random() * 200 : null); if (said !== null) { lost.push(...said.lost); seen.neverArrived += said.neverArrived; return; } } };
    try {
      await begin(false);
      for (let round = 0; round < 26; round += 1) { turn(venue, round); if (await tell({ do: "round", round }, random() < 0.7 ? random() * 14 : null) === null) await begin(true); }
      venue.now += MIN; venue.fill(A, 100n, true); for (let i = 0; i < 4; i += 1) { venue.now += MIN; await tell({ do: "sell" }); venue.now += MIN; venue.fill(A, 100n, true); }
      const end = await tell({ do: "end", lost, coins: (venue.coins.get(A) ?? 0n).toString() }); assert.deepEqual(end.bad, [], `run ${run}`); for (const k of ["feeUnknown", "bought", "shared"]) seen[k] += end[k];
    } finally { child?.kill("SIGKILL"); await child?.gone; fs.rmSync(directory, { recursive: true, force: true }); }
  }
  assert.ok(seen.kills > 2 * runs && seen.bought > runs && seen.shared > 0, JSON.stringify(seen)); if (process.env.SPOT_KILL_RUNS) console.log(JSON.stringify({ runs, ...seen }));
});

/** An account that holds A with its stop at 950, and a venue that answers the next orders with this error. `takes`: it has made the order all the same. */
async function answering(status, name, { takes = false, held = true } = {}) {
  const venue = new Venue(krw(1_000_000)), plain = venue.request, sent = []; let broken = false; venue.price.set(A, 1_000);
  venue.request = async (...call) => { if (call[3] !== "POST") return plain(...call); sent.push(call[4].identifier); if (!broken) return plain(...call); if (takes) await plain(...call); throw rest.mapUpbitError(status, name === null ? null : { error: { name, message: "synthetic" } }, "x"); };
  const account = new Account(venue, ["S"]), signal = buy(NOW, 950); if (held) { await account.round(() => signal); venue.fill(A, 100n, true); await account.settle(); venue.now += MIN; venue.price.set(A, 940); } sent.length = 0;
  const next = async () => { const r = await account.round(() => (held ? say("HOLD", venue.now) : signal)); venue.now += 1_000; return r; };
  return { venue, account, sent, next, breaks: (on) => { broken = on; } };
}

test("a stop that the venue refuses goes out again as a new order until it is taken, also when the price is back above it", async () => {
  for (const [status, name] of [[400, "insufficient_funds_ask"], [401, "no_authorization_ip"], [403, "market_offline"]]) {
    const { venue, account, sent, next, breaks } = await answering(status, name); breaks(true); await next(); await next(); venue.price.set(A, 1_200); await next(); breaks(false); const last = await next();
    assert.deepEqual([sent.length, new Set(sent).size, last.records[0].side, last.records[0].state], [4, 4, "SELL", "ACCEPTED"], `${status} ${name}`); venue.fill(A, 100n, false); await account.settle(); assert.equal(venue.coins.get(A), 0n); assert.equal(account.kept("S", A).opened, null); account.check(krw(1_000_000));
  }
});

test("an order of which nobody knows whether it was made is not sent a second time", async () => {
  for (const [status, name] of [[429, null], [500, null], [400, "duplicated_identifier"]]) for (const held of [true, false]) for (const takes of [true, false]) {
    const { venue, account, sent, next, breaks } = await answering(status, name, { takes, held }); breaks(true); const first = await next(); assert.equal(first.records[0].state, "SUBMISSION_UNKNOWN"); breaks(false);
    for (let i = 0; i < 3; i++) { const r = await next(); if (r.read.inFlight.includes(A)) assert.deepEqual(r.planned, [], "the venue still has to say what became of it"); } if (!takes) continue;
    assert.equal(sent.length, 1); venue.fill(A, 100n, true); await account.settle(); assert.ok(account.check(krw(1_000_000)), "found by its identifier, and booked");
  }
});

test("a buy that the venue made although it refused it is not sent a second time, neither while it is open nor after it was filled", async () => {
  const { venue, account, sent, next, breaks } = await answering(400, "validation_error", { takes: true, held: false }); breaks(true); assert.equal((await next()).records[0].state, "REJECTED"); breaks(false); assert.ok(venue.free < venue.cash);
  for (let i = 0; i < 2; i++) assert.deepEqual((await next()).planned, [], "its money is locked"); venue.fill(A, 100n, true); assert.equal(venue.free, venue.cash); for (let i = 0; i < 2; i++) assert.deepEqual((await next()).planned, [], "its coins belong to nobody"); assert.equal(sent.length, 1);
  assert.deepEqual(account.compare(krw(1_000_000)), { AAA: "MISMATCH", KRW: "MISMATCH" }, "nobody sells these coins at a stop, so somebody has to be told");
});
