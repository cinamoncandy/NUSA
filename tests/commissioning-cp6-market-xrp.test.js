"use strict";
// CP6 (WO-RISK-20261203-COMMISSIONING-CP6-MARKET-XRP): the commissioning market is a CLOSED allow-list {KRW-BTC, KRW-XRP}, ONE market per grant.
// Controller refusals (T2), the cloud's refusals, the XRP dry run on the FAKE host (T1, T3: BUY/SELL sweep, step rounding, restart, stop, collect, expiry,
// reboot) and the golden "no grant" behaviour (T4 pins stay in the unchanged CP2/CP4 test files). Synthetic prices and a fake host only: no network, no
// secret, no real market data. XRP's price here (about 2 000 KRW, 1 KRW step) is a SYNTHETIC fixture, not an exchange fact.
const test = require("node:test");
const assert = require("node:assert/strict");
const { BASELINE_ID, BASELINE_HASH } = require("./helpers/baseline-pin.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { PaperTradingExecutionLoop } = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");
const { CloudPaperExecutionBoundary } = require("../dist/apps/cloud/src/cloudPaperExecutionBoundary.js");
const { NO_PAPER_TRADE_PERMISSION_AUTHORITY } = require("../dist/apps/cloud/src/paperTradePermissionGuard.js");
const { CommissioningAuthority, COMMISSIONING_MARKETS, isCommissioningMarket } = require("../dist/apps/cloud/src/commissioningAuthority.js");
const { createCommissioningBoundaryOptions } = require("../dist/apps/cloud/src/commissioningAccount.js");
const { buildCommissioningPortfolioPlan, commissioningMinimumPlanCapitalKrw, COMMISSIONING_MINIMUM_PLAN_CAPITAL_BY_MARKET, commissioningLotSkipCounts, loopAndLedgerNotionalAgree, COMMISSIONING_MINIMUM_PLAN_CAPITAL_KRW } = require("../dist/apps/cloud/src/commissioningPlan.js");
const { buildPaperObservedExecutionQuote } = require("../dist/apps/cloud/src/paperRuntimeExecutionCostEvidence.js");
const { A, STRATEGY_ID, hostWorld, grantArgs, hostGrantFs, memoryMarks } = require("./helpers/commissioning-fake-host.js");
const posixOnly = process.platform === "win32" ? { skip: "the controller runs only on the Linux host" } : {};
const MIN = 60_000;
const HOUR = 3_600_000;
const BTC = "KRW-BTC";
const XRP = "KRW-XRP";
const XRP_PRICE = 2_000;
const BTC_PRICE = 50_000_000;
const PRICES = { [BTC]: BTC_PRICE, [XRP]: XRP_PRICE };

// ---- the allow-list itself ------------------------------------------------------------------------------------------------------------
const BAD_MARKETS = ["ALL", "all", "KRW-ETH", "KRW-SOL", "KRW-btc", "krw-xrp", "kRW-XRP", " KRW-XRP", "KRW-XRP ", "KRW-XRP\n", "KRW-XRP\0", "KRW-*", "*", "KRW-", "", "KRW-BTC,KRW-XRP", "KRW-XRP,KRW-BTC", "KRW-BTC KRW-XRP", "KRW-XRP;KRW-BTC", "BTC-XRP", "USDT-XRP", "XRP", "KRW-XRPP", "KRW-XRP-KRW-BTC"];
test("T2 the allow-list is exactly {KRW-BTC, KRW-XRP}: every other value is not a commissioning market", () => {
  assert.deepEqual([...COMMISSIONING_MARKETS], [BTC, XRP]);
  assert.ok(Object.isFrozen(COMMISSIONING_MARKETS));
  for (const m of [BTC, XRP]) assert.equal(isCommissioningMarket(m), true, m);
  for (const m of [...BAD_MARKETS, null, undefined, 0, 1, true, [], [XRP], [BTC, XRP], {}, { market: XRP }, new String(XRP)]) assert.equal(isCommissioningMarket(m), false, JSON.stringify(m));
});

