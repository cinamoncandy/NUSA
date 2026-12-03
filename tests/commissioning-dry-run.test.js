"use strict";
// CP4 (WO-RISK-20261202-COMMISSIONING-CP4-DRY-RUN), D1 and D3: the whole commissioning chain against a FAKE host.
//   decision -> risk ALLOW -> grant written by the REAL CP1 controller verb -> order -> fill -> commissioning ledger -> snapshot -> P&L line.
// Fake host = real temp directories + a fake systemd, clock, boot id, health and an in-process exchange simulator (PaperTradingExecutionLoop on a
// synthetic order book). The cloud reads the REAL grant bytes the controller wrote; only the owner (root) and the read-only mount, which a temp
// directory cannot have, are asserted as the host's facts. No network, no exchange client, no secret, no real market data, no real host.
// Orders stay OFF in every shipped default; nothing here selects PAPER_ORDERS (the controller cannot). Each step was mutation-checked
// (the check removed makes a case fail); the counts are in the PR description.
const test = require("node:test");
const assert = require("node:assert/strict");
const { BASELINE_ID, BASELINE_HASH } = require("./helpers/baseline-pin.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { PaperTradingExecutionLoop, SqliteCloudPaperAccountRepository, paperAccountIdForCapital } = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");
const { CloudPaperExecutionBoundary } = require("../dist/apps/cloud/src/cloudPaperExecutionBoundary.js");
const { NO_PAPER_TRADE_PERMISSION_AUTHORITY } = require("../dist/apps/cloud/src/paperTradePermissionGuard.js");
const { CommissioningAuthority } = require("../dist/apps/cloud/src/commissioningAuthority.js");
const { createCommissioningBoundaryOptions, COMMISSIONING_PAPER_ACCOUNT_ID, COMMISSIONING_INITIAL_CAPITAL_KRW } = require("../dist/apps/cloud/src/commissioningAccount.js");
const { isPaperOrderPathEnabled } = require("../dist/apps/cloud/src/runtime.js");
const { parseOrderHistory, strategySummaryOrders } = require("../dist/apps/mobile/src/orderHistory.js");
const { buildPaperObservedExecutionQuote } = require("../dist/apps/cloud/src/paperRuntimeExecutionCostEvidence.js");

const { A, B, NOW, MARKET, STRATEGY_ID } = require("./helpers/commissioning-fake-host.js");
const posixOnly = process.platform === "win32" ? { skip: "the controller runs only on the Linux host" } : {};
const HOUR = 3_600_000;
const MIN = 60_000;

const { hostWorld, grantArgs, hostGrantFs, memoryMarks } = require("./helpers/commissioning-fake-host.js");

// ---- synthetic ticks: the tick carries the STRATEGY account's plan (sized for the strategy account, as the runtime builds it); the commissioning plan is
// ---- made by the shipped source (apps/cloud/src/commissioningPlan.ts, CP4b C1), from the commissioning account's own equity, cash and the grant cap ----
const binding = Object.freeze({
  schemaVersion: 1, status: "BOUND_UNVERIFIED", authority: "PAPER_RESEARCH_ONLY", liveAuthority: "NONE", productionMutationAllowed: false, candidateId: STRATEGY_ID,
  datasetId: "ds", datasetContentSha256: "a".repeat(64), advisoryGeneratedAt: 500, periodStartAt: 900, advisoryFingerprintSha256: "b".repeat(64), bindingFingerprintSha256: "c".repeat(64),
  candidateStrategy: Object.freeze({ candidateId: STRATEGY_ID, familyId: "sma-crossover", lineageId: "l", specificationHash: BASELINE_HASH, codeSha: "e".repeat(40), costModelVersion: "v1", parameters: Object.freeze({ shortPeriod: 5, longPeriod: 20 }) }),
});
const PRICE = 50_000_000;
const quote = (market, observedAt, askSize) => buildPaperObservedExecutionQuote({ market, observedAt, totalAskSize: askSize, totalBidSize: askSize, units: [Object.freeze({ askPrice: PRICE, bidPrice: PRICE - 1_000_000, askSize, bidSize: askSize })] });
/** One tick at time t (every tick has its own decision time, so no tick repeats a signal id). `equity`/`cash` are the STRATEGY account's; `notional` is the size the strategy wants (the commissioning order is sized by the grant, never above it). */
function tick({ t, action, notional = 0, allocation, equity, cash, market = MARKET, askSize = 0.5, extra = {}, bind }) {
  const buy = action === "BUY";
  const decision = Object.freeze({
    symbol: market, action, confidence: 1, risk: "LOW", allocation: buy ? (allocation ?? Math.min(1, notional / equity)) : 0, leverage: 1, score: 1, reasons: Object.freeze(["fixture"]), decidedAt: t,
    paperCandidateBinding: bind ?? binding, paperCandidateStrategyDecision: Object.freeze({ action, score: 1, confidence: 1, reason: `SMA_CROSSOVER:5/20:fixture`, observedAt: t - 50 }),
  });
  const deployed = buy ? notional : Number((equity - cash).toFixed(8));
  const plan = Object.freeze({
    allocations: Object.freeze(buy ? [Object.freeze({ symbol: market, instrument: "SPOT", action: "BUY", capital: notional, share: notional / equity, leverage: 1, confidence: 1, risk: "LOW" })] : []),
    deployedCapital: deployed, cashCapital: buy ? Number((equity - notional).toFixed(8)) : cash, reservedCapital: 0, grossShare: deployed / equity, futuresShare: 0, decidedAt: t,
  });
  return Object.freeze({ now: t + 1_000, market, price: PRICE, observedAt: t + 500, mode: "PAPER", killSwitchActive: false, tradingAllowed: true, overallHealth: "HEALTHY", portfolio: plan, decisions: Object.freeze(action === "HOLD" ? [] : [decision]), observedQuote: quote(market, t + 900, askSize), ...extra });
}

