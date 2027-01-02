const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ExecutionService,
  DisabledExchangeExecutionPort,
  ExchangeOrderNotFoundError,
  allowedExecutionTransitions,
} = require("../dist/apps/execution/src/durable-execution.js");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { SqliteDurableExecutionRepository } = require("../dist/packages/storage/src/durable-execution.js");

const intent = (overrides = {}) => ({ strategyId: "strategy-1", signalId: "signal-1", market: "KRW-BTC", side: "BUY", orderType: "MARKET", requestedQuantity: "2.5", ...overrides });

function sqliteService() {
  const db = new SqliteDatabase(":memory:");
  const repo = new SqliteDurableExecutionRepository(db);
  const service = new ExecutionService(repo, new DisabledExchangeExecutionPort());
  return { db, repo, service };
}

test("storage transition table mirrors the canonical execution table", () => {
  const source = require("node:fs").readFileSync("packages/storage/src/durable-execution.ts", "utf8");
  const canonical = allowedExecutionTransitions();
  for (const [from, targets] of Object.entries(canonical)) {
    const row = new RegExp(`\\b${from}: (\\[[^\\]]*\\])`).exec(source);
    assert.ok(row, `mirror table missing state ${from}`);
    assert.deepEqual(JSON.parse(row[1]), [...targets], `mirror table differs for ${from}`);
  }
  assert.equal(Object.keys(canonical).length, 16);
});

test("SQLite repository persists approve and reject decisions across restarts", async () => {
  const { db, service } = sqliteService();
  try {
    let approved = await service.createIntent(intent());
    approved = await service.approveRisk(approved.executionId, "risk-1");
    assert.equal(approved.riskDecisionId, "risk-1");
    let rejected = await service.createIntent(intent());
    rejected = await service.rejectRisk(rejected.executionId, "risk-2", "RISK_LIMIT");
    assert.equal(rejected.state, "RISK_REJECTED");
    // Simulate a restart: a new service over the same database must see both decisions.
    const restarted = new ExecutionService(new SqliteDurableExecutionRepository(db), new DisabledExchangeExecutionPort());
    const reloadedApproved = await restarted.getExecution(approved.executionId);
    assert.equal(reloadedApproved.riskDecisionId, "risk-1");
    assert.equal(reloadedApproved.state, "RISK_APPROVED");
    const reloadedRejected = await restarted.getExecution(rejected.executionId);
    assert.equal(reloadedRejected.state, "RISK_REJECTED");
    assert.equal(reloadedRejected.riskDecisionId, "risk-2");
    // A previously rejected intent cannot be approved after restart.
    await assert.rejects(() => restarted.approveRisk(rejected.executionId, "risk-3"), /INVALID_EXECUTION_TRANSITION/);
  } finally { db.close(); }
});

test("SQLite repository rejects illegal state jumps like the in-memory repository", async () => {
  const { db, repo, service } = sqliteService();
  try {
    const record = await service.createIntent(intent());
    assert.throws(
      () => repo.save(
        { ...record, state: "FILLED", version: 2 },
        { transitionId: "bad", executionId: record.executionId, fromState: "INTENT_CREATED", toState: "FILLED", reasonCode: "bad", metadata: {}, createdAt: record.createdAt, sequence: 2 }
      ),
      /INVALID_EXECUTION_TRANSITION/
    );
    assert.throws(
      () => repo.save(
        { ...record, state: "QUEUED", version: 2 },
        { transitionId: "mismatch", executionId: record.executionId, fromState: "RISK_APPROVED", toState: "QUEUED", reasonCode: "bad", metadata: {}, createdAt: record.createdAt, sequence: 2 }
      ),
      /INVALID_EXECUTION_TRANSITION/
    );
  } finally { db.close(); }
});