// ---- the controller (M1, T2) ----------------------------------------------------------------------------------------------------------
test("T2 controller: --market is required and exactly one of the two; every other value is refused and no grant, log, nonce or mode change exists afterwards", posixOnly, async () => {
  await withHost(async (w) => {
    const before = fs.readFileSync(w.modeFile, "utf8");
    const noMarket = grantArgs(); const at = noMarket.indexOf("--market"); noMarket.splice(at, 2);
    const twice = [...grantArgs(), "--market", XRP];
    const cases = [["absent", noMarket], ["twice", twice], ["flag without value", [...noMarket, "--market"]], ...BAD_MARKETS.map((m) => [JSON.stringify(m), grantArgs({ market: m })])];
    for (const [name, args] of cases) {
      const r = await w.ctl["grant-orders"](...args);
      assert.equal(r.ok, false, name); assert.ok(["MARKET_NOT_ALLOWED", "BAD_ARGS"].includes(r.code), `${name}: ${r.code}`);
      assert.deepEqual(w.grantFiles(), [], name); assert.equal(fs.readFileSync(w.modeFile, "utf8"), before, name); assert.equal(w.runMode, "COLLECT_ONLY", name);
    }
    assert.equal((await w.ctl["grant-orders"](...noMarket)).code, "MARKET_NOT_ALLOWED", "absent means refused, never a default");
    assert.equal((await w.ctl["grant-orders"](...grantArgs({ market: "ALL" }))).code, "MARKET_NOT_ALLOWED");
  });
});
test("T1 controller: a BTC grant and an XRP grant each carry exactly their market and the unchanged caps", posixOnly, async () => {
  for (const market of [BTC, XRP]) {
    await withHost(async (w) => {
      const r = await w.ctl["grant-orders"](...grantArgs({ market })); assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.caps.market, market);
      const g = JSON.parse(fs.readFileSync(path.join(w.grantDir, w.grantFiles()[0]), "utf8"));
      assert.deepEqual(g.caps, { market, strategyId: STRATEGY_ID, strategyParameterHash: BASELINE_HASH, maxOrderNotionalKrw: 10_000, maxOrdersPerKstDay: 4, maxOrdersPerGrant: 4, maxOpenPositions: 1 });
      assert.equal(w.runMode, "PAPER_ORDERS");
    });
  }
});
test("T2 controller close-only: XRP can be closed only for an open XRP position; BTC under an XRP position and every bad market are refused", posixOnly, async () => {
  const close = (market, quantity = 1) => ["--class", "commissioning", "--close-only", "--sha", A, "--strategy-id", STRATEGY_ID, "--strategy-hash", BASELINE_HASH, "--approval-ref", "OWNER-20261202-cls000", "--market", market, "--side", "SELL", "--quantity", String(quantity)];
  await withHost(async (w) => {
    w.position = { market: XRP, quantity: 3 };
    for (const m of [BTC, ...BAD_MARKETS]) { const r = await w.ctl["grant-orders"](...close(m)); assert.equal(r.ok, false, m); assert.ok(["CLOSE_ONLY_MARKET", "NO_OPEN_POSITION", "APPROVAL_REF_REUSED", "BAD_ARGS"].includes(r.code), `${m}: ${r.code}`); assert.deepEqual(w.grantFiles(), [], m); }
    assert.equal((await w.ctl["grant-orders"](...close(BTC))).code, "NO_OPEN_POSITION", "a BTC close is not allowed against an XRP position");
    assert.equal((await w.ctl["grant-orders"](...close(XRP, 4))).code, "CLOSE_ONLY_QUANTITY");
    const ok = await w.ctl["grant-orders"](...close(XRP, 3)); assert.equal(ok.code, "CLOSE_ONLY_GRANT_WRITTEN", JSON.stringify(ok)); assert.equal(ok.caps.market, XRP);
  });
});

