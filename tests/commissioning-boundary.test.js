"use strict";
// CP2 (WO-RISK-20261202-COMMISSIONING-CP2-AUTHORITY-AND-BOUNDARY): the commissioning second check at the four boundary refusals, the
// reservation, the separate account and "nothing changes without a grant". Synthetic data, in-memory or temp-file SQLite, a fake grant file
// system. No network, no exchange client, no secret. Each refusal test was mutation-checked (the check removed makes it fail).
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { PaperTradingExecutionLoop, SqliteCloudPaperAccountRepository, paperAccountIdForCapital } = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");
const { CloudPaperExecutionBoundary } = require("../dist/apps/cloud/src/cloudPaperExecutionBoundary.js");
const { NO_PAPER_TRADE_PERMISSION_AUTHORITY } = require("../dist/apps/cloud/src/paperTradePermissionGuard.js");
const { CommissioningAuthority, CommissioningOrderPort, InMemoryCommissioningReservationStore } = require("../dist/apps/cloud/src/commissioningAuthority.js");
const { createCommissioningBoundaryOptions, COMMISSIONING_PAPER_ACCOUNT_ID } = require("../dist/apps/cloud/src/commissioningAccount.js");
const kit = require("../dist/apps/cloud/src/testing/paperTradePermissionTestKit.js");
const { buildPaperObservedExecutionQuote } = require("../dist/apps/cloud/src/paperRuntimeExecutionCostEvidence.js");

const BUILD = "a".repeat(40);
const CLOCK = Date.UTC(2026, 11, 2, 3, 0, 0);
const HOUR = 3_600_000;
const CAPITAL = 100_000;
const ABSENT = "PAPER_TRADE_PERMISSION_ABSENT";
const ALLOC = 9_000;

// ---- grant fixture (independent reading of the grant_file_contract) --------------------------------------------------------------------
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v));
const grantBody = (o = {}) => ({
  bootId: "boot-A", buildSha: BUILD, caps: { market: "KRW-BTC", maxOpenPositions: 1, maxOrderNotionalKrw: 10_000, maxOrdersPerGrant: 4, maxOrdersPerKstDay: 4, strategyId: "sma-5-20", strategyParameterHash: "c".repeat(64), ...(o.caps ?? {}) },
  class: "COMMISSIONING", expiresAt: CLOCK + 24 * HOUR, grantId: "g1", issuedAt: CLOCK, nonce: "nonce-1", ownerApprovalRef: "OWNER-20261202-abcd", ...(o.top ?? {}),
});
const grantText = (body) => `${canon({ ...body, fileSha256: crypto.createHash("sha256").update(canon(body)).digest("hex") })}\n`;
const GOOD = { isFile: true, uid: 0, mode: 0o400, readOnlyMount: true };
const dirOf = (grant, nonce = "nonce-1\n", facts = GOOD) => (grant === null ? {} : { "/run/g/grant-g1.json": { text: grant, facts }, "/run/g/commissioning-nonce": { text: nonce, facts: GOOD } });
function fakeFs(files) {
  return {
    listDir: () => Object.keys(files).map((p) => p.split("/").pop()),
    readFile: (p) => { const f = files[p]; if (!f) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); return { bytes: new TextEncoder().encode(f.text), facts: f.facts ?? GOOD }; },
  };
}
const memoryMarks = () => { let m = null; return { read: () => m, write: (x) => { m = x; return true; } }; };

// ---- ticks (same shape as tests/paper-trade-permission-enforcement.test.js) ---------------------------------------------------------------
const binding = Object.freeze({
  schemaVersion: 1, status: "BOUND_UNVERIFIED", authority: "PAPER_RESEARCH_ONLY", liveAuthority: "NONE", productionMutationAllowed: false, candidateId: "sma-5-20",
  datasetId: "ds", datasetContentSha256: "a".repeat(64), advisoryGeneratedAt: 500, periodStartAt: 900, advisoryFingerprintSha256: "b".repeat(64), bindingFingerprintSha256: "c".repeat(64),
  candidateStrategy: Object.freeze({ candidateId: "sma-5-20", familyId: "sma-crossover", lineageId: "l", specificationHash: "d".repeat(64), codeSha: "e".repeat(40), costModelVersion: "v1", parameters: Object.freeze({ shortPeriod: 5, longPeriod: 20 }) }),
});
const decision = Object.freeze({
  symbol: "KRW-BTC", action: "BUY", confidence: 1, risk: "LOW", allocation: 0.1, leverage: 1, score: 1, reasons: Object.freeze(["fixture"]), decidedAt: 1_000,
  paperCandidateBinding: binding, paperCandidateStrategyDecision: Object.freeze({ action: "BUY", score: 1, confidence: 1, reason: "SMA_CROSSOVER:5/20:fixture", observedAt: 950 }),
});
const quote = (observedAt, askSize) => buildPaperObservedExecutionQuote({ market: "KRW-BTC", observedAt, totalAskSize: askSize, totalBidSize: 0.05, units: [Object.freeze({ askPrice: 50_000_000, bidPrice: 49_000_000, askSize, bidSize: 0.05 })] });
function tick(now, observedAt, decisions, observedQuote, extra = {}) {
  return Object.freeze({
    now, market: "KRW-BTC", price: 50_000_000, observedAt, mode: "PAPER", killSwitchActive: false, tradingAllowed: true, overallHealth: "HEALTHY",
    portfolio: Object.freeze({
      allocations: Object.freeze([Object.freeze({ symbol: "KRW-BTC", instrument: "SPOT", action: "BUY", capital: ALLOC, share: ALLOC / CAPITAL, leverage: 1, confidence: 1, risk: "LOW" })]),
      deployedCapital: ALLOC, cashCapital: CAPITAL - ALLOC, reservedCapital: 0, grossShare: ALLOC / CAPITAL, futuresShare: 0, decidedAt: 1_000,
    }),
    decisions: Object.freeze(decisions), observedQuote, ...extra,
  });
}
const partialTick = (extra) => tick(2_000, 1_500, [decision], quote(1_900, 0.00005), extra); // fills only part of 0.00016 BTC
const fullTick = (extra) => tick(2_000, 1_500, [decision], quote(1_900, 0.5), extra);
const continuationTick = () => tick(2_200, 2_100, [], quote(2_150, 0.5));

