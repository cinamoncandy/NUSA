const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { readLease, resetPaperWriterLease, resolveAccountId } = require("../scripts/reset-paper-writer-lease.js");
const { PaperTradingExecutionLoop } = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");

// Synthetic only: a temporary SQLite file and an in-memory loop. This is NOT host evidence and NOT PAPER runtime evidence.
// It pins one property of issue 2770: after the existing abandoned-lease recovery and a restart from the persisted account state,
// replaying an already executed command must not create a second order or fill.
const ACCOUNT_ID = resolveAccountId({});
const market = "KRW-BTC";
const neverResponds = async () => { throw new Error("connection refused"); };

function tick(sequence) {
  const at = 10_000 + sequence;
  return {
    now: at, market, price: 100, quantity: 0.01, observedAt: at, mode: "PAPER", killSwitchActive: false, tradingAllowed: true, overallHealth: "HEALTHY",
    decisions: [{ symbol: market, action: "BUY", confidence: 1, risk: "LOW", allocation: 0.01, leverage: 1, score: 0.8, reasons: ["recovery-replay-test"], decidedAt: at }],
  };
}

function persistedFixture(stateJson, now) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-lease-replay-"));
  const databasePath = path.join(directory, "state.sqlite");
  const db = new DatabaseSync(databasePath);
  db.exec("CREATE TABLE cloud_paper_writer_leases (account_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, lease_until_ms INTEGER NOT NULL, heartbeat_at_ms INTEGER NOT NULL)");
  db.exec("CREATE TABLE cloud_paper_accounts (account_id TEXT PRIMARY KEY, state_json TEXT NOT NULL)");
  db.prepare("INSERT INTO cloud_paper_accounts (account_id, state_json) VALUES (?, ?)").run(ACCOUNT_ID, stateJson);
  // Older than four lease periods: the abandoned case the recovery is allowed to clear.
  db.prepare("INSERT INTO cloud_paper_writer_leases (account_id, owner_id, lease_until_ms, heartbeat_at_ms) VALUES (?, ?, ?, ?)")
    .run(ACCOUNT_ID, "writer-a", now - 1_600_000, now - 1_630_000);
  db.close();
  return { directory, databasePath };
}

const readState = (databasePath) => {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try { return db.prepare("SELECT state_json FROM cloud_paper_accounts WHERE account_id = ?").get(ACCOUNT_ID).state_json; }
  finally { db.close(); }
};

test("after abandoned-lease recovery and a restart from persisted state, a replayed command creates no second order or fill", async () => {
  const initialCapital = 1_000_000;
  const now = 2_000_000;
  const first = new PaperTradingExecutionLoop({ initialCapital, feeRate: 0 });
  assert.equal(first.processTick(tick(0)).status, "FILLED");
  assert.equal(first.processTick(tick(1)).status, "FILLED");
  const persisted = JSON.stringify(first.snapshot());
  const { directory, databasePath } = persistedFixture(persisted, now);
  try {
    const result = await resetPaperWriterLease({ databasePath, now, write: () => {}, fetchFn: neverResponds, endpoint: "http://127.0.0.1:41731" });
    assert.equal(result.status, "CLEARED");
    assert.equal(readLease(databasePath), null, "the abandoned lease is gone");
    assert.equal(readState(databasePath), persisted, "recovery leaves the persisted PAPER account state byte for byte unchanged");

    const restarted = new PaperTradingExecutionLoop({ initialCapital, feeRate: 0, restoredState: JSON.parse(readState(databasePath)) });
    const before = restarted.snapshot();
    assert.equal(before.orders.length, 2);
    assert.equal(before.fills.length, 2);

    // Replay both already executed commands after the restart: each must be a duplicate and publish nothing.
    for (const sequence of [0, 1]) {
      assert.equal(restarted.processTick(tick(sequence)).status, "DUPLICATE", `replay ${sequence}`);
      assert.strictEqual(restarted.snapshot(), before, `replay ${sequence} must not change the snapshot`);
    }
    assert.equal(restarted.snapshot().orders.length, 2);
    assert.equal(restarted.snapshot().fills.length, 2);

    // Control: a genuinely new command still executes exactly once, so the duplicate check is not vacuous.
    assert.equal(restarted.processTick(tick(2)).status, "FILLED");
    assert.equal(restarted.snapshot().orders.length, 3);
    assert.equal(restarted.snapshot().fills.length, 3);
    assert.equal(restarted.processTick(tick(2)).status, "DUPLICATE");
    assert.equal(restarted.snapshot().fills.length, 3);
    const keys = restarted.snapshot().orders.map((order) => order.idempotencyKey);
    assert.equal(new Set(keys).size, keys.length, "no idempotency key appears twice");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("recovery that is refused (a serving runtime) leaves both the lease and the state, so no replay path opens", async () => {
  const now = 2_000_000;
  const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, feeRate: 0 });
  loop.processTick(tick(0));
  const persisted = JSON.stringify(loop.snapshot());
  const { directory, databasePath } = persistedFixture(persisted, now);
  try {
    const result = await resetPaperWriterLease({ databasePath, now, write: () => {}, fetchFn: async () => ({ ok: true }), endpoint: "http://127.0.0.1:41731" });
    assert.notEqual(result.status, "CLEARED");
    assert.notEqual(readLease(databasePath), null, "the lease row stays");
    assert.equal(readState(databasePath), persisted, "state unchanged");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("persisted state with its idempotency tombstones removed is refused at restore, not replayed", () => {
  const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, feeRate: 0 });
  assert.equal(loop.processTick(tick(0)).status, "FILLED");
  const damaged = JSON.parse(JSON.stringify(loop.snapshot()));
  damaged.processedIdempotencyKeys = [];
  assert.throws(() => new PaperTradingExecutionLoop({ initialCapital: 1_000_000, feeRate: 0, restoredState: damaged }), /idempotency ledger mismatch/);
});