// ---- the cloud parser and authority (M2, T1, T2) ---------------------------------------------------------------------------------------
test("T2 cloud: a grant file whose market is not exactly one allowed value is GRANT_INTEGRITY; a controller-written XRP grant is accepted", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w, { market: XRP });
    assert.equal(c.authority().ok, true); assert.equal(c.authority().grant.caps.market, XRP);
    const file = path.join(w.grantDir, w.grantFiles()[0]);
    const good = fs.readFileSync(file, "utf8");
    const rewrite = (market) => { // a hash-consistent canonical rewrite: ONLY the market differs, so the market check is the only thing that can refuse
      const o = JSON.parse(good); delete o.fileSha256; o.caps.market = market;
      const canon = (v) => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v);
      o.fileSha256 = require("node:crypto").createHash("sha256").update(canon(o)).digest("hex");
      fs.chmodSync(file, 0o600); fs.writeFileSync(file, `${canon(o)}\n`); fs.chmodSync(file, 0o400);
    };
    rewrite(BTC); assert.equal(c.authority().ok, true, "the control: another ALLOWED market with a consistent hash is a valid grant");
    for (const m of [...BAD_MARKETS, [XRP], [BTC, XRP], null, 7]) { rewrite(m); const a = c.authority(); assert.equal(a.ok, false, JSON.stringify(m)); assert.equal(a.code, "GRANT_INTEGRITY", JSON.stringify(m)); }
  });
});
test("T1 cloud: an XRP grant orders only KRW-XRP, a BTC grant only KRW-BTC; the other market is CAP_MARKET and writes nothing", posixOnly, async () => {
  for (const [granted, other] of [[XRP, BTC], [BTC, XRP]]) {
    await withHost(async (w, c) => {
      await issue(w, { market: granted });
      const wrong = c.run({ t: T(1), action: "BUY", notional: 9_000, market: other });
      assert.equal(wrong.status, "BLOCKED"); assert.equal(wrong.reason, "COMMISSIONING_CAP_MARKET"); assert.equal(c.fills().length, 0); assert.equal(c.slots(), 0);
      const right = c.run({ t: T(2), action: "BUY", notional: 9_000, market: granted });
      assert.equal(right.status, "FILLED", right.reason); assert.equal(c.fills().length, 1);
      assert.equal(JSON.parse(c.fills()[0].fill_json).market, granted);
      const wrongSell = c.run({ t: T(3), action: "SELL", market: other }); assert.notEqual(wrongSell.status, "FILLED"); assert.equal(c.fills().length, 1);
      assert.equal(c.run({ t: T(4), action: "SELL", market: granted }).status, "FILLED");
    });
  }
});
test("T2 cloud: ETH, other markets and a no-grant tick never order; with no grant nothing changes", posixOnly, async () => {
  await withHost(async (w, c) => {
    assert.notEqual(c.run({ t: T(1), action: "BUY", notional: 9_000, market: XRP }).status, "FILLED", "no grant, no commissioning order");
    await issue(w, { market: XRP });
    for (const m of ["KRW-ETH", "KRW-SOL"]) assert.equal(c.run({ t: T(2), action: "BUY", notional: 9_000, market: m }).reason, "COMMISSIONING_CAP_MARKET", m);
    assert.equal(c.fills().length, 0);
  });
});

