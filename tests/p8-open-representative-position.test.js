const test = require("node:test");
const assert = require("node:assert/strict");
const { PaperTradingExecutionLoop } = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");
const { buildReadOnlyOrders, buildReadOnlyRiskSummary, derivePersonalPaperOperationsGeneratedAt, startCloudRuntime } = require("../dist/apps/cloud/src/runtime.js");
const { InMemoryCloudDashboardStateProvider } = require("../dist/apps/cloud/src/cloudDashboardStateProvider.js");
const { CloudRuntimeDashboardHydrator } = require("../dist/apps/cloud/src/cloudRuntimeDashboardHydrator.js");
const { validatePersonalPaperOperationsSnapshot } = require("../dist/packages/contracts/src/personalPaperOperations.js");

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

test("PAPER operations freshness comes from dashboard and canonical Risk source timestamps only", () => {
  const staleDashboard = Date.now() - 60_000;
  assert.equal(derivePersonalPaperOperationsGeneratedAt(staleDashboard), staleDashboard);
  assert.equal(derivePersonalPaperOperationsGeneratedAt(staleDashboard, staleDashboard + 500), staleDashboard + 500);
  assert.ok(Date.now() - derivePersonalPaperOperationsGeneratedAt(staleDashboard) > 15_000);
});

test("read-only Risk summary copies only the canonical loss observation and its evaluation time", () => {
  assert.equal(buildReadOnlyRiskSummary(undefined), undefined);
  assert.deepEqual(buildReadOnlyRiskSummary({ evaluatedAt: 900, consecutiveLossCount: 3, maxConsecutiveLosses: 5, periodStartedAt: 100 }), { evaluatedAt: 900, consecutiveLosses: 3 });
});

test("bounds the server order projection to the newest 1,000 orders", () => {
  const orders = Array.from({ length: 1_500 }, (_, index) => ({
    id: `order-${index}`, market: "KRW-BTC", side: "BUY", quantity: 1, price: 100, fee: 1,
    status: "FILLED", createdAt: 1_499 - index, filledAt: 1_499 - index
  }));
  const fills = orders.map((order, index) => ({ id: `fill-${index}`, orderId: order.id, quantity: 1, price: 100, fee: 1, filledAt: order.filledAt }));
  const projection = buildReadOnlyOrders({ orders, fills });
  assert.equal(projection.length, 1_000);
  assert.equal(projection[0].id, "order-999", "presentation remains chronological among the retained source prefix");
  assert.equal(projection.at(-1).id, "order-0", "the newest source order remains in the projection");
  assert.equal(projection.some((order) => order.id === "order-1000"), false, "older source rows are excluded");
});

test("equal fill timestamps do not replace newest source orders with ID-sorted older rows", () => {
  const orders = Array.from({ length: 1_500 }, (_, index) => ({
    id: `order-${String(index).padStart(4, "0")}`, market: "KRW-BTC", side: "BUY", quantity: 1, price: 100, fee: 1,
    status: "FILLED", createdAt: index, filledAt: 10_000
  }));
  const projection = buildReadOnlyOrders({ orders, fills: [] });
  assert.equal(projection.length, 1_000);
  assert.equal(projection[0].id, "order-0000");
  assert.equal(projection.at(-1).id, "order-0999");
});

async function loadOperations(handle, token) {
  const response = await fetch(`http://${handle.host}:${handle.port}/api/paper-operations`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(response.status, 200);
  return response.json();
}

test("runtime heartbeat cannot make a stalled PAPER dashboard pass the client freshness gate", async () => {
  const token = ["p8", "stale", "paper", "projection", "fixture"].join("-");
  const port = 41948;
  const staleAt = Date.now() - 60_000;
  const seed = new InMemoryCloudDashboardStateProvider();
  new CloudRuntimeDashboardHydrator({ now: () => staleAt }).hydrate(seed);
  const staleState = seed.read({ userId: "operator", scopes: ["dashboard:read"] });
  assert.ok(staleState);
  const fixedProvider = Object.freeze({ read: () => staleState, set() {}, clear() {} });
  const restoredState = Object.freeze({
    version: 1, initialCapital: 1_000_000, cash: 1_000_000, equity: 1_000_000, realizedPnL: 0, unrealizedPnL: 0,
    positions: Object.freeze([]), orders: Object.freeze([]), fills: Object.freeze([]), processedIdempotencyKeys: Object.freeze([]), updatedAt: staleAt
  });
  const paperLoop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, restoredState });
  const env = testEnv(token, port);
  delete env.NUSA_CLOUD_STATE_DB_PATH;
  const handle = startCloudRuntime(env, fixedProvider, { hydrate() {} }, undefined, undefined, undefined, paperLoop);
  try {
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const body = await loadOperations(handle, token);
    assert.ok(body.operations.heartbeat.lastHeartbeatAt > staleAt + 15_000, "the process heartbeat is current");
    assert.equal(body.portfolio.observedAt, new Date(staleAt).toISOString(), "the PAPER account projection remains stale");
    assert.equal(body.generatedAt, staleAt, "snapshot freshness follows the stalled source projection");
    assert.throws(() => validatePersonalPaperOperationsSnapshot(body, Date.now(), 15_000), /stale/);
  } finally {
    await handle.stop();
  }
});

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
