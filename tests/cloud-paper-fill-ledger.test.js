const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const {
  PaperTradingExecutionLoop,
  SqliteCloudPaperAccountRepository,
} = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");

function tick(now = 1_000) {
  return {
    now,
    market: "KRW-BTC",
    price: 100,
    observedAt: now,
    mode: "PAPER",
    killSwitchActive: false,
    tradingAllowed: true,
    overallHealth: "HEALTHY",
    investmentPercent: 100,
    decisions: [{
      symbol: "KRW-BTC",
      action: "BUY",
      allocation: 0.1,
      decidedAt: now - 1,
    }],
  };
}

function manualOrder(idempotencyKey, side) {
  return {
    schemaVersion: 1,
    authority: "PAPER_ONLY",
    productionMutationAllowed: false,
    idempotencyKey,
    market: "KRW-BTC",
    side,
    orderType: "MARKET",
    quantity: 1,
  };
}

function fixture(feeRate = 0.0005) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-paper-fill-ledger-"));
  const databasePath = path.join(directory, "state.sqlite");
  const db = new SqliteDatabase(databasePath);
  const repository = new SqliteCloudPaperAccountRepository(db);
  const loop = new PaperTradingExecutionLoop({
    initialCapital: 1_000,
    feeRate,
    repository,
    readP0State: () => ({ openP0: false }),
  });
  return { directory, databasePath, db, repository, loop };
}

