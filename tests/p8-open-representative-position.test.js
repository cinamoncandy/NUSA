const test = require("node:test");
const assert = require("node:assert/strict");
const { PaperTradingExecutionLoop } = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");
const { buildReadOnlyOrders, buildReadOnlyRiskSummary, derivePersonalPaperOperationsGeneratedAt, startCloudRuntime } = require("../dist/apps/cloud/src/runtime.js");

function testEnv(token, port) {
  return {
    NUSA_CLOUD_DASHBOARD_HOST: "127.0.0.1",
    NUSA_CLOUD_DASHBOARD_PORT: String(port),
    NUSA_CLOUD_DASHBOARD_TOKEN: token,
    NUSA_CLOUD_STATE_DB_PATH: ":memory:",
    NUSA_CLOUD_UPBIT_PUBLIC_DATA: "false",
    NUSA_PAPER_ORDER_PATH: "ON", NUSA_CLOUD_PAPER_INITIAL_CAPITAL_KRW: "1000000"
  };
}

test("PAPER operations freshness comes only from source timestamps and preserves stale heartbeats", () => {
  const staleHeartbeat = Date.now() - 60_000;
  const generatedAt = derivePersonalPaperOperationsGeneratedAt(staleHeartbeat - 1_000, staleHeartbeat);
  assert.equal(generatedAt, staleHeartbeat);
  assert.ok(Date.now() - generatedAt > 15_000, "a stopped heartbeat remains stale instead of being refreshed by response time");
});

test("read-only Risk summary copies only the canonical loss observation and its evaluation time", () => {
  assert.equal(buildReadOnlyRiskSummary(undefined), undefined);
  assert.deepEqual(buildReadOnlyRiskSummary({ evaluatedAt: 900, consecutiveLossCount: 3, maxConsecutiveLosses: 5, periodStartedAt: 100 }), { evaluatedAt: 900, consecutiveLosses: 3 });
});

test("bounds the server order projection to the newest 1,000 orders", () => {
  const orders = Array.from({ length: 1_500 }, (_, index) => ({
    id: `order-${index}`, market: "KRW-BTC", side: "BUY", quantity: 1, price: 100, fee: 1,
    status: "FILLED", createdAt: index, filledAt: index
  }));
  const fills = orders.map((order, index) => ({ id: `fill-${index}`, orderId: order.id, quantity: 1, price: 100, fee: 1, filledAt: index }));
  const projection = buildReadOnlyOrders({ orders, fills });
  assert.equal(projection.length, 1_000);
  assert.equal(projection[0].id, "order-500");
  assert.equal(projection.at(-1).id, "order-1499");
});

async function loadOperations(handle, token) {
  const response = await fetch(`http://${handle.host}:${handle.port}/api/paper-operations`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(response.status, 200);
  return response.json();
}

test("read-only portfolio representative skips a closed position sorted before an open position", async () => {
  const token = ["p8", "open", "representative", "position", "fixture"].join("-");
  const restoredState = Object.freeze({
    version: 1,
    initialCapital: 1000000,
    cash: 530000,
    equity: 1000000,
    realizedPnL: 3000,
    unrealizedPnL: 70000,
    positions: Object.freeze([
      Object.freeze({ market: "KRW-BTC", quantity: 0, averageEntryPrice: 200000, realizedPnL: 1000, unrealizedPnL: 0, markPrice: 220000 }),
      Object.freeze({ market: "KRW-ETH", quantity: 2, averageEntryPrice: 100000, realizedPnL: 2000, unrealizedPnL: 20000, markPrice: 110000 }),
      Object.freeze({ market: "KRW-XRP", quantity: 5, averageEntryPrice: 40000, realizedPnL: 0, unrealizedPnL: 50000, markPrice: 50000 })
    ]),
    orders: Object.freeze([]),
    fills: Object.freeze([]),
    processedIdempotencyKeys: Object.freeze([]),
    updatedAt: 1000
  });
  const paperLoop = new PaperTradingExecutionLoop({ initialCapital: 1000000, restoredState });
  const handle = startCloudRuntime(testEnv(token, 41945), undefined, undefined, undefined, undefined, undefined, paperLoop);
  try {
    const body = await loadOperations(handle, token);
    assert.equal(body.liveAuthority, "NONE");
    assert.equal(body.productionMutationAllowed, false);
    assert.equal(body.portfolio.account.assetValue, 470000);
    assert.equal(body.portfolio.account.realizedPnl, 3000);
    assert.equal(body.portfolio.account.position.market, "KRW-ETH");
    assert.equal(body.portfolio.account.position.quantity, 2);
    assert.equal(body.portfolio.account.position.realizedPnl, 2000);
    assert.equal(body.portfolio.account.position.unrealizedPnl, 20000);
    assert.deepEqual(body.positions, [
      { symbol: "KRW-ETH", quantity: 2, averagePrice: 100000, markPrice: 110000, unrealizedPnl: 20000 },
      { symbol: "KRW-XRP", quantity: 5, averagePrice: 40000, markPrice: 50000, unrealizedPnl: 50000 }
    ]);
    assert.equal(body.positions[0].openedAt, undefined, "the account state has no canonical position-open timestamp");
    assert.equal(body.closedTrades, undefined, "an open position without complete trade-unit records is not reported as an empty history");
    assert.equal(body.strategyStats, undefined);
  } finally {
    await handle.stop();
  }
});

test("an account with no recorded executions returns an empty closed-trade and spot-position list", async () => {
  const token = ["p8", "empty", "trade", "history", "read-only", "fixture"].join("-");
  const paperLoop = new PaperTradingExecutionLoop({ initialCapital: 1000000 });
  const handle = startCloudRuntime(testEnv(token, 41946), undefined, undefined, undefined, undefined, undefined, paperLoop);
  try {
    const body = await loadOperations(handle, token);
    assert.deepEqual(body.closedTrades, []);
    assert.deepEqual(body.positions, []);
    assert.equal(body.liveAuthority, "NONE");
    assert.equal(body.productionMutationAllowed, false);
  } finally {
    await handle.stop();
  }
});

test("omits an over-limit position projection without failing the operations endpoint", async () => {
  const token = ["p8", "oversized", "position", "projection", "fixture"].join("-");
  const positions = Object.freeze(Array.from({ length: 51 }, (_, index) => Object.freeze({
    market: `KRW-S${String(index).padStart(2, "0")}`, quantity: 1, averageEntryPrice: 100, realizedPnL: 0, unrealizedPnL: 0, markPrice: 100
  })));
  const restoredState = Object.freeze({
    version: 1, initialCapital: 1_000_000, cash: 994_900, equity: 1_000_000, realizedPnL: 0, unrealizedPnL: 0,
    positions, orders: Object.freeze([]), fills: Object.freeze([]), processedIdempotencyKeys: Object.freeze([]), updatedAt: 1_000
  });
  const paperLoop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, restoredState });
  const handle = startCloudRuntime(testEnv(token, 41947), undefined, undefined, undefined, undefined, undefined, paperLoop);
  try {
    const body = await loadOperations(handle, token);
    assert.equal(body.positions, undefined);
    assert.equal(body.liveAuthority, "NONE");
    assert.equal(body.productionMutationAllowed, false);
  } finally {
    await handle.stop();
  }
});