// ---- the plan source, per market (P3, M2) -----------------------------------------------------------------------------------------------
const planInput = (o = {}) => ({ market: XRP, grantMarket: XRP, decision: { action: "BUY", decidedAt: 1_000, confidence: 1, risk: "LOW", allocation: 1 }, equity: 100_000, cash: 100_000, maxOrderNotionalKrw: 10_000, referencePrice: XRP_PRICE, now: 2_000, ...o });
test("P3 the minimum plan capital is recomputed per market: 5 000 KRW Upbit minimum x 1.01 for both allowed markets, none for any other", () => {
  assert.equal(commissioningMinimumPlanCapitalKrw(BTC), 5_050); assert.equal(commissioningMinimumPlanCapitalKrw(XRP), 5_050);
  assert.equal(COMMISSIONING_MINIMUM_PLAN_CAPITAL_KRW, 5_050);
  assert.equal(5_050 * 1.01, 5_100.5, "the 5 100.5 KRW minimum cap with the authority's headroom is the same for both markets");
  for (const m of BAD_MARKETS) assert.equal(commissioningMinimumPlanCapitalKrw(m), null, JSON.stringify(m));
});
test("T3 plan: an XRP plan is for XRP, never above the cap with the 1 % headroom, in 8-decimal quantities; a BUY for a market outside the list has no plan", () => {
  const p = buildCommissioningPortfolioPlan(planInput()); assert.ok(p);
  assert.equal(p.allocations.length, 1); assert.equal(p.allocations[0].symbol, XRP);
  assert.ok(p.allocations[0].capital * 1.01 <= 10_000 && p.allocations[0].capital >= 5_050);
  for (const m of BAD_MARKETS) assert.equal(buildCommissioningPortfolioPlan(planInput({ grantMarket: m })), null, JSON.stringify(m));
  assert.equal(buildCommissioningPortfolioPlan(planInput({ grantMarket: "KRW-ETH", decision: { ...planInput().decision, action: "SELL" } })), null, "not even a SELL plan for a grant market outside the list");
  assert.equal(buildCommissioningPortfolioPlan(planInput({ grantMarket: undefined })), null, "no grant market, no plan");
  assert.equal(buildCommissioningPortfolioPlan(planInput({ maxOrderNotionalKrw: 5_100 })), null, "a cap below the minimum with headroom (5 100.5) leaves no plan");
  assert.ok(buildCommissioningPortfolioPlan(planInput({ maxOrderNotionalKrw: 5_101 })), "just above it a plan exists");
});
test("T3 rounding: XRP quantities and notionals stay on the 8-decimal grid, inside the cap, for every 1 KRW price step in a band and every cap", () => {
  const issues = [];
  let plans = 0;
  for (let price = 1_500; price <= 3_200; price += 1) {
    for (const cap of [5_101, 6_600, 8_000, 9_999, 10_000]) {
      const p = buildCommissioningPortfolioPlan(planInput({ referencePrice: price, maxOrderNotionalKrw: cap }));
      if (p === null) { issues.push(`${price}/${cap}: no plan`); continue; }
      plans += 1;
      const a = p.allocations[0]; const q = Number((a.capital / price).toFixed(8));
      if (!(a.capital * 1.01 <= cap && a.capital >= 5_050 && Number.isFinite(q) && Math.abs(q * price - a.capital) < 1e-6 && Number(q.toFixed(8)) === q)) issues.push(`${price}/${cap}: ${a.capital}`);
    }
  }
  assert.deepEqual(issues, []); assert.equal(plans, (3_200 - 1_500 + 1) * 5);
  assert.equal(loopAndLedgerNotionalAgree(2.5, 2_000), true); assert.equal(loopAndLedgerNotionalAgree(0, 2_000), false);
});

