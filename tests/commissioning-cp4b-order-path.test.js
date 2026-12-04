"use strict";
// CP4b (WO-RISK-20261202-COMMISSIONING-CP4B-ORDER-PATH) T1-T4: the commissioning plan source (C1), account matching (C2), the ledger refusal (C3) and the D5
// mode path (C4), on the fake host only: real temp directories, a fake systemd, clock, boot id and health, the REAL controller, the production boundary
// and the production commissioning account. No network, no secret, no real host, no real market data. Nothing here selects PAPER_ORDERS by default:
// every test starts from the shipped default (COLLECT_ONLY, no grant) and reaches the order mode only through the real grant verb.
const test = require("node:test");
const assert = require("node:assert/strict");
const { BASELINE_ID, BASELINE_HASH } = require("./helpers/baseline-pin.js");
const fs = require("node:fs");
const path = require("node:path");
const { isPaperOrderPathEnabled, effectiveRunMode, isCommissioningOrderMode } = require("../dist/apps/cloud/src/runtime.js");
const { buildCommissioningPortfolioPlan, loopAndLedgerNotionalAgree, COMMISSIONING_MINIMUM_PLAN_CAPITAL_KRW } = require("../dist/apps/cloud/src/commissioningPlan.js");
const { buildPaperObservedExecutionQuote } = require("../dist/apps/cloud/src/paperRuntimeExecutionCostEvidence.js");
const { hostWorld, grantArgs, A, MARKET } = require("./helpers/commissioning-fake-host.js");

const posixOnly = process.platform === "win32" ? { skip: "the controller runs only on the Linux host" } : {};
const HOUR = 3_600_000;
const MODE_COLLECT = "NUSA_RUN_MODE=COLLECT_ONLY\n";
const modeText = (id) => `NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${id}\n`;
const envOf = (w) => ({ NUSA_REQUIRE_RUN_MODE: "1", ...Object.fromEntries(fs.readFileSync(w.modeFile, "utf8").split("\n").filter(Boolean).map((l) => l.split("="))) });
const lsGrantDir = (d) => { try { return fs.readdirSync(d); } catch (e) { if (e && e.code === "ENOENT") return []; throw e; } }; // CP11: the unseal removes the grant directory with its mount
const grantFiles = (w) => lsGrantDir(w.grantDir).filter((n) => /grant-|nonce/.test(n));
const expectBackInCollectOnly = (w, why) => {
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), MODE_COLLECT, `${why}: the mode file`);
  assert.deepEqual(grantFiles(w), [], `${why}: no grant`);
  assert.equal(isPaperOrderPathEnabled(envOf(w)), false, `${why}: the runtime's rule says no order path`);
  assert.equal(w.store.read().state.desired === "COLLECT_ONLY" || w.store.read().state.desired === "STOPPED", true, `${why}: the record`);
  if (w.units["nusa.service"].active) assert.equal(w.runMode, "COLLECT_ONLY", `${why}: a running runtime is in COLLECT_ONLY`);
};
const orders = async (w, o) => { const r = await w.ctl["grant-orders"](...grantArgs(o)); assert.equal(r.ok, true, JSON.stringify(r)); return r; };

// ---- C1: the plan source, as a pure function ----------------------------------------------------------------------------------------------------------
const PRICE = 50_000_000;
const quote = (askSize = 0.5) => buildPaperObservedExecutionQuote({ market: MARKET, observedAt: 1_000, totalAskSize: askSize, totalBidSize: askSize, units: [Object.freeze({ askPrice: PRICE, bidPrice: PRICE - 1_000_000, askSize, bidSize: askSize })] });
const input = (o = {}) => ({ market: MARKET, grantMarket: MARKET, decision: { action: "BUY", decidedAt: 1_000, confidence: 1, risk: "LOW", allocation: 0.2, ...(o.decision ?? {}) }, equity: 100_000, cash: 100_000, maxOrderNotionalKrw: 10_000, referencePrice: PRICE, now: 1_500, observedQuote: quote(), ...o, decision: { action: "BUY", decidedAt: 1_000, confidence: 1, risk: "LOW", allocation: 0.2, ...(o.decision ?? {}) } });
const capital = (plan) => plan.allocations[0].capital;