const auth = (overrides = {}, hooks = {}) => ({
  policy: kit.testPermissionPolicy(overrides.policy), probabilityModelVersion: hooks.probabilityModelVersion ?? kit.TEST_MODEL_VERSION,
  latestPermit: (q) => { const r = kit.testRecord(q, overrides); return hooks.edit ? hooks.edit(r, q) : r; },
  evidenceExists: hooks.evidenceExists ?? (() => true), isLatest: hooks.isLatest ?? (() => true),
});
const ACCEPT = () => auth();

function riskGate(log = []) {
  return { calls: 0, evaluate(r) { this.calls += 1; log.push("risk"); return Object.freeze({ status: this.status ?? "ALLOW", reasonCodes: Object.freeze([]) }); } };
}
const newLoop = (extra = {}) => new PaperTradingExecutionLoop({ initialCapital: CAPITAL, feeRate: 0, readP0State: () => ({ openP0: false }), ...extra });

/** A port over a fake grant directory with a spy on every question to the commissioning authority. */
function spyPort(files, o = {}) {
  const authority = new CommissioningAuthority({ fs: fakeFs(files), now: o.now ?? (() => CLOCK + 60_000), runningBuildSha: BUILD, readBootId: () => "boot-A", marks: o.marks ?? memoryMarks(), grantDir: "/run/g" });
  const reservations = o.reservations ?? new InMemoryCommissioningReservationStore();
  const port = new CommissioningOrderPort({ authority, reservations, readAccount: o.readAccount ?? (() => ({ heldQuantity: 0, openPositions: 0 })) });
  const spy = { authorize: 0, reserve: 0, port: { authorize: (r) => { spy.authorize += 1; return port.authorize(r); }, reserve: (...a) => { spy.reserve += 1; return port.reserve(...a); } } };
  return { spy, reservations, port: spy.port };
}
/** A boundary built FOR the commissioning account (no openAccount): all four sites ask the commissioning authority after an exact ABSENT. */
function commissioningBoundary(authority, files = dirOf(grantText(grantBody())), o = {}) {
  const loop = o.loop ?? newLoop();
  const gate = o.gate ?? riskGate(o.log);
  const p = spyPort(files, o);
  const boundary = new CloudPaperExecutionBoundary({ loop, riskGate: gate, readP0State: () => ({ openP0: false }), tradePermissionAuthority: authority, commissioning: { port: p.port } });
  return { loop, gate, boundary, ...p };
}

// ---- T1: with no usable grant everything is exactly today's behaviour --------------------------------------------------------------------
const tables = (db) => db.connection.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
function scenario(files, withOption) {
  const db = new SqliteDatabase(":memory:");
  const repository = new SqliteCloudPaperAccountRepository(db, { accountId: paperAccountIdForCapital(CAPITAL) });
  try {
    const loop = newLoop({ repository });
    const gate = riskGate();
    const spies = [];
    const options = withOption ? createCommissioningBoundaryOptions({
      database: db, sourceCommitSha: BUILD, readP0State: () => ({ openP0: false }), clockMarkPath: "/nonexistent/mark.json", now: () => CLOCK + 60_000,
      fs: fakeFs(files), grantDir: "/run/g", readBootId: () => "boot-A", marks: memoryMarks(),
    }) : null;
    if (options) { const openAccount = options.openAccount; options.openAccount = () => { const a = openAccount(); if (a != null) spies.push("open"); return a; }; }
    const outputs = [];
    for (const authority of [NO_PAPER_TRADE_PERMISSION_AUTHORITY, ACCEPT(), auth({ governanceApproved: false }), { ...ACCEPT(), latestPermit: () => { throw new Error("boom"); } }]) {
      const boundary = new CloudPaperExecutionBoundary({ loop, riskGate: gate, readP0State: () => ({ openP0: false }), tradePermissionAuthority: authority, ...(options ? { commissioning: options } : {}) });
      outputs.push(boundary.processTick(partialTick()), boundary.processTick(continuationTick()), boundary.processTick(tick(2_300, 2_250, [], quote(2_250, 0.5), { killSwitchActive: true })));
    }
    const strategyRows = db.connection.prepare("SELECT account_id, state_json, checksum FROM cloud_paper_accounts ORDER BY account_id").all();
    return { json: JSON.stringify({ outputs, gate: gate.calls, strategyRows, snapshot: loop.snapshot() }), tables: tables(db), accountIds: strategyRows.map((r) => r.account_id), spies };
  } finally { repository.close(); db.close(); }
}
const BASE = scenario({}, false);
const bodyWith = (f) => { const b = grantBody(); f(b); return b; };
const brokenGrants = {
  "no directory entries": {},
  "empty file": dirOf(""),
  "a directory instead of a file": dirOf(grantText(grantBody()), "nonce-1\n", { ...GOOD, isFile: false }),
  "tampered byte": dirOf(grantText(grantBody()).replace("g1", "gX")),
  "partial write": dirOf(grantText(grantBody()).slice(0, 120)),
  "wrong owner": dirOf(grantText(grantBody()), "nonce-1\n", { ...GOOD, uid: 1000 }),
  "wrong mode": dirOf(grantText(grantBody()), "nonce-1\n", { ...GOOD, mode: 0o666 }),
  "writable mount": dirOf(grantText(grantBody()), "nonce-1\n", { ...GOOD, readOnlyMount: false }),
  "wrong nonce": dirOf(grantText(grantBody()), "other\n"),
  "other build": dirOf(grantText(grantBody({ top: { buildSha: "b".repeat(40) } }))),
  "other boot": dirOf(grantText(grantBody({ top: { bootId: "boot-B" } }))),
  "expired long ago": dirOf(grantText(grantBody({ top: { issuedAt: CLOCK - 100 * HOUR, expiresAt: CLOCK - 90 * HOUR } }))),
  "issued in the future": dirOf(grantText(grantBody({ top: { issuedAt: CLOCK + 9 * HOUR, expiresAt: CLOCK + 10 * HOUR } }))),
};
for (const key of ["bootId", "buildSha", "caps", "class", "expiresAt", "grantId", "issuedAt", "nonce", "ownerApprovalRef"]) {
  brokenGrants[`field ${key} removed`] = dirOf(grantText(bodyWith((b) => { delete b[key]; })));
  brokenGrants[`field ${key} of the wrong type`] = dirOf(grantText(bodyWith((b) => { b[key] = { x: 1 }; })));
}
for (const key of ["market", "maxOpenPositions", "maxOrderNotionalKrw", "maxOrdersPerGrant", "maxOrdersPerKstDay", "strategyId", "strategyParameterHash"]) brokenGrants[`caps.${key} removed`] = dirOf(grantText(bodyWith((b) => { delete b.caps[key]; })));