// ---- the XRP dry run on the fake host (M3, T3) ------------------------------------------------------------------------------------------
test("T3 sweep: BUY and SELL round trips of XRP at every 100 KRW size from 5 100 to 10 000 (and the sizes that once refused for BTC), cap headroom kept", posixOnly, async () => {
  const outcome = {};
  for (let n = 5_100; n <= 10_000; n += 100) {
    await withHost(async (w, c) => {
      await issue(w, { market: XRP });
      const r = c.run({ t: T(1), action: "BUY", notional: n, market: XRP });
      if (!bought(r)) { outcome[n] = `BUY:${r.reason}`; return; }
      const placed = c.account().loop.snapshot().orders[0]; const cost = placed.quantity * placed.price;
      assert.equal(placed.market, XRP); assert.ok(cost <= n + 1 && cost * 1.01 <= 10_000 && cost >= 5_050, `${n}: ${cost}`);
      assert.equal(Number(placed.quantity.toFixed(8)), placed.quantity, `${n}: 8-decimal quantity`);
      const sell = c.run({ t: T(2), action: "SELL", market: XRP });
      outcome[n] = sell.status === "FILLED" ? "ROUND_TRIP" : `SELL:${sell.reason}`;
    });
  }
  // A size the ledger refuses is REPORTED here, never skipped: the list below is the whole truth of this run.
  assert.deepEqual(Object.entries(outcome).filter(([, v]) => v !== "ROUND_TRIP"), [], JSON.stringify(outcome));
  assert.equal(outcome[6_600], "ROUND_TRIP"); assert.equal(outcome[8_000], "ROUND_TRIP");
});
test("T3 sweep: XRP round trips at several synthetic prices (1 KRW steps), including odd quotient prices", posixOnly, async () => {
  const outcome = {};
  // 1 994 ... 2 044 are the prices whose BUY, before the plan source also judged the budget-limited fill and the closing SELL, left a fill that the ledger would not close
  for (const price of [1_994, 1_998, 1_999, 2_000, 2_001, 2_008, 2_009, 2_014, 2_018, 2_019, 2_032, 2_042, 2_044, 2_347, 2_999, 3_001]) {
    for (const n of [5_200, 9_000, 9_900, 10_000]) {
      await withHost(async (w, c) => {
        await issue(w, { market: XRP });
        const r = c.run({ t: T(1), action: "BUY", notional: n, market: XRP, price });
        if (!bought(r)) { outcome[`${price}/${n}`] = `BUY:${r.reason}`; return; }
        const s = c.run({ t: T(2), action: "SELL", market: XRP, price });
        outcome[`${price}/${n}`] = s.status === "FILLED" ? "ROUND_TRIP" : `SELL:${s.reason}`;
      });
    }
  }
  assert.deepEqual(Object.entries(outcome).filter(([, v]) => v !== "ROUND_TRIP"), [], JSON.stringify(outcome));
});
test("T3 XRP: every refusal on demand (cap count, second position, notional, kill switch, wrong strategy), a restart with an open position, stop, collect, expiry, reboot", posixOnly, async () => {
  await withHost(async (w, c) => {
    await issue(w, { market: XRP });
    for (let k = 0; k < 2; k += 1) { assert.equal(c.run({ t: T(1 + 2 * k), action: "BUY", notional: 9_000, market: XRP }).status, "FILLED"); assert.equal(c.run({ t: T(2 + 2 * k), action: "SELL", market: XRP }).status, "FILLED"); }
    assert.equal(c.run({ t: T(9), action: "BUY", notional: 9_000, market: XRP }).reason, "COMMISSIONING_CAP_COUNT");
  });
  await withHost(async (w, c) => {
    await issue(w, { market: XRP });
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000, market: XRP }).status, "FILLED");
    assert.equal(c.run({ t: T(2), action: "BUY", notional: 6_000, market: XRP }).reason, "COMMISSIONING_CAP_OPEN_POSITION");
    assert.equal(c.run({ t: T(3), action: "BUY", notional: 6_000, market: XRP, extra: { killSwitchActive: true } }).status === "FILLED", false);
  });
  await withHost(async (w, c) => { // restart with an open position: recovered without a duplicate, the SELL still closes it
    await issue(w, { market: XRP });
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000, market: XRP }).status, "FILLED");
    const before = c.fills().length; c.close();
    const c2 = cloud(w, { dir: c.dir, marks: c.marks });
    try { assert.equal(c2.fills().length, before); assert.equal(c2.run({ t: T(2), action: "SELL", market: XRP }).status, "FILLED"); assert.equal(c2.fills().length, before + 1); } finally { c2.close(); }
  }, { keepDir: true });
  for (const verb of ["stop", "collect"]) {
    await withHost(async (w, c) => {
      await issue(w, { market: XRP });
      assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000, market: XRP }).status, "FILLED");
      assert.equal((await w.ctl[verb]()).ok, true); assert.equal(c.authority().ok, false);
      assert.notEqual(c.run({ t: T(2), action: "SELL", market: XRP }).status, "FILLED"); assert.equal(c.fills().length, 1);
    });
  }
  await withHost(async (w, c) => { // expiry: no BUY after it, a closing SELL for 24 h
    await issue(w, { market: XRP, ttl: 1 });
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000, market: XRP }).status, "FILLED");
    w.now += HOUR + MIN;
    assert.equal(c.run({ t: T(2), action: "BUY", notional: 6_000, market: XRP }).reason, "COMMISSIONING_EXPIRED");
    assert.equal(c.run({ t: T(3), action: "SELL", market: XRP }).status, "FILLED");
  });
  await withHost(async (w, c) => { // reboot: no grant, the old bytes are no authority
    await issue(w, { market: XRP });
    assert.equal(c.run({ t: T(1), action: "BUY", notional: 9_000, market: XRP }).status, "FILLED");
    w.reboot("boot-B"); assert.equal(c.authority().ok, false); assert.notEqual(c.run({ t: T(2), action: "SELL", market: XRP }).status, "FILLED");
  });
});