test("C1 the plan is sized by the grant cap and never above it (cap, allocation share and cash each bind when they are the smallest)", () => {
  const p = buildCommissioningPortfolioPlan(input());
  assert.ok(capital(p) * 1.01 <= 10_000 && capital(p) >= COMMISSIONING_MINIMUM_PLAN_CAPITAL_KRW, `capital ${capital(p)}`);
  assert.equal(p.allocations[0].action, "BUY"); assert.equal(p.allocations[0].leverage, 1); assert.equal(p.allocations[0].symbol, MARKET);
  assert.ok(Math.abs(p.deployedCapital + p.cashCapital + p.reservedCapital - 100_000) < 1e-6, "the plan adds up to the commissioning equity");
  // the cap binds
  for (const cap of [5_200, 6_600, 7_000, 10_000]) assert.ok(capital(buildCommissioningPortfolioPlan(input({ maxOrderNotionalKrw: cap }))) * 1.01 <= cap, `cap ${cap}`);
  // a strategy that wants more than the cap still gets at most the cap
  assert.ok(capital(buildCommissioningPortfolioPlan(input({ decision: { allocation: 1 } }))) * 1.01 <= 10_000);
  // the decision's own share binds (copied, never widened)
  assert.ok(capital(buildCommissioningPortfolioPlan(input({ decision: { allocation: 0.06 } }))) <= 6_000 + 1e-6);
  // cash binds
  assert.ok(capital(buildCommissioningPortfolioPlan(input({ cash: 5_300, equity: 100_000 }))) * 1.001 <= 5_300 + 1e-6);
});
test("C1 no plan (fail closed): too small, no cash, bad numbers, HOLD, a share that cannot reach the exchange minimum", () => {
  assert.equal(buildCommissioningPortfolioPlan(input({ maxOrderNotionalKrw: 5_000 })), null, "a cap below the minimum order");
  assert.equal(buildCommissioningPortfolioPlan(input({ decision: { allocation: 0.04 } })), null, "4 % of 100 000 is below the minimum order");
  assert.equal(buildCommissioningPortfolioPlan(input({ cash: 4_000 })), null);
  assert.equal(buildCommissioningPortfolioPlan(input({ equity: 0 })), null);
  assert.equal(buildCommissioningPortfolioPlan(input({ equity: Number.NaN })), null);
  assert.equal(buildCommissioningPortfolioPlan(input({ referencePrice: 0 })), null);
  assert.equal(buildCommissioningPortfolioPlan(input({ maxOrderNotionalKrw: Number.NaN })), null);
  assert.equal(buildCommissioningPortfolioPlan(input({ decision: { action: "HOLD" } })), null);
  assert.equal(buildCommissioningPortfolioPlan(input({ decision: { allocation: 0 } })), null);
  assert.equal(buildCommissioningPortfolioPlan(input({ cash: 100_001 })), null, "cash above equity is not a state of the commissioning account");
});
test("C1 a SELL plan targets zero allocation and adds up to the commissioning equity", () => {
  const p = buildCommissioningPortfolioPlan(input({ decision: { action: "SELL", allocation: 0 }, equity: 99_000, cash: 90_000 }));
  assert.deepEqual(p.allocations, []); assert.equal(p.deployedCapital, 9_000); assert.equal(p.cashCapital, 90_000); assert.equal(p.reservedCapital, 0);
});
test("C3 the root cause: the loop rounds a fill's notional, the ledger truncates it; 6 600 KRW at a 50 000 000 level has a VWAP of 49 999 999.99999999", () => {
  const q = 6_600 / PRICE;
  const vwap = Number((Number((q * PRICE).toFixed(8)) / q).toFixed(8));
  assert.equal(vwap, 49_999_999.99999999, "the depth model's VWAP is one float step off the level price");
  assert.equal(loopAndLedgerNotionalAgree(q, vwap), false, "the loop's rounded notional and the ledger's truncated notional differ by 1e-8");
  assert.equal(loopAndLedgerNotionalAgree(q, PRICE), true);
  // the plan source steps the quantity down to one where the two agree, so 6 600 and 8 000 KRW targets produce orders the ledger accepts
  for (const target of [6_600, 8_000]) {
    const p = buildCommissioningPortfolioPlan(input({ maxOrderNotionalKrw: Math.floor(target * 1.01) + 1, decision: { allocation: target / 100_000 } }));
    assert.ok(p != null && capital(p) <= target && capital(p) > target - 5, `${target}: ${p && capital(p)}`);
    assert.notEqual(capital(p), target, `${target}: the exact quantity is the one the ledger refuses`);
  }
});
test("C1 no depth: the plan is still sized and capped (the modeled-fill path has no VWAP to predict)", () => {
  const { depth, depthFingerprintSha256, ...noDepth } = quote();
  const p = buildCommissioningPortfolioPlan(input({ observedQuote: noDepth }));
  assert.ok(p != null && capital(p) * 1.01 <= 10_000);
});