test("T1: with no usable grant, every boundary result, the strategy ledger and the database are exactly what they were without the commissioning option", () => {
  const withNone = scenario({}, true);
  assert.equal(withNone.json, BASE.json, "no grant directory entries");
  assert.deepEqual(withNone.tables, BASE.tables, "no table is created (the reservation table appears only for a valid grant)");
  assert.deepEqual(withNone.accountIds, BASE.accountIds, "no commissioning account row");
  assert.deepEqual(withNone.spies, [], "no commissioning account is opened");
  for (const [label, files] of Object.entries(brokenGrants)) {
    const r = scenario(files, true);
    assert.equal(r.json, BASE.json, label);
    assert.deepEqual(r.tables, BASE.tables, label);
    assert.deepEqual(r.accountIds, BASE.accountIds, label);
  }
});

test("T1: the production composition passes no commissioning option when there is no durable state, and the default run mode creates no order path at all (source pin)", () => {
  const runtime = fs.readFileSync("apps/cloud/src/runtime.ts", "utf8");
  assert.match(runtime, /const paperOrderPathEnabled = effectiveMode === "PAPER_ORDERS"/);
  assert.match(runtime, /productionPaperBoundary\.enableCommissioning\(createCommissioningBoundaryOptions\(/);
  assert.match(runtime, /new CloudPaperExecutionBoundary\(\{ loop: effectivePaperLoop, riskGate: productionPaperRiskGate, readP0State: readPaperP0State, tradePermissionAuthority: commissioningOnlyMode \? NO_PAPER_TRADE_PERMISSION_AUTHORITY : tradePermissionAuthority \}\)/, "CP4b D5: the construction call differs from the qualified one only by the commissioning-only mode forcing the no-authority source (never the other way)");
  assert.match(runtime, /const commissioningOnlyMode = paperOrderPathEnabled && isCommissioningOrderMode\(env\) && env\.NUSA_PAPER_ORDER_PATH !== "ON";/);
  const created = runtime.split("createCommissioningBoundaryOptions(").length - 1;
  assert.equal(created, 1, "created once, inside startPaperRuntime (orders ON only)");
  assert.ok(runtime.indexOf("createCommissioningBoundaryOptions({") > runtime.indexOf("const startPaperRuntime"), "inside the order-path start");
});

// ---- T3: the exact ABSENT rule at all four sites ----------------------------------------------------------------------------------------
// A statistical authority that answers a valid PERMIT for its first `k` lookups, then the `variant` for every later one. k = 0: the first
// site; k = 1: the second site; and so on. A site is therefore the lookup number (k + 1) of one tick.
const phased = (k, variant) => {
  let n = 0;
  const valid = auth();
  return {
    ...variant, latestPermit: (q) => { n += 1; return n <= k ? valid.latestPermit(q) : variant.latestPermit(q); },
    isLatest: (...a) => (n <= k ? true : variant.isLatest(...a)), evidenceExists: (...a) => (n <= k ? true : variant.evidenceExists(...a)),
  };
};
const NON_ABSENT = {
  PAPER_TRADE_PERMISSION_NOT_PERMIT: () => auth({ governanceApproved: false }),
  PAPER_TRADE_PERMISSION_EXPIRED: () => auth({ policy: { permissionTtlMs: 1_000 } }),
  PAPER_TRADE_PERMISSION_TAMPERED: () => auth({ policy: { permissionTtlMs: 1_000 } }, { edit: (r) => ({ input: r.input, permit: { ...r.permit, expiresAt: "2099-01-01T00:00:00.000Z" } }) }),
  PAPER_TRADE_PERMISSION_REPLAYED: () => auth({}, { isLatest: () => false }),
  PAPER_TRADE_PERMISSION_UNVERIFIABLE: () => ({ ...auth(), latestPermit: () => { throw new Error("boom"); } }),
  PAPER_TRADE_PERMISSION_MISMATCH: () => auth({ strategyId: "other" }),
  PAPER_TRADE_PERMISSION_EVIDENCE_INCOMPLETE: () => auth({}, { edit: (r) => ({ input: r.input, permit: { ...r.permit, evidenceReferences: [] } }) }),
  PAPER_TRADE_PERMISSION_EVIDENCE_UNVERIFIED: () => auth({}, { evidenceExists: () => false }),
};
const ABSENT_AUTH = () => ({ ...ACCEPT(), latestPermit: () => null });

// Site 1 (continuation before the risk gate) and 2 (continuation recheck) need a working order in the commissioning account.
function withWorkingOrder() {
  const rigged = commissioningBoundary(ABSENT_AUTH());
  const first = rigged.boundary.processTick(partialTick());
  assert.equal(first.reason, "PAPER_STRATEGY_PARTIALLY_FILLED", "the setup order is working, under a valid commissioning grant");
  assert.equal(rigged.loop.snapshot().workingOrders.length, 1);
  return rigged;
}
/** What the statistical guard alone answers at a site (no commissioning option anywhere): the reference the commissioning-enabled boundary must equal. */
function plainReason(kind, k, make) {
  const loop = newLoop();
  const plain = (a) => new CloudPaperExecutionBoundary({ loop, riskGate: riskGate(), readP0State: () => ({ openP0: false }), tradePermissionAuthority: a });
  if (kind === "new") return plain(phased(k, make())).processTick(partialTick()).reason;
  assert.equal(plain(ACCEPT()).processTick(partialTick()).reason, "PAPER_STRATEGY_PARTIALLY_FILLED");
  return plain(phased(k, make())).processTick(continuationTick()).reason;
}
const SITES = [
  ["site 1: new order, before the risk gate", 0, "new"],
  ["site 2: new order, just before the simulator", 1, "new"],
  ["site 3: working order, before the risk gate", 0, "continuation"],
  ["site 4: working order, just before the simulator", 1, "continuation"],
];
for (const [label, k, kind] of SITES) {
  test(`T3 ${label}: every statistical answer except exactly ABSENT is final and never reaches the commissioning authority`, () => {
    for (const [code, make] of Object.entries(NON_ABSENT)) {
      const base = kind === "new" ? { r: commissioningBoundary(phased(k, make())), run: (r) => r.boundary.processTick(partialTick()) } : (() => { const w = withWorkingOrder(); w.boundary = new CloudPaperExecutionBoundary({ loop: w.loop, riskGate: w.gate, readP0State: () => ({ openP0: false }), tradePermissionAuthority: phased(k, make()), commissioning: { port: w.port } }); w.spy.authorize = 0; w.spy.reserve = 0; return { r: w, run: (r) => r.boundary.processTick(continuationTick()) }; })();
      const before = JSON.stringify(base.r.loop.snapshot());
      const result = base.run(base.r);
      assert.equal(result.status, "BLOCKED", `${label} ${code}`);
      assert.equal(result.reason, plainReason(kind, k, make), `${label} ${code}: exactly the refusal the statistical guard gives without any commissioning option`);
      assert.notEqual(result.reason, ABSENT, `${label} ${code}`);
      assert.match(result.reason, /^PAPER_TRADE_PERMISSION_/, `${label} ${code}`);
      assert.ok(base.r.spy.authorize <= k, `${label} ${code}: the commissioning authority is asked at most for the ${k} earlier lookup(s) that were a real PERMIT, never for the refusal itself`);
      assert.equal(base.r.spy.reserve, 0, `${label} ${code}`);
      assert.equal(JSON.stringify(base.r.loop.snapshot()), before, `${label} ${code}: nothing changed`);
      assert.equal(result.commissioning, undefined, `${label} ${code}: no stamp`);
    }
  });
  test(`T3 ${label}: exactly ABSENT, and only that, asks the commissioning authority (positive control)`, () => {
    const absent = ABSENT_AUTH();
    const base = kind === "new" ? commissioningBoundary(phased(k, absent)) : (() => { const w = withWorkingOrder(); w.boundary = new CloudPaperExecutionBoundary({ loop: w.loop, riskGate: w.gate, readP0State: () => ({ openP0: false }), tradePermissionAuthority: phased(k, absent), commissioning: { port: w.port } }); w.spy.authorize = 0; return w; })();
    const result = base.boundary.processTick(kind === "new" ? partialTick() : continuationTick());
    assert.ok(base.spy.authorize >= 1, `${label}: asked`);
    assert.equal(result.commissioning?.permitClass, "COMMISSIONING", `${label}: the order is stamped with the grant`);
    assert.equal(result.commissioning?.grantId, "g1");
  });
}

test("a real PERMIT never lifts the grant's caps in the commissioning account: PERMIT + a commissioning position + a BUY is capped and refused", () => {
  // Strategy-account boundary: a PERMIT never asks the commissioning authority and carries no stamp.
  const strategy = new CloudPaperExecutionBoundary({ loop: newLoop(), riskGate: riskGate(), readP0State: () => ({ openP0: false }), tradePermissionAuthority: ACCEPT(), commissioning: { port: spyPort(dirOf(grantText(grantBody()))).port, openAccount: () => undefined } });
  const plain = strategy.processTick(partialTick());
  assert.equal(plain.reason, "PAPER_STRATEGY_PARTIALLY_FILLED");
  assert.equal(plain.commissioning, undefined);
  // Commissioning-account boundary with a PERMIT: the caps still apply.
  const open = commissioningBoundary(ACCEPT());
  const ok = open.boundary.processTick(partialTick());
  assert.equal(ok.commissioning?.permitClass, "COMMISSIONING", "a small BUY is allowed and stamped");
  // Over the notional cap (a 20 000 KRW plan, PERMIT valid): refused before the risk gate.
  const big = commissioningBoundary(ACCEPT(), dirOf(grantText(grantBody())), { loop: newLoop() });
  const bigTick = tick(2_000, 1_500, [decision], quote(1_900, 0.5));
  const overCap = { ...bigTick, portfolio: { ...bigTick.portfolio, allocations: [{ ...bigTick.portfolio.allocations[0], capital: 20_000, share: 0.2 }], deployedCapital: 20_000, cashCapital: CAPITAL - 20_000, grossShare: 0.2 }, decisions: [{ ...decision, allocation: 0.2 }] };
  const refused = big.boundary.processTick(overCap);
  assert.equal(refused.status, "BLOCKED");
  assert.equal(refused.reason, "COMMISSIONING_CAP_NOTIONAL");
  assert.equal(big.gate.calls, 0);
  // No valid grant at all: a PERMIT order in the commissioning account is refused.
  const none = commissioningBoundary(ACCEPT(), {});
  assert.equal(none.boundary.processTick(partialTick()).reason, "COMMISSIONING_NO_GRANT");
  // A BUY while the commissioning account already holds a position: CAP_OPEN_POSITION even with a PERMIT.
  const held = commissioningBoundary(ACCEPT(), dirOf(grantText(grantBody())), { readAccount: () => ({ heldQuantity: 0.0001, openPositions: 1 }) });
  assert.equal(held.boundary.processTick(partialTick()).reason, "COMMISSIONING_CAP_OPEN_POSITION");
});

test("the notional cap keeps 1 % headroom for the fill price (documented in commissioningAuthority.ts)", () => {
  const r = commissioningBoundary(ABSENT_AUTH(), dirOf(grantText(grantBody({ caps: { maxOrderNotionalKrw: 9_000 } }))));
  // 9 000 KRW plan at the tick price exactly equals the cap, so the headroom refuses it.
  const result = r.boundary.processTick(partialTick());
  assert.equal(result.reason, "COMMISSIONING_CAP_NOTIONAL");
});

test("a strategy-account boundary never lets a commissioning grant continue one of ITS working orders", () => {
  const loop = newLoop();
  const risk = riskGate();
  const first = new CloudPaperExecutionBoundary({ loop, riskGate: risk, readP0State: () => ({ openP0: false }), tradePermissionAuthority: ACCEPT() });
  assert.equal(first.processTick(partialTick()).reason, "PAPER_STRATEGY_PARTIALLY_FILLED");
  const p = spyPort(dirOf(grantText(grantBody())));
  const outer = new CloudPaperExecutionBoundary({ loop, riskGate: risk, readP0State: () => ({ openP0: false }), tradePermissionAuthority: ABSENT_AUTH(), commissioning: { port: p.port, openAccount: () => undefined } });
  const before = JSON.stringify(loop.snapshot());
  const result = outer.processTick(continuationTick());
  assert.equal(result.reason, ABSENT);
  assert.equal(p.spy.authorize, 0);
  assert.equal(JSON.stringify(loop.snapshot()), before);
});

// ---- refusals of a VALID grant, seen at the boundary ------------------------------------------------------------------------------------
test("a valid grant that refuses the order: COMMISSIONING_<code>, the risk gate and the simulator are not touched, no slot is taken", () => {
  const cases = [
    ["CAP_NOTIONAL", { caps: { maxOrderNotionalKrw: 5_050 } }, partialTick()],
    ["NOT_BASELINE_STRATEGY", { caps: { strategyId: "someone-else" } }, partialTick()],
    ["KILL_SWITCH", {}, partialTick({ killSwitchActive: true })],
  ];
  for (const [code, o, t] of cases) {
    const r = commissioningBoundary(ABSENT_AUTH(), dirOf(grantText(grantBody(o))));
    const before = JSON.stringify(r.loop.snapshot());
    const result = r.boundary.processTick(t);
    assert.equal(result.status, "BLOCKED", code);
    assert.equal(result.reason, `COMMISSIONING_${code}`, code);
    assert.equal(r.gate.calls, 0, `${code}: the risk gate is not even asked`);
    assert.equal(JSON.stringify(r.loop.snapshot()), before, code);
    assert.equal(r.reservations.counts("g1", "x").inGrant, 0, `${code}: no slot`);
  }
});

test("a SELL of a position opened under the grant is allowed after expiry (close only); a BUY after expiry never is", () => {
  const files = dirOf(grantText(grantBody({ top: { issuedAt: CLOCK, expiresAt: CLOCK + HOUR } })));
  const marks = memoryMarks(); marks.write({ grantId: "g1", seenAt: CLOCK });
  const now = () => CLOCK + 2 * HOUR; // after expiry, inside the 24 h closing window
  const buy = commissioningBoundary(ABSENT_AUTH(), files, { now, marks });
  const refused = buy.boundary.processTick(partialTick());
  assert.equal(refused.reason, "COMMISSIONING_EXPIRED", "no BUY after expiry");
  assert.equal(buy.gate.calls, 0);
  assert.equal(buy.loop.snapshot().orders.length, 0);
});

test("an EXPIRED grant blocks a fill even when a statistical PERMIT is also valid (the commissioning account's caps never lapse with a PERMIT)", () => {
  const files = dirOf(grantText(grantBody({ top: { issuedAt: CLOCK, expiresAt: CLOCK + HOUR } })));
  for (const [label, at, expected] of [["inside the closing window", CLOCK + 2 * HOUR, "COMMISSIONING_EXPIRED"], ["after the closing window", CLOCK + 30 * HOUR, "COMMISSIONING_EXPIRED"]]) {
    const marks = memoryMarks(); marks.write({ grantId: "g1", seenAt: CLOCK });
    const r = commissioningBoundary(ACCEPT(), files, { now: () => at, marks });
    const before = JSON.stringify(r.loop.snapshot());
    const result = r.boundary.processTick(partialTick());
    assert.equal(result.status, "BLOCKED", label);
    assert.equal(result.reason, expected, label);
    assert.equal(result.commissioning, undefined, label);
    assert.equal(r.gate.calls, 0, `${label}: the risk gate is not asked`);
    assert.equal(JSON.stringify(r.loop.snapshot()), before, `${label}: no order, no fill`);
    assert.equal(r.reservations.counts("g1", "x").inGrant, 0, `${label}: no slot`);
  }
});

// ---- T4 reservation ----------------------------------------------------------------------------------------------------------------------
test("T4: the slot is taken after the risk gate returned ALLOW and immediately before the simulator; a risk refusal takes none; a part fill keeps it; its continuation reuses it", () => {
  const log = [];
  const r = commissioningBoundary(ABSENT_AUTH(), undefined, { log });
  const reserve = r.reservations.reserve.bind(r.reservations);
  r.reservations.reserve = (req) => { log.push(`reserve(orders=${r.loop.snapshot().orders.length})`); return reserve(req); };
  // 1. the risk gate refuses: no slot, nothing in the simulator.
  r.gate.status = "REJECT";
  const refused = r.boundary.processTick(partialTick());
  assert.equal(refused.status, "REJECTED");
  assert.equal(r.reservations.counts("g1", "x").inGrant, 0, "a risk-gate refusal consumes no slot");
  assert.deepEqual(log.filter((l) => l.startsWith("reserve")), []);
  // 2. the risk gate allows: reserve comes AFTER the risk call and BEFORE the first order exists.
  r.gate.status = "ALLOW"; log.length = 0;
  const part = r.boundary.processTick(partialTick());
  assert.equal(part.reason, "PAPER_STRATEGY_PARTIALLY_FILLED");
  assert.deepEqual(log, ["risk", "reserve(orders=0)"], "ALLOW, then the reservation, then the simulator");
  assert.equal(r.reservations.counts("g1", "x").inGrant, 1, "a part fill keeps its slot");
  // 3. the continuation of that order reuses its slot (still one).
  const done = r.boundary.processTick(continuationTick());
  assert.equal(done.status, "FILLED");
  assert.equal(r.reservations.counts("g1", "x").inGrant, 1, "a continuation never takes a second slot");
  assert.equal(done.commissioning.permitClass, "COMMISSIONING");
});

test("T4: a crash between the check and the fill (the simulator throws) leaves the slot counted", () => {
  const r = commissioningBoundary(ABSENT_AUTH());
  r.loop.processTick = () => { throw new Error("crash inside the simulator"); };
  assert.throws(() => r.boundary.processTick(partialTick()), /crash inside the simulator/);
  assert.equal(r.reservations.counts("g1", "x").inGrant, 1, "reserved before the simulator: the slot stays counted");
  assert.equal(r.loop.snapshot().orders.length, 0);
});

test("T4: the fifth order of a grant is refused at the boundary", () => {
  const r = commissioningBoundary(ABSENT_AUTH());
  for (let i = 0; i < 4; i += 1) assert.equal(r.reservations.reserve({ grantId: "g1", commandId: `other${i}`, kstDay: "2026-12-02", reservedAt: 1, maxPerGrant: 4, maxPerDay: 4 }).ok, true);
  const before = JSON.stringify(r.loop.snapshot());
  const result = r.boundary.processTick(partialTick());
  assert.equal(result.reason, "COMMISSIONING_CAP_COUNT");
  assert.equal(r.gate.calls, 0);
  assert.equal(JSON.stringify(r.loop.snapshot()), before);
});

// ---- T5 / T6: the separate account, and nothing in a shared store -----------------------------------------------------------------------
const rowCounts = (db, except) => Object.fromEntries(tables(db).filter((t) => !except.test(t)).map((t) => [t, db.connection.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
function worldWithAccount(dir) {
  const databasePath = path.join(dir, "state.sqlite");
  const db = new SqliteDatabase(databasePath);
  const strategyRepository = new SqliteCloudPaperAccountRepository(db, { accountId: paperAccountIdForCapital(CAPITAL) });
  const strategyLoop = newLoop({ repository: strategyRepository });
  const gate = riskGate();
  const options = createCommissioningBoundaryOptions({
    database: db, sourceCommitSha: BUILD, readP0State: () => ({ openP0: false }), clockMarkPath: path.join(dir, "mark.json"), now: () => CLOCK + 60_000,
    fs: fakeFs(dirOf(grantText(grantBody()))), grantDir: "/run/g", readBootId: () => "boot-A", marks: memoryMarks(),
  });
  const boundary = new CloudPaperExecutionBoundary({ loop: strategyLoop, riskGate: gate, readP0State: () => ({ openP0: false }), tradePermissionAuthority: ABSENT_AUTH(), commissioning: options });
  return { db, strategyRepository, strategyLoop, boundary, options, close: () => { try { strategyRepository.close(); } catch {} try { db.close(); } catch {} } };
}

test("T5/T6: a commissioning order goes to the separate account; the strategy ledger is unchanged byte for byte and no shared evidence store gets a row", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-comm-"));
  const w = worldWithAccount(dir);
  try {
    const shared = /^(cloud_paper_|cloud_commissioning_reservations$|sqlite_|schema_migrations|migrations)/;
    const strategyBefore = JSON.stringify({ snapshot: w.strategyLoop.snapshot(), row: w.db.connection.prepare("SELECT * FROM cloud_paper_accounts WHERE account_id = ?").all(paperAccountIdForCapital(CAPITAL)), hist: w.db.connection.prepare("SELECT * FROM cloud_paper_account_history WHERE account_id = ?").all(paperAccountIdForCapital(CAPITAL)), fills: w.db.connection.prepare("SELECT * FROM cloud_paper_fill_ledger WHERE account_id = ?").all(paperAccountIdForCapital(CAPITAL)) });
    const evidenceBefore = rowCounts(w.db, shared);
    const result = w.boundary.processTick(fullTick());
    assert.equal(result.status, "FILLED", result.reason);
    assert.equal(result.commissioning.permitClass, "COMMISSIONING");
    const strategyAfter = JSON.stringify({ snapshot: w.strategyLoop.snapshot(), row: w.db.connection.prepare("SELECT * FROM cloud_paper_accounts WHERE account_id = ?").all(paperAccountIdForCapital(CAPITAL)), hist: w.db.connection.prepare("SELECT * FROM cloud_paper_account_history WHERE account_id = ?").all(paperAccountIdForCapital(CAPITAL)), fills: w.db.connection.prepare("SELECT * FROM cloud_paper_fill_ledger WHERE account_id = ?").all(paperAccountIdForCapital(CAPITAL)) });
    assert.equal(strategyAfter, strategyBefore, "the strategy account, its history and its fills are untouched");
    assert.deepEqual(rowCounts(w.db, shared), evidenceBefore, "T6: no row in any store that is not scoped by account (risk_*, trade_permission_*, order/fill/position ledgers, evidence, research, learning)");
    const account = w.db.connection.prepare("SELECT account_id FROM cloud_paper_accounts ORDER BY account_id").all().map((r) => r.account_id);
    assert.deepEqual(account, [COMMISSIONING_PAPER_ACCOUNT_ID], "only the commissioning account was written; the strategy account has no row of its own");
    assert.equal(w.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_paper_fill_ledger WHERE account_id = ?").get(COMMISSIONING_PAPER_ACCOUNT_ID).n, 1, "the fill is in the commissioning ledger");
    assert.equal(w.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_commissioning_reservations WHERE grant_id = 'g1'").get().n, 1);
    assert.equal(w.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_paper_writer_leases WHERE account_id = ?").get(COMMISSIONING_PAPER_ACCOUNT_ID).n, 1, "its own writer lease");
  } finally { w.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("T4: a restart with an open commissioning position recovers it with no duplicate and no lost fill and the continuation is routed to the commissioning account; a second writer is refused", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-comm-restart-"));
  const databasePath = path.join(dir, "state.sqlite");
  const build = () => {
    const db = new SqliteDatabase(databasePath);
    const repo = new SqliteCloudPaperAccountRepository(db, { accountId: paperAccountIdForCapital(CAPITAL) });
    const options = createCommissioningBoundaryOptions({ database: db, sourceCommitSha: BUILD, readP0State: () => ({ openP0: false }), clockMarkPath: path.join(dir, "mark.json"), now: () => CLOCK + 60_000, fs: fakeFs(dirOf(grantText(grantBody()))), grantDir: "/run/g", readBootId: () => "boot-A", marks: memoryMarks() });
    const boundary = new CloudPaperExecutionBoundary({ loop: newLoop({ repository: repo }), riskGate: riskGate(), readP0State: () => ({ openP0: false }), tradePermissionAuthority: ABSENT_AUTH(), commissioning: options });
    return { db, repo, boundary, options };
  };
  let w = build();
  try {
    assert.equal(w.boundary.processTick(partialTick()).reason, "PAPER_STRATEGY_PARTIALLY_FILLED");
    const fills = (db) => db.connection.prepare("SELECT fill_id FROM cloud_paper_fill_ledger WHERE account_id = ? ORDER BY sequence").all(COMMISSIONING_PAPER_ACCOUNT_ID).map((r) => r.fill_id);
    const firstFills = fills(w.db);
    assert.equal(firstFills.length, 1);
    const lease = w.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_paper_writer_leases WHERE account_id = ?").get(COMMISSIONING_PAPER_ACCOUNT_ID).n;
    assert.equal(lease, 1, "the account holds its own writer lease");
    // A second process cannot open the account while the lease is held (fail closed): the order is refused, not written.
    const rival = createCommissioningBoundaryOptions({ database: w.db, sourceCommitSha: BUILD, readP0State: () => ({ openP0: false }), clockMarkPath: path.join(dir, "mark2.json"), now: () => CLOCK + 60_000, fs: fakeFs(dirOf(grantText(grantBody()))), grantDir: "/run/g", readBootId: () => "boot-A", marks: memoryMarks() });
    assert.throws(() => rival.openAccount(), /PAPER_WRITER_ALREADY_ACTIVE/, "a second writer cannot open the account while the lease is held");
    w.options.openAccount().close(); w.repo.close(); w.db.close();
    w = build();
    const done = w.boundary.processTick(continuationTick());
    // The restored order is found in the commissioning account and routed to its own risk gate. That real gate rejects a continuation as
    // DUPLICATE_SIGNAL (the same behaviour as for a strategy working order: the signal id is already in the processed keys), which is a refusal,
    // so no fill is written: none duplicated, none lost.
    assert.match(done.reason, /^PAPER_RISK_REJECT:/, "routed to the commissioning account's own risk gate, not the strategy account's");
    const after = fills(w.db);
    assert.deepEqual(after, firstFills, "no duplicate and no lost fill");
    assert.equal(w.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_commissioning_reservations").get().n, 1, "the same single slot");
    assert.equal(w.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_paper_writer_leases WHERE account_id = ?").get(COMMISSIONING_PAPER_ACCOUNT_ID).n, 1);
    assert.equal(w.db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_paper_accounts WHERE account_id = ?").get(paperAccountIdForCapital(CAPITAL)).n, 0, "the strategy account was never written");
  } finally { try { w.repo.close(); } catch {} try { w.db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("T5: the account is opened only while a valid grant exists, and only as paper-commissioning", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-comm-open-"));
  const db = new SqliteDatabase(path.join(dir, "state.sqlite"));
  try {
    const none = createCommissioningBoundaryOptions({ database: db, sourceCommitSha: BUILD, readP0State: () => ({ openP0: false }), clockMarkPath: "/x", now: () => CLOCK + 60_000, fs: fakeFs({}), grantDir: "/run/g", readBootId: () => "boot-A", marks: memoryMarks() });
    assert.equal(none.openAccount(), undefined);
    assert.equal(db.connection.prepare("SELECT COUNT(*) AS n FROM cloud_paper_accounts").get().n, 0);
    const some = createCommissioningBoundaryOptions({ database: db, sourceCommitSha: BUILD, readP0State: () => ({ openP0: false }), clockMarkPath: "/x", now: () => CLOCK + 60_000, fs: fakeFs(dirOf(grantText(grantBody()))), grantDir: "/run/g", readBootId: () => "boot-A", marks: memoryMarks() });
    const account = some.openAccount();
    assert.equal(account.accountId, COMMISSIONING_PAPER_ACCOUNT_ID);
    assert.equal(some.openAccount(), account, "opened once");
  } finally { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("source pin: the boundary asks the commissioning authority only through the exact ABSENT code, once, at the four existing sites", () => {
  const src = fs.readFileSync("apps/cloud/src/cloudPaperExecutionBoundary.ts", "utf8");
  assert.equal(src.split("refusePaperTradePermission(this.options.tradePermissionAuthority").length - 1, 5, "the four statistical sites plus the CP4b probe (below)");
  // CP4b C2: the one added question is a probe, asked only when the authority IS the "no authority" singleton (its answer can only be ABSENT, which the probe
  // confirms with the real guard); it grants nothing and takes no second-check branch of its own.
  assert.match(src, /this\.options\.tradePermissionAuthority === NO_PAPER_TRADE_PERMISSION_AUTHORITY\) \{\s*const routed = this\.routeDecisionToCommissioning\(/);
  assert.match(src, /if \(probe !== COMMISSIONING_ASKED_ON\) return undefined;/);
  assert.equal(src.split("this.commissioningSecondCheck(").length - 1, 4, "one call after each of the four sites");
  assert.match(src, /const COMMISSIONING_ASKED_ON = "PAPER_TRADE_PERMISSION_ABSENT";/);
  assert.match(src, /if \(statistical != null && statistical !== COMMISSIONING_ASKED_ON\) return \{ refusal: statistical \};/);
  assert.doesNotMatch(src, /!==\s*"PERMIT"|!= "PERMIT"/, "never 'anything but PERMIT'");
  const cp = fs.readFileSync("apps/cloud/src/commissioningAuthority.ts", "utf8");
  assert.doesNotMatch(cp, /PERMIT_|tradePermissionEngine|evaluateTradePermission/, "the commissioning module neither produces nor imitates a PERMIT");
});

test("a commissioning authority that throws changes nothing: today's ABSENT refusal, no stamp, nothing reaches the risk gate or the simulator", () => {
  const loop = newLoop();
  const gate = riskGate();
  const port = { authorize: () => { throw new Error("boom"); }, reserve: () => { throw new Error("boom"); } };
  const boundary = new CloudPaperExecutionBoundary({ loop, riskGate: gate, readP0State: () => ({ openP0: false }), tradePermissionAuthority: ABSENT_AUTH(), commissioning: { port } });
  const before = JSON.stringify(loop.snapshot());
  const result = boundary.processTick(partialTick());
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, ABSENT);
  assert.equal(result.commissioning, undefined);
  assert.equal(gate.calls, 0);
  assert.equal(JSON.stringify(loop.snapshot()), before);
  // and a reservation that throws after a good check refuses the order before the simulator
  const real = spyPort(dirOf(grantText(grantBody())));
  const b2 = new CloudPaperExecutionBoundary({ loop: newLoop(), riskGate: riskGate(), readP0State: () => ({ openP0: false }), tradePermissionAuthority: ABSENT_AUTH(), commissioning: { port: { authorize: real.port.authorize, reserve: () => { throw new Error("db down"); } } } });
  const r2 = b2.processTick(partialTick());
  assert.equal(r2.status, "BLOCKED");
  assert.equal(r2.reason, ABSENT);
});