function closeFixture(fixture) {
  try { fixture.repository.close(); } catch {}
  try { fixture.db.close(); } catch {}
  fs.rmSync(fixture.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

test("durable PAPER fill ledger appends a fill exactly once across replay and restart", () => {
  const f = fixture();
  try {
    const result = f.loop.processTick(tick());
    assert.equal(result.status, "FILLED");
    const fills = f.repository.loadFills();
    assert.equal(fills.length, 1);
    assert.deepEqual(fills[0], result.fills[0]);

    f.repository.save(f.loop.snapshot());
    assert.equal(f.repository.loadFills().length, 1);

    const expected = structuredClone(f.loop.snapshot());
    f.repository.close();
    f.db.close();

    const reopenedDb = new SqliteDatabase(f.databasePath);
    const reopenedRepository = new SqliteCloudPaperAccountRepository(reopenedDb);
    try {
      const restored = new PaperTradingExecutionLoop({
        initialCapital: 1_000,
        repository: reopenedRepository,
        readP0State: () => ({ openP0: false }),
      });
      assert.deepEqual(restored.snapshot(), expected);
      assert.deepEqual(reopenedRepository.loadFills(), fills);
    } finally {
      reopenedRepository.close();
      reopenedDb.close();
    }
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("same-millisecond PAPER fills retain their execution order in durable replay", () => {
  const f = fixture(0);
  try {
    const source = new PaperTradingExecutionLoop({ initialCapital: 1_000, feeRate: 0, readP0State: () => ({ openP0: false }) });
    const context = { now: 1_000, marketPrice: 100, observedAt: 1_000, mode: "PAPER", killSwitchActive: false, tradingAllowed: true, overallHealth: "HEALTHY" };
    const buy = source.submitManualOrder(manualOrder("paper-same-ms-buy-z", "BUY"), context);
    assert.equal(buy.status, "FILLED");
    const sell = source.submitManualOrder(manualOrder("paper-same-ms-sell-a", "SELL"), { ...context, marketPrice: 110 });
    assert.equal(sell.status, "FILLED", sell.reason);

    // Fill/order event time remains 1_000; account snapshot time advances independently.
    const completedState = { ...source.snapshot(), updatedAt: 1_001 };
    f.repository.save(completedState);
    assert.deepEqual(f.repository.loadFills().map((fill) => fill.id), [buy.fills[0].id, sell.fills[0].id]);
    assert.equal(f.repository.loadLatest().cash, 1_010);
    assert.equal(f.repository.loadLatest().realizedPnL, 10);
  } finally {
    closeFixture(f);
  }
});

test("restart with an existing canonical fill ledger does not rescan all account history before the lease heartbeat can start", () => {
  const f = fixture();
  try {
    const result = f.loop.processTick(tick());
    assert.equal(result.status, "FILLED");
    f.repository.close();
    f.db.close();

    const reopenedDb = new SqliteDatabase(f.databasePath);
    // The startup lease is renewed between its heavy phases (WO-PAPER-20261108-LEASE-RENEW-PHASES), so the clock is read
    // once per renewal. The property under test is unchanged: with a canonical ledger, startup must not re-read every
    // historical account snapshot, which is asserted on the SQL itself instead of on the number of clock reads.
    let nowCalls = 0;
    const now = () => { nowCalls += 1; return 1_000 + nowCalls; };
    const statements = [];
    const originalPrepare = reopenedDb.connection.prepare.bind(reopenedDb.connection);
    reopenedDb.connection.prepare = (sql) => { statements.push(String(sql)); return originalPrepare(sql); };
    const reopenedRepository = new SqliteCloudPaperAccountRepository(reopenedDb, {
      ownerId: "restart-writer",
      now,
      leaseDurationMs: 30_000,
      heartbeatIntervalMs: 10_000,
    });
    reopenedDb.connection.prepare = originalPrepare;
    try {
      assert.ok(nowCalls >= 1 && nowCalls <= 4, "the clock is read for the acquisition and at most once per renewal");
      assert.ok(statements.length > 0, "the statement spy observed the startup queries");
      assert.equal(statements.filter((sql) => /FROM\s+cloud_paper_account_history/i.test(sql)).length, 0, "a canonical fill ledger means no historical account snapshot is re-read at startup");
      assert.equal(reopenedRepository.loadFills().length, 1);
    } finally {
      reopenedRepository.close();
      reopenedDb.close();
    }
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("restart fails closed when durable PAPER fill ledger bytes are tampered", () => {
  const f = fixture();
  try {
    const result = f.loop.processTick(tick());
    assert.equal(result.status, "FILLED");
    f.repository.close();
    f.db.connection.prepare(
      "UPDATE cloud_paper_fill_ledger SET fill_json = ? WHERE account_id = ? AND sequence = 1"
    ).run(JSON.stringify({ ...result.fills[0], price: 101 }), "paper-default");
    f.db.close();

    const reopenedDb = new SqliteDatabase(f.databasePath);
    try {
      assert.throws(
        () => new SqliteCloudPaperAccountRepository(reopenedDb),
        /PAPER_FILL_LEDGER_CONFLICT|PAPER_FILL_LEDGER_CHECKSUM_MISMATCH/
      );
    } finally {
      reopenedDb.close();
    }
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("account reconciliation rejects balanced ledger fills missing from the persisted account snapshot", () => {
  const f = fixture(0);
  try {
    f.repository.save(f.loop.snapshot());
    const hiddenFills = [
      { id: "fill:unlisted-buy", orderId: "order:unlisted-buy", market: "KRW-BTC", side: "BUY", quantity: 1, price: 100, fee: 0, filledAt: 1_000 },
      { id: "fill:unlisted-sell", orderId: "order:unlisted-sell", market: "KRW-BTC", side: "SELL", quantity: 1, price: 100, fee: 0, filledAt: 1_001 },
    ];
    for (const [index, fill] of hiddenFills.entries()) {
      const json = JSON.stringify(fill);
      const checksum = createHash("sha256").update(json, "utf8").digest("hex");
      f.db.connection.prepare("INSERT INTO cloud_paper_fill_ledger(account_id, sequence, fill_id, filled_at, fill_json, checksum) VALUES (?, ?, ?, ?, ?, ?)")
        .run("paper-default", index + 1, fill.id, fill.filledAt, json, checksum);
    }

    assert.throws(() => f.repository.loadLatest(), /PAPER_FILL_LEDGER_STATE_CONFLICT/);
  } finally {
    closeFixture(f);
  }
});

test("PAPER repository clear removes account history and canonical fill truth together", () => {
  const f = fixture();
  try {
    assert.equal(f.loop.processTick(tick()).status, "FILLED");
    assert.equal(f.repository.loadFills().length, 1);
    f.repository.clear();
    assert.equal(f.repository.loadLatest(), undefined);
    assert.deepEqual(f.repository.loadFills(), []);
    const historyCount = f.db.connection.prepare(
      "SELECT COUNT(*) AS count FROM cloud_paper_account_history WHERE account_id = ?"
    ).get("paper-default");
    assert.equal(Number(historyCount.count), 0);
  } finally {
    closeFixture(f);
  }
});