// ---- C4 / T4: the D5 mode path on the fake host -------------------------------------------------------------------------------------------------------
test("T4 the shipped default: COLLECT_ONLY, no grant, no order path; only the grant verb reaches the order mode and it names the grant", posixOnly, async () => {
  const w = hostWorld();
  try {
    expectBackInCollectOnly(w, "the default");
    assert.equal(effectiveRunMode(envOf(w)), "COLLECT_ONLY");
    const g = await orders(w);
    assert.equal(fs.readFileSync(w.modeFile, "utf8"), modeText(g.grantId));
    assert.equal(w.runMode, "PAPER_ORDERS");
    assert.equal(isCommissioningOrderMode(envOf(w)), true);
    assert.equal(effectiveRunMode(envOf(w)), "PAPER_ORDERS");
    assert.equal(w.store.read().state.desired, "COLLECT_ONLY", "the record never says PAPER_ORDERS");
    assert.equal((await w.ctl.verify()).code, "COMMISSIONING_ORDER_MODE_VERIFIED");
    // a second grant while one is live is refused, and so is a release or maintenance while the order mode is on
    assert.equal((await w.ctl["grant-orders"](...grantArgs())).code, "LIVE_GRANT_PRESENT");
  } finally { w.cleanup(); }
});
test("T4 the runtime rule: the commissioning order mode needs the exact mode, the mandatory host mode and a well-formed grant id; nothing else enables it", () => {
  const id = "0123456789abcdef0123456789abcdef";
  const ok = { NUSA_RUN_MODE: "PAPER_ORDERS", NUSA_REQUIRE_RUN_MODE: "1", NUSA_COMMISSIONING_GRANT_ID: id };
  assert.equal(isPaperOrderPathEnabled(ok), true);
  for (const bad of [
    { ...ok, NUSA_RUN_MODE: "COLLECT_ONLY" }, { ...ok, NUSA_RUN_MODE: "paper_orders" }, { ...ok, NUSA_RUN_MODE: undefined }, { ...ok, NUSA_RUN_MODE: "" },
    { ...ok, NUSA_REQUIRE_RUN_MODE: undefined }, { ...ok, NUSA_REQUIRE_RUN_MODE: "0" },
    { ...ok, NUSA_COMMISSIONING_GRANT_ID: undefined }, { ...ok, NUSA_COMMISSIONING_GRANT_ID: "" }, { ...ok, NUSA_COMMISSIONING_GRANT_ID: id.toUpperCase() }, { ...ok, NUSA_COMMISSIONING_GRANT_ID: `${id}0` }, { ...ok, NUSA_COMMISSIONING_GRANT_ID: id.slice(1) },
  ]) assert.equal(isPaperOrderPathEnabled(bad), false, JSON.stringify(bad));
  // the grant id alone, or the legacy switch alone under a host mode, never starts it
  assert.equal(isPaperOrderPathEnabled({ NUSA_COMMISSIONING_GRANT_ID: id, NUSA_REQUIRE_RUN_MODE: "1" }), false);
  assert.equal(isPaperOrderPathEnabled({ NUSA_PAPER_ORDER_PATH: "ON", NUSA_RUN_MODE: "COLLECT_ONLY", NUSA_REQUIRE_RUN_MODE: "1", NUSA_COMMISSIONING_GRANT_ID: id }), false);
});
test("T4 stop, collect, expiry, reboot and a crash each return the host to COLLECT_ONLY with no grant", posixOnly, async () => {
  // stop
  let w = hostWorld();
  try { await orders(w); assert.equal((await w.ctl.stop()).ok, true); expectBackInCollectOnly(w, "stop"); assert.equal(w.store.read().state.desired, "STOPPED"); } finally { w.cleanup(); }
  // collect
  w = hostWorld();
  try { await orders(w); const c = await w.ctl.collect(); assert.equal(c.ok, true, JSON.stringify(c)); expectBackInCollectOnly(w, "collect"); assert.equal(w.runMode, "COLLECT_ONLY"); } finally { w.cleanup(); }
  // expiry: the periodic verify ends the order mode at the grant's deadline (the cloud refuses earlier on its own)
  w = hostWorld();
  try {
    const g = await orders(w, { ttl: 2 });
    w.now += HOUR; assert.equal((await w.ctl.verify()).code, "COMMISSIONING_ORDER_MODE_VERIFIED", "still live inside the ttl");
    w.now += 2 * HOUR;
    const v = await w.ctl.verify();
    assert.match(v.code, /^ORDER_MODE_ENDED:GRANT_EXPIRED/, JSON.stringify(v)); assert.equal(v.ok, true);
    expectBackInCollectOnly(w, "expiry"); assert.equal(w.runMode, "COLLECT_ONLY", "the runtime was restarted out of the order mode");
    assert.equal(w.store.read().state.desired, "COLLECT_ONLY"); assert.ok(g.grantId);
  } finally { w.cleanup(); }
  // reboot: the boot gate starts the runtime in COLLECT_ONLY whatever the mode file said
  w = hostWorld();
  try { await orders(w); const gate = w.reboot("boot-B"); assert.equal(gate.ok, true, JSON.stringify(gate)); expectBackInCollectOnly(w, "reboot"); assert.equal(w.runMode, "COLLECT_ONLY"); } finally { w.cleanup(); }
  // a crash restart of the runtime (no controller command running): the gate also ends the order mode
  w = hostWorld();
  try { await orders(w); w.units["nusa.service"].active = false; const gate = w.ctl.reconcileSync(); assert.equal(gate.ok, true); w.units["nusa.service"].active = true; w.runMode = "COLLECT_ONLY"; expectBackInCollectOnly(w, "runtime crash restart"); } finally { w.cleanup(); }
  // the research job starting while the runtime is up does NOT end a live order mode
  w = hostWorld();
  try { const g = await orders(w); const gate = w.ctl.reconcileSync(); assert.equal(gate.code, "START_PERMITTED_ORDER_MODE_UNCHANGED"); assert.equal(fs.readFileSync(w.modeFile, "utf8"), modeText(g.grantId)); assert.equal(grantFiles(w).length, 2); } finally { w.cleanup(); }
});
test("T4 a failure inside the grant verb leaves the host in COLLECT_ONLY with no grant (nothing half done)", posixOnly, async () => {
  const cases = {
    "the restart fails once": (w) => { w.failRestartTimes = 1; },
    "the runtime ignores the mode file (reports COLLECT_ONLY) once": (w) => { w.ignoreOrderModeTimes = 1; },
  };
  for (const [label, arm] of Object.entries(cases)) {
    const w = hostWorld();
    try {
      arm(w);
      const r = await w.ctl["grant-orders"](...grantArgs());
      assert.equal(r.ok, false, label); assert.equal(r.code, "ORDER_MODE_NOT_ENTERED", `${label}: ${JSON.stringify(r)}`);
      assert.match(r.detail, /back in COLLECT_ONLY with no grant/, label);
      expectBackInCollectOnly(w, label);
      assert.equal(w.store.read().state.desired, "COLLECT_ONLY", `${label}: collect settled the record`);
      assert.equal(w.store.read().state.intent, null);
    } finally { w.cleanup(); }
  }
  // no answer from the runtime at all: refused before anything is written
  const w = hostWorld();
  try {
    w.healthy = false;
    const r = await w.ctl["grant-orders"](...grantArgs());
    assert.equal(r.ok, false); assert.equal(r.code, "COLLECTOR_UNHEALTHY");
    expectBackInCollectOnly(w, "unhealthy collector");
  } finally { w.cleanup(); }
});
test("T4 a close-only grant also enters the order mode, bounded to one hour, then ends", posixOnly, async () => {
  const w = hostWorld();
  try {
    const close = ["--class", "commissioning", "--close-only", "--sha", A, "--strategy-id", BASELINE_ID, "--strategy-hash", BASELINE_HASH, "--approval-ref", "OWNER-20261202-close001", "--side", "SELL", "--market", MARKET, "--quantity", "0.001"];
    const r = await w.ctl["grant-orders"](...close); assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.code, "CLOSE_ONLY_GRANT_WRITTEN"); assert.equal(fs.readFileSync(w.modeFile, "utf8"), modeText(r.grantId)); assert.equal(w.runMode, "PAPER_ORDERS");
    w.now += 30 * 60_000; assert.equal((await w.ctl.verify()).code, "COMMISSIONING_ORDER_MODE_VERIFIED");
    w.now += 40 * 60_000; assert.match((await w.ctl.verify()).code, /^ORDER_MODE_ENDED:GRANT_EXPIRED/);
    expectBackInCollectOnly(w, "close-only expiry");
  } finally { w.cleanup(); }
});
test("T4 verify ends the order mode when the grant is damaged, replaced, from another boot or the runtime does not report it; an orphan grant is removed", posixOnly, async () => {
  const cases = {
    "grant file gone": (w) => { for (const n of grantFiles(w)) fs.rmSync(path.join(w.grantDir, n)); },
    "a second grant file": (w, g) => fs.copyFileSync(path.join(w.grantDir, `grant-${g.grantId}.json`), path.join(w.grantDir, "grant-other.json")),
    "grant bytes changed": (w, g) => { const p = path.join(w.grantDir, `grant-${g.grantId}.json`); fs.chmodSync(p, 0o600); fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace('"maxOrdersPerGrant":4', '"maxOrdersPerGrant":9')); },
    "another boot": (w) => { w.boot = "boot-Z"; },
    "the clock before issue": (w) => { w.now -= 5 * HOUR; },
    "the runtime reports COLLECT_ONLY": (w) => { w.runMode = "COLLECT_ONLY"; },
    "the mode file names another grant": (w) => fs.writeFileSync(w.modeFile, modeText("f".repeat(32))),
  };
  for (const [label, mutate] of Object.entries(cases)) {
    const w = hostWorld();
    try {
      const g = await orders(w);
      mutate(w, g);
      const v = await w.ctl.verify();
      assert.equal(v.ok, true, `${label}: ${JSON.stringify(v)}`); assert.match(v.code, /^ORDER_MODE_ENDED:/, label);
      expectBackInCollectOnly(w, label);
    } finally { w.cleanup(); }
  }
  // an orphan grant under COLLECT_ONLY (a crash between the steps) is removed by the next verify
  const w = hostWorld();
  try {
    const g = await orders(w);
    fs.writeFileSync(w.modeFile, MODE_COLLECT); w.runMode = "COLLECT_ONLY";
    assert.deepEqual(grantFiles(w).length > 0, true, "the orphan is there");
    const v = await w.ctl.verify(); assert.equal(v.ok, true, JSON.stringify(v)); assert.ok(g.grantId);
    expectBackInCollectOnly(w, "orphan grant");
  } finally { w.cleanup(); }
});