test("SQLite recovery preserves a partial fill followed by cancellation", async () => {
  const db = new SqliteDatabase(":memory:");
  const repo = new SqliteDurableExecutionRepository(db);
  const port = {
    async submitOrder() { return { status: "ACCEPTED", exchangeOrderId: "sqlite-order" }; },
    async cancelOrder(request) {
      return { status: "CANCELED", fills: [{ fillId: "sqlite-fill", executionId: request.executionId, exchangeTradeId: "sqlite-trade", quantity: "0.4", price: "100", fee: "0.01", feeCurrency: "KRW", executedAt: "2026-12-12T00:00:00Z" }], totalFee: "0.01", feeCurrency: "KRW" };
    },
    async getOrder() { throw new Error("unexpected lookup"); },
  };
  try {
    const service = new ExecutionService(repo, port, true);
    let record = await service.createIntent(intent({ side: "SELL", orderType: "LIMIT", requestedQuantity: "1", limitPrice: "100" }));
    record = await service.approveRisk(record.executionId, "risk-sqlite-cancel");
    record = await service.queue(record.executionId);
    record = await service.submit(record.executionId);
    record = await service.requestCancel(record.executionId);
    record = await service.cancel(record.executionId);
    assert.equal(record.state, "CANCELED");
    assert.equal(record.filledQuantity, "0.4");
    assert.equal(record.totalFee, "0.01");
    assert.equal(repo.fills(record.executionId).length, 1);

    const restarted = new ExecutionService(new SqliteDurableExecutionRepository(db), new DisabledExchangeExecutionPort());
    const recovered = await restarted.getExecution(record.executionId);
    assert.equal(recovered.state, "CANCELED");
    assert.equal(recovered.feeCurrency, "KRW");
    assert.equal((await restarted.listActiveExecutions()).length, 0);
  } finally { db.close(); }
});

test("SQLite restart resumes cancellation when the exchange first confirms an open partial order", async () => {
  const db = new SqliteDatabase(":memory:");
  let cancelCalls = 0;
  const fill = { fillId: "sqlite-open-partial-fill", exchangeTradeId: "sqlite-open-partial-trade", quantity: "0.4", price: "100", fee: "0.01", feeCurrency: "KRW", executedAt: "2026-12-12T00:00:00Z" };
  const port = {
    async submitOrder() { return { status: "ACCEPTED", exchangeOrderId: "sqlite-open-partial-order" }; },
    async cancelOrder(request) { cancelCalls += 1; return { status: cancelCalls === 1 ? "PARTIALLY_FILLED" : "CANCELED", fills: [{ ...fill, executionId: request.executionId }], totalFee: "0.01", feeCurrency: "KRW" }; },
    async getOrder() { throw new Error("unexpected lookup"); },
  };
  try {
    let service = new ExecutionService(new SqliteDurableExecutionRepository(db), port, true);
    let record = await service.createIntent(intent({ side: "SELL", orderType: "LIMIT", requestedQuantity: "1", limitPrice: "100" }));
    record = await service.approveRisk(record.executionId, "risk-sqlite-open-partial");
    record = await service.queue(record.executionId);
    record = await service.submit(record.executionId);
    record = await service.requestCancel(record.executionId);
    record = await service.cancel(record.executionId);
    assert.equal(record.state, "CANCEL_REQUESTED");
    assert.equal(record.filledQuantity, "0.4");

    service = new ExecutionService(new SqliteDurableExecutionRepository(db), port, true);
    [record] = await service.replayRecovery();
    assert.equal(record.state, "CANCELED");
    assert.equal(record.filledQuantity, "0.4");
    assert.equal((await service.listActiveExecutions()).length, 0);
    assert.equal(cancelCalls, 2);
  } finally { db.close(); }
});

test("SQLite recovery closes an ambiguous submission only after a configured never-arrived decision", async () => {
  const db = new SqliteDatabase(":memory:");
  const port = {
    async submitOrder() { return { status: "UNKNOWN", reasonCode: "SYNTHETIC_OUTCOME_UNKNOWN" }; },
    async cancelOrder() { throw new Error("unexpected cancel"); },
    async getOrder() { throw new ExchangeOrderNotFoundError(); },
  };
  try {
    let service = new ExecutionService(new SqliteDurableExecutionRepository(db), port, true, 0);
    let record = await service.createIntent(intent({ side: "SELL", orderType: "MARKET", requestedQuantity: "1" }));
    record = await service.approveRisk(record.executionId, "risk-sqlite-never-arrived");
    record = await service.queue(record.executionId);
    record = await service.submit(record.executionId);
    assert.equal(record.state, "SUBMISSION_UNKNOWN");

    service = new ExecutionService(new SqliteDurableExecutionRepository(db), port, true, 0);
    [record] = await service.replayRecovery();
    assert.equal(record.state, "REJECTED");
    assert.equal(record.completedAt !== null, true);
    assert.equal((await service.listActiveExecutions()).length, 0);
  } finally { db.close(); }
});