/**
 * The whole commissioning cloud over one real database file: the production factory and the production boundary. CP4b: the commissioning order is
 * sized by the shipped plan source from the commissioning account's own numbers, so the strategy account (an in-memory loop here) can have any equity.
 */
function cloud(w, o = {}) {
  const dir = o.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "nusa-cp4-db-"));
  const databasePath = path.join(dir, "state.sqlite");
  const db = new SqliteDatabase(databasePath);
  const marks = o.marks ?? memoryMarks();
  const options = createCommissioningBoundaryOptions({
    database: db, sourceCommitSha: o.build ?? A, readP0State: () => ({ openP0: false }), clockMarkPath: path.join(dir, "mark.json"), now: () => w.now,
    fs: hostGrantFs(), grantDir: w.grantDir, readBootId: () => w.boot, marks,
  });
  const outerGate = { calls: 0, evaluate() { this.calls += 1; throw new Error("the strategy account's risk gate must never be asked for a commissioning order"); } };
  const strategyBoundary = (capital) => new CloudPaperExecutionBoundary({
    loop: new PaperTradingExecutionLoop({ initialCapital: capital, feeRate: 0, readP0State: () => ({ openP0: false }) }), riskGate: outerGate,
    readP0State: () => ({ openP0: false }), tradePermissionAuthority: o.authority ?? NO_PAPER_TRADE_PERMISSION_AUTHORITY, commissioning: options,
  });
  const risk = []; // every answer of the commissioning account's own risk gate, in order
  let wrapped = null;
  const account = () => {
    const a = options.openAccount();
    if (a && wrapped !== a) { wrapped = a; const real = a.riskGate.evaluate.bind(a.riskGate); a.riskGate.evaluate = (r) => { const v = o.risk ? o.risk(r) : real(r); risk.push(v.status); return v; }; }
    return a;
  };
  const book = () => { const a = options.openAccount(); if (!a) return { equity: COMMISSIONING_INITIAL_CAPITAL_KRW, cash: COMMISSIONING_INITIAL_CAPITAL_KRW }; const s = a.loop.snapshot(); return { equity: s.equity, cash: s.cash }; };
  const c = {
    dir, databasePath, db, options, marks, risk, outerGate, account, book,
    /** `strategyEquity`: the strategy account's equity for this tick (default 100 000 KRW). It never has to match the commissioning account's. */
    run: (spec) => { account(); const e = spec.strategyEquity ?? 100_000; return strategyBoundary(e).processTick(tick({ ...spec, equity: e, cash: e })); },
    /** What the commissioning authority says about the grant directory right now, asked independently of any order (same files, clock and boot id). */
    authority: (build = A) => new CommissioningAuthority({ fs: hostGrantFs(), now: () => w.now, runningBuildSha: build, readBootId: () => w.boot, marks, grantDir: w.grantDir }).current(),
    fills: () => db.connection.prepare("SELECT fill_id, fill_json FROM cloud_paper_fill_ledger WHERE account_id = ? ORDER BY sequence").all(COMMISSIONING_PAPER_ACCOUNT_ID),
    slots: () => { try { return db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_commissioning_reservations").get().n; } catch { return 0; } },
    close: () => { try { options.openAccount()?.close(); } catch {} try { db.close(); } catch {} },
    cleanup: () => { if (!o.dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); },
  };
  return c;
}
async function withHost(fn, o = {}) {
  const w = hostWorld(); const c = cloud(w, o);
  try { return await fn(w, c); } finally { c.close(); c.cleanup(); w.cleanup(); }
}
const modeEnv = (w) => Object.fromEntries(fs.readFileSync(w.modeFile, "utf8").split("\n").filter(Boolean).map((l) => l.split("=")));
const issue = async (w, o) => {
  const r = await w.ctl["grant-orders"](...grantArgs(o)); assert.equal(r.ok, true, JSON.stringify(r));
  // CP4b D5: the verb wrote the order mode in the same step, and the runtime (the fake host restarts it from the mode file) reports it
  assert.equal(r.ordersEnabledByController, true); assert.equal(w.runMode, "PAPER_ORDERS");
  assert.equal(isPaperOrderPathEnabled({ NUSA_REQUIRE_RUN_MODE: "1", ...modeEnv(w) }), true);
  return r;
};
const T = (k) => 1_000 + 10_000 * k;

// =====================================================================================================================================================
// D1 / T1: the chain end to end, and every step fails when its precondition is removed
// =====================================================================================================================================================
test("T1 the chain: decision, risk ALLOW, grant (real CP1 verb), order, fill, commissioning ledger, snapshot, P&L line, and the closing SELL", posixOnly, async () => {
  await withHost(async (w, c) => {
    const granted = await issue(w);
    assert.deepEqual(w.grantFiles(), [`grant-${granted.grantId}.json`]);
    assert.equal(granted.caps.maxOrderNotionalKrw, 10_000);
    assert.equal(fs.readFileSync(w.modeFile, "utf8"), `NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${granted.grantId}\n`, "the verb wrote the commissioning order mode with the grant");
    assert.equal(w.store.read().state.desired, "COLLECT_ONLY", "PAPER_ORDERS is still unrepresentable in the state record");
    assert.equal(c.authority().ok, true, "the cloud accepts the bytes the controller wrote");
    // decision -> risk ALLOW -> order -> fill
    const buy = c.run({ t: T(1), action: "BUY", notional: 9_000 });
    assert.equal(buy.status, "FILLED", buy.reason);
    assert.equal(buy.commissioning.permitClass, "COMMISSIONING");
    assert.equal(buy.commissioning.grantId, granted.grantId);
    assert.deepEqual(c.risk, ["ALLOW"], "the commissioning account's own risk gate answered ALLOW once, before the simulator");
    assert.equal(c.outerGate.calls, 0, "the strategy account's risk gate was never involved");
    // ledger of the commissioning account only
    assert.equal(c.fills().length, 1);
    assert.equal(c.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_paper_accounts WHERE account_id = ?").get(paperAccountIdForCapital(100_000)).n, 0, "no strategy account row");
    assert.equal(c.slots(), 1);
    // snapshot
    const mid = c.account().loop.snapshot();
    assert.equal(mid.orders.length, 1);
    assert.ok(mid.positions.length === 1 && mid.positions[0].quantity > 0 && mid.positions[0].market === MARKET);
    assert.ok(mid.cash < COMMISSIONING_INITIAL_CAPITAL_KRW);
    // close: a SELL of that position under the same grant
    const sell = c.run({ t: T(2), action: "SELL" });
    assert.equal(sell.status, "FILLED", sell.reason);
    assert.equal(sell.commissioning.permitClass, "COMMISSIONING");
    assert.deepEqual(c.risk, ["ALLOW", "ALLOW"]);
    assert.equal(c.fills().length, 2);
    assert.equal(c.slots(), 2, "BUY and SELL took one slot each");
    const end = c.account().loop.snapshot();
    assert.equal(end.positions.filter((p) => p.quantity > 0).length, 0, "flat again");
    // P&L line, recomputed independently from the ledger rows
    const [f1, f2] = c.fills().map((r) => JSON.parse(r.fill_json));
    const price = (f) => f.price ?? f.fillPrice;
    const qty = (f) => f.quantity ?? f.filledQuantity;
    assert.ok(Number.isFinite(price(f1)) && Number.isFinite(qty(f1)), JSON.stringify(f1));
    const fees = end.orders.reduce((sum, o) => sum + o.fee, 0);
    assert.ok(Number.isFinite(end.realizedPnL) && fees > 0);
    assert.ok(Math.abs(end.equity - (COMMISSIONING_INITIAL_CAPITAL_KRW + end.realizedPnL)) < 1e-6, "flat: equity = initial cash + realized P&L");
    assert.ok(Math.abs(end.realizedPnL - (qty(f2) * price(f2) - qty(f1) * price(f1) - fees)) < 1e-3, "the P&L line equals sell proceeds minus buy cost minus fees from the ledger fills");
  });
});

test("T1: each step fails when its precondition is removed, and nothing after it appears", posixOnly, async () => {
  const none = (c) => { assert.equal(c.fills().length, 0, "no ledger row"); assert.equal(c.slots(), 0, "no slot"); assert.equal(c.account()?.loop.snapshot().orders.length ?? 0, 0, "no order"); assert.equal(c.account()?.loop.snapshot().positions.length ?? 0, 0, "no position"); };
  // grant removed (the verb is never run): refused, no account, no risk call.
  await withHost(async (w, c) => {
    const r = c.run({ t: T(1), action: "BUY", notional: 9_000 });
    assert.equal(r.status, "BLOCKED"); assert.equal(r.reason, "PAPER_TRADE_PERMISSION_ABSENT");
    assert.equal(r.commissioning, undefined);
    assert.equal(c.account(), undefined, "no commissioning account is opened without a grant");
    assert.equal(c.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_paper_accounts").get().n, 0);
    assert.equal(c.fills().length, 0); assert.equal(c.slots(), 0); assert.equal(c.risk.length, 0);
  });
  // decision removed (the strategy says HOLD): nothing is ordered although the grant is valid.
  await withHost(async (w, c) => {
    await issue(w);
    const r = c.run({ t: T(1), action: "HOLD" });
    assert.notEqual(r.status, "FILLED"); assert.equal(r.commissioning, undefined);
    none(c); assert.equal(c.risk.length, 0);
  });
  // risk ALLOW removed: the account's risk gate answers REJECT, then REQUIRE_HUMAN: no slot, no order, no fill.
  for (const status of ["REJECT", "REQUIRE_HUMAN"]) {
    await withHost(async (w, c) => {
      await issue(w);
      const r = c.run({ t: T(1), action: "BUY", notional: 9_000 });
      assert.notEqual(r.status, "FILLED", status);
      assert.deepEqual(c.risk, [status]);
      none(c);
    }, { risk: () => Object.freeze({ status, reasonCodes: Object.freeze(["TEST_NOT_ALLOW"]) }) });
  }
  // order removed (no allocation for the market in the plan): no intent can be built, nothing is ordered.
  await withHost(async (w, c) => {
    await issue(w);
    c.account();
    const noPlanSource = { ...c.options, planFor: () => undefined };
    const r = new CloudPaperExecutionBoundary({ loop: new PaperTradingExecutionLoop({ initialCapital: 100_000, feeRate: 0, readP0State: () => ({ openP0: false }) }), riskGate: c.outerGate, readP0State: () => ({ openP0: false }), tradePermissionAuthority: NO_PAPER_TRADE_PERMISSION_AUTHORITY, commissioning: noPlanSource }).processTick(tick({ t: T(1), action: "BUY", notional: 9_000, equity: 100_000, cash: 100_000 }));
    assert.equal(r.reason, "COMMISSIONING_PLAN_UNAVAILABLE");
    assert.notEqual(r.status, "FILLED", r.reason);
    none(c); assert.equal(c.risk.length, 0);
  });
  // fill removed (no executable quote): the order is refused before the simulator; no ledger row, no position.
  await withHost(async (w, c) => {
    await issue(w);
    const r = c.run({ t: T(1), action: "BUY", notional: 9_000, extra: { observedQuote: undefined } });
    assert.notEqual(r.status, "FILLED", r.reason);
    none(c);
  });
  // and the baseline of all of the above, with every precondition present
  await withHost(async (w, c) => { await issue(w); assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED"); assert.equal(c.fills().length, 1); });
});

// =====================================================================================================================================================
// D1 / C2: every refusal of design section 6 fires on demand, driven by the fake host
// =====================================================================================================================================================
const refused = (c, r, reason) => { assert.equal(r.status, "BLOCKED", r.reason); assert.equal(r.reason, reason); assert.equal(r.commissioning, undefined, "no stamp"); };
test("C2 expired: after expiry no BUY, a closing SELL for 24 h, then nothing", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w, { ttl: 1 });
    w.now += MIN;
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED"); // the cloud has seen the grant
    w.now += 2 * HOUR; // past the hour
    assert.equal(c.authority().ok && c.authority().phase, "CLOSE_ONLY");
    refused(c, c.run({ t: T(2), action: "BUY", notional: 9_000 }), "COMMISSIONING_EXPIRED");
    assert.equal(c.fills().length, 1);
    const close = c.run({ t: T(3), action: "SELL" });
    assert.equal(close.status, "FILLED", close.reason);
    assert.equal(close.commissioning.phase, "CLOSE_ONLY");
    w.now += 25 * HOUR; // the 24 h closing window is over too
    assert.equal(c.authority().ok, false);
    assert.equal(c.run({ t: T(4), action: "BUY", notional: 9_000 }).reason, "PAPER_TRADE_PERMISSION_ABSENT");
    assert.equal(c.fills().length, 2);
  });
});
test("C2 wrong build: a grant written for another build gives no authority to this one", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w);
    assert.equal(c.authority(B).ok, false); assert.equal(c.authority(B).code, "BUILD_MISMATCH", "the authority names the reason");
    const r = c.run({ t: T(1), action: "BUY", notional: 9_000 });
    refused(c, r, "PAPER_TRADE_PERMISSION_ABSENT");
    assert.equal(c.fills().length, 0); assert.equal(c.slots(), 0); assert.equal(c.risk.length, 0);
  }, { build: B });
  await withHost(async (w) => { // and the controller itself refuses to write a grant for a build that is not the running one
    const r = await w.ctl["grant-orders"](...grantArgs({ sha: B }));
    assert.equal(r.code, "BUILD_MISMATCH"); assert.deepEqual(w.grantFiles(), []);
  });
});
test("C2 over notional: a strategy that wants more than the cap gets a commissioning order sized BY the cap; the cap follows the scaled limit", posixOnly, async () => {
  const cost = (c) => c.account().loop.snapshot().orders.reduce((m, o) => Math.max(m, o.quantity * o.price), 0);
  await withHost(async (w, c) => {
    await issue(w);
    const r = c.run({ t: T(1), action: "BUY", notional: 12_000 }); // the strategy wants 12 000 KRW; the grant's cap is 10 000
    assert.equal(r.status, "FILLED", r.reason);
    assert.ok(cost(c) > 5_050 && cost(c) * 1.01 <= 10_000, `the order ${cost(c)} is inside the cap with the authority's headroom`);
  });
  await withHost(async (w, c) => {
    const g = await issue(w, { scaled: 14_000 });
    assert.equal(g.caps.maxOrderNotionalKrw, 7_000);
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED");
    assert.ok(cost(c) * 1.01 <= 7_000, `the order ${cost(c)} follows the scaled cap of 7 000`);
  });
});
test("C2 second market: only KRW-BTC", posixOnly, async () => {
  await withHost(async (w, c) => { await issue(w); refused(c, c.run({ t: T(1), action: "BUY", notional: 9_000, market: "KRW-ETH" }), "COMMISSIONING_CAP_MARKET"); assert.equal(c.slots(), 0); assert.equal(c.fills().length, 0); });
});
test("C2 fifth order: two real round trips use the four slots, the fifth order is refused", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w);
    for (let k = 0; k < 2; k += 1) {
      const b = c.run({ t: T(1 + 2 * k), action: "BUY", notional: 9_000 }); assert.equal(b.status, "FILLED", `buy ${k}: ${b.reason}`);
      const s = c.run({ t: T(2 + 2 * k), action: "SELL" }); assert.equal(s.status, "FILLED", `sell ${k}: ${s.reason}`);
    }
    assert.equal(c.slots(), 4); assert.equal(c.fills().length, 4);
    refused(c, c.run({ t: T(9), action: "BUY", notional: 9_000 }), "COMMISSIONING_CAP_COUNT");
    assert.equal(c.fills().length, 4); assert.equal(c.slots(), 4);
  });
});
test("C2 second open position: a BUY while a position is open is refused", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w);
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED");
    refused(c, c.run({ t: T(2), action: "BUY", notional: 6_000 }), "COMMISSIONING_CAP_OPEN_POSITION");
    assert.equal(c.fills().length, 1);
  });
});
test("C2 kill switch: no order while it is active; the order is possible once it is off", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w);
    refused(c, c.run({ t: T(1), action: "BUY", notional: 9_000, extra: { killSwitchActive: true } }), "COMMISSIONING_KILL_SWITCH");
    assert.equal(c.fills().length, 0); assert.equal(c.slots(), 0); assert.equal(c.risk.length, 0);
    assert.equal(c.run({ t: T(2), action: "BUY", notional: 9_000 }).status, "FILLED");
  });
});
test("C2 not the baseline strategy: the controller no longer writes a grant pinned to another strategy (CP8), so no such grant exists to run", posixOnly, async () => {
  await withHost(async (w, c) => {
    const r = await w.ctl["grant-orders"](...grantArgs({ sid: "someone-else" }));
    assert.equal(r.ok, false); assert.equal(r.code, "NOT_BASELINE_STRATEGY");
    assert.equal(fs.readdirSync(w.grantDir).some((n) => /^grant-/.test(n)), false);
    refused(c, c.run({ t: T(1), action: "BUY", notional: 9_000 }), "PAPER_TRADE_PERMISSION_ABSENT"); assert.equal(c.fills().length, 0);
  });
});
// CP8 T1: a grant naming the baseline pair lets the baseline binding through; a challenger binding and a changed baseline specification are refused.
const withBinding = (over) => Object.freeze({ ...binding, ...(over.id ? { candidateId: over.id } : {}), candidateStrategy: Object.freeze({ ...binding.candidateStrategy, ...(over.id ? { candidateId: over.id } : {}), ...(over.hash ? { specificationHash: over.hash } : {}), ...(over.parameters ? { parameters: over.parameters } : {}) }) });
test("CP8 T1 baseline pair: the baseline binding passes the commissioning check and fills", posixOnly, async () => {
  await withHost(async (w, c) => { await issue(w); const r = c.run({ t: T(1), action: "BUY", notional: 9_000, bind: withBinding({}) }); assert.equal(r.status, "FILLED"); assert.equal(c.fills().length, 1); });
});
test("CP8 T1 a challenger binding (another id and specification) is refused with the id refusal and nothing is written", posixOnly, async () => {
  await withHost(async (w, c) => { await issue(w); refused(c, c.run({ t: T(1), action: "BUY", notional: 9_000, bind: withBinding({ id: "challenger-1", hash: "e".repeat(64) }) }), "COMMISSIONING_NOT_BASELINE_STRATEGY"); assert.equal(c.fills().length, 0); assert.equal(c.slots(), 0); assert.equal(c.risk.length, 0, "refused before the risk gate"); });
});
test("CP8 T1 the baseline id with changed parameters (another specification hash) is refused with NOT_BASELINE_SPECIFICATION, no slot, no fill", posixOnly, async () => {
  await withHost(async (w, c) => { await issue(w); refused(c, c.run({ t: T(1), action: "BUY", notional: 9_000, bind: withBinding({ hash: "e".repeat(64), parameters: Object.freeze({ shortPeriod: 3, longPeriod: 20 }) }) }), "COMMISSIONING_NOT_BASELINE_SPECIFICATION"); assert.equal(c.fills().length, 0); assert.equal(c.slots(), 0); assert.equal(c.risk.length, 0, "refused before the risk gate"); });
});
test("CP8 T1 a binding that carries no specification at all is refused (fail closed)", posixOnly, async () => {
  const bare = Object.freeze({ ...binding, candidateStrategy: undefined });
  await withHost(async (w, c) => { await issue(w); const r = c.run({ t: T(1), action: "BUY", notional: 9_000, bind: bare }); assert.equal(r.status === "FILLED", false); assert.equal(c.fills().length, 0); assert.equal(c.slots(), 0); });
});
test("C2 risk not ALLOW: the risk gate's refusal is final, takes no slot and writes no fill", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w);
    const r = c.run({ t: T(1), action: "BUY", notional: 9_000 });
    assert.equal(r.status, "REJECTED"); assert.match(r.reason, /^PAPER_RISK_REJECT:TEST_NOT_ALLOW/);
    assert.equal(c.fills().length, 0); assert.equal(c.slots(), 0);
  }, { risk: () => Object.freeze({ status: "REJECT", reasonCodes: Object.freeze(["TEST_NOT_ALLOW"]) }) });
});
test("C2 tampered file: a changed byte, a wrong nonce, a writable file, a symlink, a second grant or a truncated file leave no authority", posixOnly, async () => {
  const rewrite = (p, edit, mode) => { fs.chmodSync(p, 0o600); fs.writeFileSync(p, edit(fs.readFileSync(p, "utf8"))); fs.chmodSync(p, mode); };
  const grantPath = (w, g) => path.join(w.grantDir, `grant-${g.grantId}.json`);
  const mutations = {
    "one byte of the body": (w, g) => rewrite(grantPath(w, g), (t) => t.replace('"maxOrdersPerGrant":4', '"maxOrdersPerGrant":9'), 0o400),
    "the nonce record": (w) => rewrite(path.join(w.grantDir, "commissioning-nonce"), () => "not-the-nonce\n", 0o444),
    "group-writable file": (w, g) => fs.chmodSync(grantPath(w, g), 0o660),
    "file replaced by a symlink": (w, g) => { const p = grantPath(w, g); const copy = path.join(w.base, "copy.json"); fs.copyFileSync(p, copy); fs.rmSync(p); fs.symlinkSync(copy, p); },
    "a second grant file": (w, g) => fs.copyFileSync(grantPath(w, g), path.join(w.grantDir, "grant-second.json")),
    "the file truncated": (w, g) => rewrite(grantPath(w, g), (t) => t.slice(0, 100), 0o400),
  };
  for (const [label, mutate] of Object.entries(mutations)) {
    await withHost(async (w, c) => {
      const g = await issue(w);
      assert.equal(c.authority().ok, true, `${label}: valid before`);
      mutate(w, g);
      assert.equal(c.authority().ok, false, `${label}: the authority sees no valid grant`);
      const r = c.run({ t: T(1), action: "BUY", notional: 9_000 });
      refused(c, r, "PAPER_TRADE_PERMISSION_ABSENT");
      assert.equal(c.fills().length, 0, label); assert.equal(c.slots(), 0, label); assert.equal(c.risk.length, 0, label);
    });
  }
});
test("C2 clock backwards: once the cloud saw a later time an earlier clock refuses every order; a monotone clock works again", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w);
    assert.equal(c.authority().ok, true); // the cloud sees the grant when it is issued
    w.now += 30 * MIN;
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED");
    w.now -= 20 * MIN; // the host clock steps back
    assert.equal(c.authority().code, "CLOCK");
    const r = c.run({ t: T(2), action: "SELL" });
    assert.notEqual(r.status, "FILLED", r.reason); assert.equal(r.commissioning, undefined);
    assert.equal(c.fills().length, 1);
    w.now += 25 * MIN;
    assert.equal(c.run({ t: T(3), action: "SELL" }).status, "FILLED");
  });
});
test("C2 the controller refuses a bad request itself: no grant file exists afterwards", posixOnly, async () => {
  await withHost(async (w) => {
    const refusals = [
      ["BUILD_MISMATCH", () => w.ctl["grant-orders"](...grantArgs({ sha: B }))],
      ["TTL_TOO_LONG", () => w.ctl["grant-orders"](...grantArgs({ ttl: 25 }))],
      ["APPROVAL_REF_MISSING", () => w.ctl["grant-orders"](...grantArgs().slice(0, -2))],
      ["ORDERS_NOT_OFF", async () => { w.orders = false; try { return await w.ctl["grant-orders"](...grantArgs()); } finally { w.orders = true; } }],
      ["NOT_ROOT", async () => { w.uid = 1000; try { return await w.ctl["grant-orders"](...grantArgs()); } finally { w.uid = 0; } }],
    ];
    for (const [code, run] of refusals) { const r = await run(); assert.equal(r.ok, false, code); assert.equal(r.code, code); assert.deepEqual(w.grantFiles(), [], code); }
  });
});

