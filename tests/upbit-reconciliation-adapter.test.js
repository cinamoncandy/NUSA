const test = require("node:test");
const assert = require("node:assert/strict");
const { UpbitAccountReconciliationProvider } = require("../dist/apps/desktop/src/exchange/upbitReconciliationAdapter.js");
const { reconcileBalance } = require("../dist/apps/execution/src/balance-reconciliation.js");
const { reconcilePosition } = require("../dist/apps/execution/src/position-reconciliation.js");
const { reconcileFills } = require("../dist/apps/execution/src/fill-reconciliation.js");
const { InMemoryOrderOperationalRestrictionRepository } = require("../dist/apps/execution/src/order-restriction.js");

const observedAtMs = Date.parse("2026-12-12T00:00:00.000Z");
const decimalScales = Object.freeze({ KRW: 0, BTC: 8, XRP: 6 });

function account(currency, balance, locked, avgBuyPrice, unitCurrency = "KRW") {
  return { currency, balance, locked, avg_buy_price: avgBuyPrice, avg_buy_price_modified: false, unit_currency: unitCurrency };
}

function order(overrides = {}) {
  return {
    uuid: "order-1",
    identifier: "nusa_order_1",
    side: "bid",
    ord_type: "limit",
    price: "100000",
    state: "done",
    market: "KRW-BTC",
    created_at: "2026-12-12T00:00:00.000Z",
    volume: "0.30000000",
    remaining_volume: "0",
    reserved_fee: "0",
    remaining_fee: "0",
    paid_fee: "0",
    locked: "0",
    executed_volume: "0.30000000",
    trades_count: 2,
    trades: [
      { uuid: "trade-1", price: "100000", volume: "0.10000000", created_at: "2026-12-11T23:59:00.000Z" },
      { uuid: "trade-2", price: "110000", volume: "0.20000000", created_at: "2026-12-12T00:00:00.000Z" },
    ],
    ...overrides,
  };
}

function provider(overrides = {}) {
  return new UpbitAccountReconciliationProvider({
    snapshot: {
      accountId: "upbit-readonly-account",
      observedAtMs,
      balancesComplete: true,
      accounts: [account("BTC", "0.50000000", "0.10000000", "100000.0"), account("KRW", "1000", "500", "0.0")],
      fillHistory: { complete: true, fromMs: observedAtMs - 120_000, toMs: observedAtMs + 120_000, orders: [order()] },
      ...overrides,
    },
    decimalsByCurrency: decimalScales,
  });
}

class Evidence {
  constructor() { this.records = new Map(); }
  append(result) { this.records.set(result.reconciliationId, result); }
  getById(id) { return this.records.get(id); }
  getLatest() { return undefined; }
  getLatestForScope() { return undefined; }
}

test("maps Upbit balances and wallet positions to canonical raw-unit providers", () => {
  const source = provider();
  assert.deepEqual(source.getBalance("upbit-readonly-account", "BTC"), {
    accountId: "upbit-readonly-account", asset: "BTC", walletBalanceRaw: 60_000_000n, availableBalanceRaw: 50_000_000n, observedAtMs,
  });
  assert.deepEqual(source.getPosition("upbit-readonly-account", "KRW-BTC"), {
    accountId: "upbit-readonly-account", symbol: "KRW-BTC", baseQtyRaw: 60_000_000n, avgEntryPriceRaw: 100_000n, observedAtMs,
  });
  assert.deepEqual(source.getBalance("upbit-readonly-account", "XRP"), {
    accountId: "upbit-readonly-account", asset: "XRP", walletBalanceRaw: 0n, availableBalanceRaw: 0n, observedAtMs,
  });
  assert.equal(source.getBalance("different-account", "BTC"), undefined);
  assert.equal(source.getPosition("different-account", "KRW-BTC"), undefined);
  const restrictions = new InMemoryOrderOperationalRestrictionRepository();
  assert.equal(reconcileBalance({ reconciliationId: "balance-1", restrictionId: "restriction-1", local: { accountId: "upbit-readonly-account", asset: "BTC", walletBalanceRaw: 60_000_000n, availableBalanceRaw: 50_000_000n, observedAtMs }, provider: source, policy: { walletBalanceToleranceRaw: 0n, availableBalanceToleranceRaw: 0n }, restrictions, evidence: new Evidence(), nowMs: observedAtMs + 1 }).status, "MATCHED");
  assert.equal(reconcilePosition({ reconciliationId: "position-1", restrictionId: "restriction-2", accountId: "upbit-readonly-account", local: { walletId: "upbit-readonly-account", symbol: "KRW-BTC", baseQtyRaw: 60_000_000n, avgEntryPriceRaw: 100_000n }, provider: source, policy: { baseQtyToleranceRaw: 0n, avgEntryPriceToleranceRaw: 0n }, restrictions, evidence: new Evidence(), nowMs: observedAtMs + 1 }).status, "MATCHED");
});

test("maps only complete in-window order trades to the existing fill reconciliation contract", () => {
  const source = provider();
  assert.deepEqual(source.listFills("upbit-readonly-account", observedAtMs - 60_000, observedAtMs), [
    { fillId: "order-1:trade-1", tradeId: "trade-1", orderId: "order-1", accountId: "upbit-readonly-account", symbol: "KRW-BTC", qtyRaw: 10_000_000n, priceRaw: 100_000n, fillTimeMs: Date.parse("2026-12-11T23:59:00.000Z") },
    { fillId: "order-1:trade-2", tradeId: "trade-2", orderId: "order-1", accountId: "upbit-readonly-account", symbol: "KRW-BTC", qtyRaw: 20_000_000n, priceRaw: 110_000n, fillTimeMs: observedAtMs },
  ]);
  assert.equal(source.listFills("upbit-readonly-account", observedAtMs - 180_000, observedAtMs), undefined);
  assert.equal(source.listFills("other-account", observedAtMs - 60_000, observedAtMs), undefined);
  const local = source.listFills("upbit-readonly-account", observedAtMs - 60_000, observedAtMs);
  assert.equal(reconcileFills({ reconciliationId: "fills-1", restrictionId: "restriction-3", accountId: "upbit-readonly-account", local, provider: source, fromMs: observedAtMs - 60_000, toMs: observedAtMs, nowMs: observedAtMs + 1, policy: { qtyToleranceRaw: 0n, priceToleranceRaw: 0n }, restrictions: new InMemoryOrderOperationalRestrictionRepository(), evidence: new Evidence() }).status, "MATCHED");
});

test("incomplete, inconsistent, or precision-invalid provider evidence stays unavailable", () => {
  const noHistory = provider({ fillHistory: undefined });
  assert.equal(noHistory.listFills("upbit-readonly-account", observedAtMs - 60_000, observedAtMs), undefined);
  const malformedHistory = provider({ fillHistory: { complete: true, fromMs: observedAtMs - 120_000, toMs: observedAtMs + 120_000, orders: [order({ trades_count: 3 })] } });
  assert.equal(malformedHistory.listFills("upbit-readonly-account", observedAtMs - 60_000, observedAtMs), undefined);
  assert.throws(() => provider({ accounts: [account("BTC", "0.000000001", "0", "100000")] }), /UPBIT_BALANCE_PRECISION_LOSS/);
  assert.throws(() => new UpbitAccountReconciliationProvider({ snapshot: { accountId: "acct", observedAtMs, balancesComplete: false, accounts: [] }, decimalsByCurrency: decimalScales }), /UPBIT_BALANCE_SNAPSHOT_INCOMPLETE/);
});