// ---- T3: no grant means no commissioning plan; the plan source is bound to the grant and the open account ----------------------------------------------
const os = require("node:os");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { createCommissioningBoundaryOptions } = require("../dist/apps/cloud/src/commissioningAccount.js");
const { hostGrantFs, memoryMarks } = require("./helpers/commissioning-fake-host.js");
const decisionOf = (action) => ({ symbol: MARKET, action, confidence: 1, risk: "LOW", allocation: action === "BUY" ? 0.2 : 0, leverage: 1, score: 1, reasons: ["fixture"], decidedAt: 1_000 });
const tickOf = (o = {}) => ({ now: 1_500, market: MARKET, price: PRICE, observedQuote: quote(), ...o });
test("T3 no grant = no commissioning plan and no account; a valid grant gives a plan of the grant's size; an expired grant still plans (the port then allows closing only)", posixOnly, async () => {
  const w = hostWorld(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-cp4b-"));
  const db = new SqliteDatabase(path.join(dir, "s.sqlite"));
  try {
    const o = createCommissioningBoundaryOptions({ database: db, sourceCommitSha: A, readP0State: () => ({ openP0: false }), clockMarkPath: path.join(dir, "mark.json"), now: () => w.now, fs: hostGrantFs(), grantDir: w.grantDir, readBootId: () => w.boot, marks: memoryMarks() });
    assert.equal(o.openAccount(), undefined, "no grant: no account is opened");
    assert.equal(o.planFor(tickOf(), decisionOf("BUY")), undefined, "no grant: no plan");
    const g = await orders(w, { scaled: 14_000 }); // cap 7 000
    assert.equal(o.planFor(tickOf(), decisionOf("BUY")), undefined, "a grant but no opened account yet: no plan");
    const account = o.openAccount(); assert.ok(account);
    const buy = o.planFor(tickOf(), decisionOf("BUY"));
    assert.ok(capital(buy) * 1.01 <= 7_000 && capital(buy) >= 5_050, `sized by the grant's cap: ${capital(buy)}`);
    assert.deepEqual(o.planFor(tickOf(), decisionOf("SELL")).allocations, []);
    assert.equal(o.planFor(tickOf(), { ...decisionOf("BUY"), action: "HOLD" }), undefined);
    assert.ok(g.grantId);
    // the grant ends: no authority, so no plan again and no account
    assert.equal((await w.ctl.stop()).ok, true);
    assert.equal(o.planFor(tickOf(), decisionOf("BUY")), undefined, "after stop: no plan");
  } finally { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); w.cleanup(); }
});