test("C6 strategy summaries: after a commissioning order the strategy account's rows, orders and P&L are unchanged and no strategy summary counts the order", posixOnly, async () => {
  await withHost(async (w, c) => {
    const strategyId = paperAccountIdForCapital(100_000);
    const strategyRepo = new SqliteCloudPaperAccountRepository(c.db, { accountId: strategyId });
    const strategyLoop = new PaperTradingExecutionLoop({ initialCapital: 100_000, repository: strategyRepo, readP0State: () => ({ openP0: false }) });
    const rows = () => JSON.stringify(["cloud_paper_accounts", "cloud_paper_account_history", "cloud_paper_fill_ledger"].map((t) => c.db.connection.prepare(`SELECT * FROM ${t} WHERE account_id = ? ORDER BY 1, 2`).all(strategyId)));
    try {
      await issue(w);
      const before = { rows: rows(), snapshot: JSON.stringify(strategyLoop.snapshot()) };
      const buy = c.run({ t: T(1), action: "BUY", notional: 9_000 });
      const sell = c.run({ t: T(2), action: "SELL" });
      assert.equal(buy.status, "FILLED"); assert.equal(sell.status, "FILLED");
      assert.equal(rows(), before.rows, "the strategy account's rows are byte-for-byte what they were");
      assert.equal(JSON.stringify(strategyLoop.snapshot()), before.snapshot);
      assert.equal(strategyLoop.snapshot().orders.length, 0); assert.equal(strategyLoop.snapshot().realizedPnL, 0);
      // The strategy projection the phone receives is built from the strategy loop only: no commissioning order is in it.
      const project = (snapshot) => snapshot.orders.map((o) => ({ id: o.id, market: o.market, side: o.side, quantity: o.quantity, price: o.price, fee: o.fee, filledAt: new Date(o.filledAt).toISOString(), status: "FILLED" }));
      assert.deepEqual(parseOrderHistory(project(strategyLoop.snapshot())), []);
      // The REAL path: the boundary stamps every commissioning result (permitClass, grantId); a projection that copies the stamp onto the order row is
      // recognised by the phone helper, and the real stamped rows are dropped by every strategy summary. (Unstamped real orders are NOT recognised: the
      // projection must copy the stamp, and no production projection of commissioning rows exists yet.)
      const stamped = [buy, sell].map((r) => { assert.equal(r.commissioning.permitClass, "COMMISSIONING"); return r.commissioning; });
      const orders = c.account().loop.snapshot().orders;
      assert.equal(orders.length, 2);
      const realRows = project({ orders }).map((row, i) => ({ ...row, permitClass: stamped[i].permitClass, grantId: stamped[i].grantId }));
      const parsed = parseOrderHistory(realRows);
      assert.ok(parsed.every((o) => o.commissioning === true), "the marker the boundary really produces is the marker the phone checks");
      assert.deepEqual(strategySummaryOrders(parsed), []);
      assert.equal(parseOrderHistory(project({ orders })).some((o) => o.commissioning === true), false, "without the copied stamp the row looks like a strategy row: the projection is responsible");
    } finally { strategyRepo.close(); }
  });
});