// ---- helpers (the same shape as the CP4 dry run, with the price per market) ----------------------------------------------------------------
const binding = Object.freeze({
  schemaVersion: 1, status: "BOUND_UNVERIFIED", authority: "PAPER_RESEARCH_ONLY", liveAuthority: "NONE", productionMutationAllowed: false, candidateId: STRATEGY_ID,
  datasetId: "ds", datasetContentSha256: "a".repeat(64), advisoryGeneratedAt: 500, periodStartAt: 900, advisoryFingerprintSha256: "b".repeat(64), bindingFingerprintSha256: "c".repeat(64),
  candidateStrategy: Object.freeze({ candidateId: STRATEGY_ID, familyId: "sma-crossover", lineageId: "l", specificationHash: BASELINE_HASH, codeSha: "e".repeat(40), costModelVersion: "v1", parameters: Object.freeze({ shortPeriod: 5, longPeriod: 20 }) }),
});
function tick({ t, action, notional = 0, equity, cash, market = BTC, price, extra = {} }) {
  const p = price ?? PRICES[market] ?? BTC_PRICE; const buy = action === "BUY";
  const size = 1_000_000 / p; // plenty of depth in either market
  const q = buildPaperObservedExecutionQuote({ market, observedAt: t + 900, totalAskSize: size, totalBidSize: size, units: [Object.freeze({ askPrice: p, bidPrice: p - (p > 1_000_000 ? 1_000_000 : 1), askSize: size, bidSize: size })] });
  const decision = Object.freeze({
    symbol: market, action, confidence: 1, risk: "LOW", allocation: buy ? Math.min(1, notional / equity) : 0, leverage: 1, score: 1, reasons: Object.freeze(["fixture"]), decidedAt: t,
    paperCandidateBinding: binding, paperCandidateStrategyDecision: Object.freeze({ action, score: 1, confidence: 1, reason: "SMA_CROSSOVER:5/20:fixture", observedAt: t - 50 }),
  });
  const deployed = buy ? notional : Number((equity - cash).toFixed(8));
  const plan = Object.freeze({
    allocations: Object.freeze(buy ? [Object.freeze({ symbol: market, instrument: "SPOT", action: "BUY", capital: notional, share: notional / equity, leverage: 1, confidence: 1, risk: "LOW" })] : []),
    deployedCapital: deployed, cashCapital: buy ? Number((equity - notional).toFixed(8)) : cash, reservedCapital: 0, grossShare: deployed / equity, futuresShare: 0, decidedAt: t,
  });
  return Object.freeze({ now: t + 1_000, market, price: p, observedAt: t + 500, mode: "PAPER", killSwitchActive: false, tradingAllowed: true, overallHealth: "HEALTHY", portfolio: plan, decisions: Object.freeze([decision]), observedQuote: q, ...extra });
}
function cloud(w, o = {}) {
  const dir = o.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "nusa-cp6-db-"));
  const db = new SqliteDatabase(path.join(dir, "state.sqlite")); const marks = o.marks ?? memoryMarks();
  const options = createCommissioningBoundaryOptions({ database: db, sourceCommitSha: A, readP0State: () => ({ openP0: false }), clockMarkPath: path.join(dir, "mark.json"), now: () => w.now, fs: hostGrantFs(), grantDir: w.grantDir, readBootId: () => w.boot, marks });
  const outerGate = { evaluate() { throw new Error("the strategy account's risk gate must never be asked for a commissioning order"); } };
  const boundary = (capital) => new CloudPaperExecutionBoundary({ loop: new PaperTradingExecutionLoop({ initialCapital: capital, feeRate: 0, readP0State: () => ({ openP0: false }) }), riskGate: outerGate, readP0State: () => ({ openP0: false }), tradePermissionAuthority: NO_PAPER_TRADE_PERMISSION_AUTHORITY, commissioning: options });
  return {
    dir, marks, db, options, account: () => options.openAccount(),
    run: (spec) => { options.openAccount(); return boundary(100_000).processTick(tick({ ...spec, equity: 100_000, cash: 100_000, ...(spec.extra ? { extra: spec.extra } : {}) })); },
    authority: () => new CommissioningAuthority({ fs: hostGrantFs(), now: () => w.now, runningBuildSha: A, readBootId: () => w.boot, marks, grantDir: w.grantDir }).current(),
    fills: () => db.connection.prepare("SELECT fill_id, fill_json FROM cloud_paper_fill_ledger ORDER BY sequence").all(),
    slots: () => { try { return db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_commissioning_reservations").get().n; } catch { return 0; } },
    close: () => { try { options.openAccount()?.close(); } catch {} try { db.close(); } catch {} }, cleanup: () => { if (!o.dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); },
  };
}
async function withHost(fn, o = {}) {
  const w = hostWorld(); const c = cloud(w);
  try { return await fn(w, c); } finally { c.close(); c.cleanup(); w.cleanup(); }
}
/** A BUY that FILLED: status FILLED, or the loop's own WAIT "PAPER_STRATEGY_BUDGET_EXHAUSTED" which is a recorded fill whose tiny rest of the allocation is cancelled (the same loop behaviour BTC has). */
const bought = (r) => r.status === "FILLED" || (r.status === "WAIT" && r.reason === "PAPER_STRATEGY_BUDGET_EXHAUSTED" && r.fills.length === 1);
const issue = async (w, o) => { const r = await w.ctl["grant-orders"](...grantArgs(o)); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(w.runMode, "PAPER_ORDERS"); return r; };
const T = (k) => 1_000 + 10_000 * k;

// ---- review fixes: feed honesty, per-market minimum record, counted skip reasons ------------------------------------------------------------
test("P1 pin: KRW-XRP is in the paper feed; KRW-BTC is accepted by the grant but IDLE (not in the feed) until a reviewed change adds it", () => {
  const feed = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deploy", "oracle", "paper-markets.json"), "utf8")).markets;
  const idle = [...COMMISSIONING_MARKETS].filter((m) => !feed.includes(m));
  assert.deepEqual(idle, [BTC], "a change here (feed or allow-list) must update the docs that say BTC is accepted but unreachable");
  assert.ok(feed.includes(XRP));
});
test("P3 the minimum record has exactly the allow-list's keys", () => {
  assert.deepEqual(Object.keys(COMMISSIONING_MINIMUM_PLAN_CAPITAL_BY_MARKET).sort(), [...COMMISSIONING_MARKETS].sort());
  for (const m of COMMISSIONING_MARKETS) assert.equal(commissioningMinimumPlanCapitalKrw(m), 5_050);
});
test("T3 skipped lots are counted by reason; a real thin-book part fill (a large shortfall) is intentionally NOT skipped", () => {
  const before = { ...commissioningLotSkipCounts };
  const book = (size) => buildPaperObservedExecutionQuote({ market: XRP, observedAt: 1_900, totalAskSize: size, totalBidSize: size, units: [Object.freeze({ askPrice: XRP_PRICE, bidPrice: XRP_PRICE - 1, askSize: size, bidSize: size })] });
  let skipped = 0;
  for (let price = 1_990; price <= 2_060; price += 1) {
    buildCommissioningPortfolioPlan(planInput({ referencePrice: price, maxOrderNotionalKrw: 9_000, observedQuote: buildPaperObservedExecutionQuote({ market: XRP, observedAt: 1_900, totalAskSize: 500, totalBidSize: 500, units: [Object.freeze({ askPrice: price, bidPrice: price - 1, askSize: 500, bidSize: 500 })] }) }));
  }
  for (const k of Object.keys(before)) skipped += commissioningLotSkipCounts[k] - before[k];
  assert.ok(skipped > 0, "some lots in the price band are skipped and every one is counted: " + JSON.stringify(commissioningLotSkipCounts));
  const thin = buildCommissioningPortfolioPlan(planInput({ observedQuote: book(1) }));
  assert.ok(thin !== null, "a book thinner than the lot gives a plan (a part fill is judged when it arrives), no silent skip");
});