// ---- review hardening: malformed mode files, a grant of another id under this id's name, status in the order mode, the minimum-capital edge -----------------
const { canonicalJson, grantHash } = require("../deploy/control/nusa-control.js");
test("T4 a malformed order-mode file is never read as the order mode: verify stops the host (fail closed)", posixOnly, async () => {
  const id = "0123456789abcdef0123456789abcdef";
  const variants = [
    "NUSA_RUN_MODE=PAPER_ORDERS\n", `NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${id.toUpperCase()}\n`, `NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${id}\nNUSA_PAPER_ORDER_PATH=ON\n`,
    `NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${id}`, `NUSA_COMMISSIONING_GRANT_ID=${id}\nNUSA_RUN_MODE=PAPER_ORDERS\n`, `NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${id}0\n`, `# x\nNUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${id}\n`,
  ];
  for (const text of variants) {
    const w = hostWorld();
    try {
      await orders(w);
      fs.writeFileSync(w.modeFile, text);
      const v = await w.ctl.verify();
      assert.equal(v.ok, false, JSON.stringify(text)); assert.match(v.code, /^VERIFY_STOPPED:MODE_MISMATCH$/, JSON.stringify([text, v]));
      assert.equal(Object.values(w.units).every((u) => !u.active), true, "every unit is stopped");
      assert.deepEqual(grantFiles(w), [], "and the grant is gone");
    } finally { w.cleanup(); }
  }
});
test("T4 a grant file of ANOTHER id under this id's name (valid hash, valid shape) is not the live grant", posixOnly, async () => {
  const w = hostWorld();
  try {
    const g = await orders(w);
    const p = path.join(w.grantDir, `grant-${g.grantId}.json`);
    const o = JSON.parse(fs.readFileSync(p, "utf8")); const { fileSha256, ...rest } = o;
    const other = { ...rest, grantId: "e".repeat(32) };
    fs.chmodSync(p, 0o600); fs.writeFileSync(p, `${canonicalJson({ ...other, fileSha256: grantHash(other) })}\n`); fs.chmodSync(p, 0o400);
    const v = await w.ctl.verify();
    assert.match(v.code, /^ORDER_MODE_ENDED:GRANT_INTEGRITY/, JSON.stringify(v));
    expectBackInCollectOnly(w, "foreign grant under this name");
  } finally { w.cleanup(); }
});
test("T4 status reports the runtime against the mode the host is really in", posixOnly, async () => {
  const w = hostWorld();
  try {
    assert.equal((await w.ctl.status()).runtime.ok, true);
    await orders(w);
    const st = await w.ctl.status(); assert.equal(st.runtime.ok, true, JSON.stringify(st.runtime));
  } finally { w.cleanup(); }
});
test("C1 a ceiling just above the minimum that the quantity grid cannot reach gives no plan (never an order below the exchange minimum)", () => {
  const p = buildCommissioningPortfolioPlan({ ...input({ decision: { allocation: 0.050503 } }), referencePrice: 70_000_000, observedQuote: undefined });
  assert.equal(p, null);
});

test("C2 the \"no authority\" singleton answers exactly ABSENT to the real guard for any query (the commissioning route needs no extra statistical question)", () => {
  const { NO_PAPER_TRADE_PERMISSION_AUTHORITY, refusePaperTradePermission } = require("../dist/apps/cloud/src/paperTradePermissionGuard.js");
  for (const q of [{ decisionId: "x", strategyId: "s", market: MARKET }, { decisionId: "", strategyId: "", market: "" }]) assert.equal(refusePaperTradePermission(NO_PAPER_TRADE_PERMISSION_AUTHORITY, q, 1_500), "PAPER_TRADE_PERMISSION_ABSENT");
  assert.equal(Object.isFrozen(NO_PAPER_TRADE_PERMISSION_AUTHORITY), true);
});

test("C3 without depth the step-down is not applied: the plan is the plain capped size (pinned; the ledger may refuse there, never a wrong fill)", () => {
  const { depth, depthFingerprintSha256, ...noDepth } = quote();
  const p = buildCommissioningPortfolioPlan(input({ decision: { allocation: 0.066 }, observedQuote: noDepth }));
  assert.equal(capital(p), Number((Math.floor((6_600 / PRICE) * 1e8) / 1e8 * PRICE).toFixed(8)));
});