// =====================================================================================================================================================
// What the dry run found about real sizes and the plan source (pinned so a change shows up)
// =====================================================================================================================================================
test("C2 (P2) strategy-account loss never blocks or resizes a commissioning order; commissioning loss never feeds a strategy decision", posixOnly, async () => {
  const sizeOf = (c, k) => { const o = c.account().loop.snapshot().orders; return o[o.length - 1 - (k ?? 0)]; };
  const sizes = [];
  for (const strategyEquity of [100_000, 61_234.5, 7_000, 1_000_000]) {
    await withHost(async (w, c) => {
      await issue(w);
      const r = c.run({ t: T(1), action: "BUY", notional: 9_000, allocation: 0.5, strategyEquity });
      assert.equal(r.status, "FILLED", `strategy equity ${strategyEquity}: ${r.reason}`);
      assert.equal(c.outerGate.calls, 0);
      sizes.push(Number((sizeOf(c).quantity * sizeOf(c).price).toFixed(2)));
      assert.equal(c.run({ t: T(2), action: "SELL", strategyEquity }).status, "FILLED");
    });
  }
  assert.ok(sizes.every((n) => Math.abs(n - sizes[0]) < 1e-6), `the strategy account's equity does not change the commissioning size: ${JSON.stringify(sizes)}`);
  // a commissioning round trip leaves a loss; the next commissioning BUY is sized from the new commissioning equity and still fills
  await withHost(async (w, c) => {
    await issue(w);
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED");
    assert.equal(c.run({ t: T(2), action: "SELL" }).status, "FILLED");
    assert.ok(c.book().equity < COMMISSIONING_INITIAL_CAPITAL_KRW, "a round trip costs fees and slippage on the synthetic book");
    const r = c.run({ t: T(3), action: "BUY", notional: 9_000 });
    assert.equal(r.status, "FILLED", r.reason);
    assert.equal(c.fills().length, 3);
  });
});
test("C2 only the \"no authority\" singleton takes the commissioning route: any other statistical authority keeps the CP2 flow (strategy-sized order, caps refuse it)", posixOnly, async () => {
  // an authority that is a different object but answers "no permit" (a real source with nothing to say): the old flow, unchanged
  const other = Object.freeze({ ...NO_PAPER_TRADE_PERMISSION_AUTHORITY });
  await withHost(async (w, c) => {
    await issue(w);
    const r = c.run({ t: T(1), action: "BUY", notional: 12_000 }); // the strategy-sized order is 12 000 KRW, above the 10 000 cap
    assert.equal(r.status, "BLOCKED"); assert.equal(r.reason, "COMMISSIONING_CAP_NOTIONAL"); assert.equal(c.fills().length, 0);
  }, { authority: other });
  await withHost(async (w, c) => {
    await issue(w);
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 12_000 }).status, "FILLED", "the singleton takes the route and sizes by the cap");
  });
});
test("C2 the owner's strategy investment percentage does not shrink the commissioning order: the commissioning account is checked against its own cash", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w);
    const r = c.run({ t: T(1), action: "BUY", notional: 9_000, extra: { investmentPercent: 5 } }); // the strategy account may use only 5 % of its cash
    assert.equal(r.status, "FILLED", r.reason);
    assert.equal(c.run({ t: T(2), action: "SELL", extra: { investmentPercent: 5 } }).status, "FILLED");
  });
});
test("C2 commissioning state never feeds a strategy decision: the strategy path answers the same with and without a commissioning loss", posixOnly, async () => {
  // no grant at all: the strategy path today
  let baseline;
  await withHost(async (w, c) => { baseline = c.run({ t: T(1), action: "BUY", notional: 9_000 }); });
  // a commissioning account with a position and a loss exists (the grant ended): the strategy path must answer the same way
  await withHost(async (w, c) => {
    await issue(w);
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED");
    assert.equal((await w.ctl.stop()).ok, true);
    const after = c.run({ t: T(2), action: "BUY", notional: 9_000 });
    assert.equal(after.status, baseline.status); assert.equal(after.reason, baseline.reason);
    assert.equal(after.orders.length, 0); assert.equal(after.commissioning, undefined);
  });
});
test("C3: BUY sizes inside the grant's cap each complete a round trip, including 6 600 and 8 000 KRW (the ledger refusal is avoided in the commissioning path)", posixOnly, async () => {
  const outcome = {};
  for (let n = 5_100; n <= 10_000; n += 100) {
    await withHost(async (w, c) => {
      await issue(w);
      const r = c.run({ t: T(1), action: "BUY", notional: n });
      assert.equal(r.status, "FILLED", `${n}: ${r.reason}`);
      const placed = c.account().loop.snapshot().orders[0];
      const cost = placed.quantity * placed.price;
      assert.ok(cost <= n + 1 && cost * 1.01 <= 10_000 && cost >= 5_050, `${n}: the order ${cost} is at most the wanted size and inside the cap`);
      const sell = c.run({ t: T(2), action: "SELL" });
      outcome[n] = sell.status === "FILLED" ? "ROUND_TRIP" : `SELL:${sell.reason}`;
    });
  }
  assert.deepEqual(Object.entries(outcome).filter(([, v]) => v !== "ROUND_TRIP"), [], JSON.stringify(outcome));
  assert.equal(outcome[6_600], "ROUND_TRIP"); assert.equal(outcome[8_000], "ROUND_TRIP");
});

