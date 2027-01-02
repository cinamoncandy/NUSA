const test=require("node:test"),assert=require("node:assert/strict");const g=require("../dist/apps/desktop/src/paper/paperSafetyGates.js");
const manifest={appVersion:"1",commitSha:"a",strategyFingerprint:"s",configFingerprint:"c",runtimeFingerprint:"r",riskPolicyFingerprint:"p",mainVersion:"1",preloadVersion:"1",rendererVersion:"1",assets:[{name:"main",sha256:"a"}]};const approval={approvalId:"x",mode:"CANARY",approvedBy:"owner",approvedAt:1,expiresAt:100,allowedSymbol:"KRW-BTC",strategyFingerprint:"s",configFingerprint:"c",runtimeFingerprint:"r",riskPolicyFingerprint:"p",maximumOrders:1,maximumCompletedTrades:1,maximumSessionLoss:10,maximumSessionDuration:10};
test("deployment mismatches fail closed and cannot be approval-overridden",()=>{assert.deepEqual(g.verifyDeployment(manifest,{...manifest,rendererVersion:"x",assets:[]}),["DEPLOYMENT_RENDERERVERSION_MISMATCH","MISSING_ASSET:main"]);assert.deepEqual(g.verifyApproval({...approval,configFingerprint:"x"},manifest,"KRW-BTC",2),["APPROVAL_CONFIGFINGERPRINT_MISMATCH"]);});
test("shadow never mutates and canary stops at its approved bounds",()=>{assert.equal(g.shadowMutationAllowed("SHADOW"),false);assert.equal(g.canaryAllowed(approval,0,0,0,1),true);assert.equal(g.canaryAllowed(approval,1,0,0,1),false);});
test("independent ledger detects duplicate and orphan fills",()=>{const r=g.reconcilePaperLedger([{id:"a",side:"BUY",quantity:1,price:10,fee:1,filledAt:"2026-12-28T15:30:00Z"},{id:"a",side:"BUY",quantity:1,price:10,fee:1,filledAt:"2026-12-28T15:31:00Z"},{id:"b",side:"SELL",quantity:2,price:10,fee:1,filledAt:"2026-12-28T15:32:00Z"}],100,10);assert.equal(r.healthy,false);assert.deepEqual(r.errors,["DUPLICATE_FILL:a","ORPHAN_FILL:b"]);});

test("reconciliation orders equivalent timezone representations by their instant", () => {
  const fills = [
    { id: "sell", side: "SELL", quantity: 4, price: 110, fee: 0, filledAt: "2026-12-28T16:00:00Z" },
    { id: "buy", side: "BUY", quantity: 4, price: 100, fee: 0, filledAt: "2026-12-29T00:30:00+09:00" },
  ];
  const result = g.reconcilePaperLedger(fills, 10_000, 110);
  assert.equal(result.healthy, true);
  assert.equal(result.cash, 10_040);
  assert.equal(result.quantity, 0);
  assert.equal(result.realizedPnl, 40);
  assert.deepEqual(g.reconcilePaperLedger([...fills].reverse(), 10_000, 110), result);
});

test("restored offset orders pass startup reconciliation when the ledger agrees", () => {
  const { PaperBroker } = require("../dist/packages/core/src/paperBroker.js");
  const { verifyRuntimePaperReconciliation } = require("../dist/apps/desktop/src/paper/paperOperationalPreflight.js");
  const broker = new PaperBroker(10_000, "KRW-BTC", 0);
  broker.execute("BUY", 4, 100, new Date("2026-12-28T15:30:00Z"));
  broker.execute("SELL", 4, 110, new Date("2026-12-28T16:00:00Z"));
  const saved = structuredClone(broker.exportState());
  saved.orders.find((order) => order.side === "BUY").filledAt = "2026-12-29T00:30:00+09:00";
  const restored = new PaperBroker(10_000, "KRW-BTC", 0, {}, saved);
  const result = verifyRuntimePaperReconciliation({ broker: restored, initialCash: 10_000, markPrice: 110, persistenceHealthy: true, mutationCounters: { broker: 0, orders: 0, fills: 0, cash: 0, position: 0 } });
  assert.equal(result.status, "PASS");
});

test("reconciliation rejects a fill timestamp without a timezone", () => {
  const result = g.reconcilePaperLedger([{ id: "buy", side: "BUY", quantity: 1, price: 100, fee: 0, filledAt: "2026-12-28T15:30:00" }], 10_000, 100);
  assert.equal(result.healthy, false);
  assert.ok(result.errors.includes("INVALID_FILL_TIMESTAMP:buy"));
  assert.ok(result.errors.includes("PAPER_TIMESTAMP_RECOVERY_GUIDE:docs/runbooks/PAPER_TIMESTAMP_RECOVERY.md"));
});

test("reconciliation rejects an invalid calendar date instead of normalizing it", () => {
  const result = g.reconcilePaperLedger([{ id: "buy", side: "BUY", quantity: 1, price: 100, fee: 0, filledAt: "2026-02-30T15:30:00Z" }], 10_000, 100);
  assert.equal(result.healthy, false);
  assert.ok(result.errors.includes("INVALID_FILL_TIMESTAMP:buy"));
});

test("reconciliation rejects an unknown negative-zero offset instead of treating it as UTC", () => {
  const result = g.reconcilePaperLedger([{ id: "buy", side: "BUY", quantity: 1, price: 100, fee: 0, filledAt: "2026-12-28T15:30:00-00:00" }], 10_000, 100);
  assert.equal(result.healthy, false);
  assert.ok(result.errors.includes("INVALID_FILL_TIMESTAMP:buy"));
});

test("reconciliation rejects timestamp precision that Date.parse would truncate", () => {
  const fills = [
    { id: "buy-sub-ms", side: "BUY", quantity: 1, price: 100, fee: 0, filledAt: "2026-12-28T15:30:00.1234Z" },
    { id: "sell-sub-ms", side: "SELL", quantity: 1, price: 110, fee: 0, filledAt: "2026-12-28T15:30:00.1239Z" },
  ];
  assert.equal(Date.parse(fills[0].filledAt), Date.parse(fills[1].filledAt));
  const result = g.reconcilePaperLedger(fills, 10_000, 100);
  assert.equal(result.healthy, false);
  assert.ok(result.errors.includes("INVALID_FILL_TIMESTAMP:buy-sub-ms"));
  assert.ok(result.errors.includes("INVALID_FILL_TIMESTAMP:sell-sub-ms"));
  assert.ok(result.errors.includes("PAPER_TIMESTAMP_RECOVERY_GUIDE:docs/runbooks/PAPER_TIMESTAMP_RECOVERY.md"));
});

test("reconciliation rejects an ambiguous same-instant buy and sell", () => {
  const fills = [
    { id: "buy", side: "BUY", quantity: 1, price: 100, fee: 0, filledAt: "2026-12-28T15:30:00Z" },
    { id: "sell", side: "SELL", quantity: 1, price: 110, fee: 0, filledAt: "2026-12-29T00:30:00+09:00" },
  ];
  const result = g.reconcilePaperLedger(fills, 10_000, 100);
  assert.equal(result.healthy, false);
  assert.ok(result.errors.some((error) => error.startsWith("AMBIGUOUS_FILL_ORDER:")));
  assert.deepEqual(g.reconcilePaperLedger([...fills].reverse(), 10_000, 100), result);
});