// =====================================================================================================================================================
// D3: restart with an open position; stop and collect end orders at once; a reboot leaves no grant
// =====================================================================================================================================================
test("D3 restart with an open position: recovered without a duplicate or a lost fill; the same tick again adds nothing; the SELL still closes it", posixOnly, async () => {
  const w = hostWorld();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-cp4-restart-"));
  const marks = memoryMarks();
  let c = cloud(w, { dir, marks });
  try {
    const g = await issue(w);
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED");
    const before = { fills: c.fills(), snapshot: JSON.stringify(c.account().loop.snapshot()), slots: c.slots() };
    assert.equal(before.fills.length, 1);
    c.close(); // the process dies; the database file and the grant on the host survive
    c = cloud(w, { dir, marks });
    assert.equal(JSON.stringify(c.account().loop.snapshot()), before.snapshot, "position, cash and order are exactly what they were");
    assert.deepEqual(c.fills(), before.fills, "no lost and no duplicate fill");
    assert.equal(c.slots(), before.slots, "the slot is still counted once");
    const again = c.run({ t: T(1), action: "BUY", notional: 9_000 }); // the very same decision again
    assert.notEqual(again.status, "FILLED");
    assert.deepEqual(c.fills(), before.fills); assert.equal(c.slots(), before.slots);
    refused(c, c.run({ t: T(2), action: "BUY", notional: 6_000 }), "COMMISSIONING_CAP_OPEN_POSITION");
    const sell = c.run({ t: T(3), action: "SELL" });
    assert.equal(sell.status, "FILLED", sell.reason);
    assert.equal(sell.commissioning.grantId, g.grantId);
    assert.equal(c.fills().length, 2);
    assert.equal(c.account().loop.snapshot().positions.filter((p) => p.quantity > 0).length, 0);
  } finally { c.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); w.cleanup(); }
});
test("D3 stop and collect end orders at once", posixOnly, async () => {
  for (const verb of ["stop", "collect"]) {
    await withHost(async (w, c) => {
      await issue(w);
      assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED");
      const r = await w.ctl[verb]();
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(fs.readdirSync(w.grantDir), [], `${verb} removed the grant and the nonce record`);
      assert.equal(c.authority().ok, false);
      for (const spec of [{ t: T(2), action: "SELL" }, { t: T(3), action: "BUY", notional: 6_000 }]) {
        const out = c.run(spec);
        assert.notEqual(out.status, "FILLED", `${verb} ${spec.action}: ${out.reason}`);
      }
      assert.equal(c.fills().length, 1, `${verb}: not one order after it`);
      assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n");
    });
  }
});
test("D3 a reboot leaves no grant, and a grant file from the previous boot put back is no authority", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w);
    const copy = Object.fromEntries(fs.readdirSync(w.grantDir).map((n) => [n, fs.readFileSync(path.join(w.grantDir, n))]));
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000 }).status, "FILLED");
    w.reboot("boot-B");
    assert.deepEqual(fs.readdirSync(w.grantDir), [], "the volatile directory is empty after the reboot");
    assert.equal(c.authority().ok, false);
    assert.notEqual(c.run({ t: T(2), action: "SELL" }).status, "FILLED");
    for (const [n, bytes] of Object.entries(copy)) { const p = path.join(w.grantDir, n); fs.writeFileSync(p, bytes); fs.chmodSync(p, n.startsWith("grant-") ? 0o400 : 0o444); }
    assert.equal(c.authority().ok, false, "the old bytes carry the old boot id");
    const replay = c.run({ t: T(3), action: "SELL" });
    assert.notEqual(replay.status, "FILLED"); assert.equal(c.fills().length, 1);
    // the verb after the reboot makes a NEW grant for the new boot, and only that one works (the position can then be closed)
    for (const n of fs.readdirSync(w.grantDir)) fs.rmSync(path.join(w.grantDir, n));
    await issue(w);
    assert.equal(c.authority().ok, true, JSON.stringify(c.authority()));
  });
});
