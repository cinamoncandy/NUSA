const test = require("node:test");
const assert = require("node:assert/strict");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { SqliteControlPlaneStore } = require("../dist/packages/storage/src/controlPlaneStore.js");
const { TransactionalControlCommandService } = require("../dist/apps/cloud/src/transactionalControlCommandService.js");

const runtime = (overrides = {}) => ({ mode: "STOPPED", killSwitchActive: false, healthy: true, ...overrides });
const request = (overrides = {}) => ({
  id: "cmd-1",
  userId: "user-1",
  deviceId: "device-1",
  type: "RESUME_PAPER",
  issuedAt: 100,
  expiresAt: 200,
  authStrength: "STRONG",
  reason: "owner request",
  ...overrides
});

const fixture = () => {
  const db = new SqliteDatabase(":memory:");
  const store = new SqliteControlPlaneStore(db);
  const service = new TransactionalControlCommandService(store, () => ({ healthy: true, observedAt: 150 }));
  service.initialize(runtime());
  return { db, store, service };
};

test("persists an accepted command and reconstructs state after service restart", () => {
  const { db, store, service } = fixture();
  const result = service.execute(150, request());
  assert.equal(result.status, "ACCEPTED");
  assert.equal(store.load().runtime.mode, "PAPER");
  assert.equal(store.listAuditRecords().length, 1);

  const restarted = new TransactionalControlCommandService(new SqliteControlPlaneStore(db));
  restarted.verifyPersistedState();
  assert.equal(store.load().runtime.mode, "PAPER");
  db.close();
});

test("deduplicates a replayed command durably", () => {
  const { db, store, service } = fixture();
  service.execute(150, request());
  const duplicate = service.execute(160, request());
  assert.equal(duplicate.status, "DUPLICATE");
  assert.equal(store.load().runtime.mode, "PAPER");
  assert.equal(store.listAuditRecords().length, 2);
  service.verifyPersistedState();
  db.close();
});

test("persists emergency stop and kill switch atomically", () => {
  const { db, store, service } = fixture();
  service.execute(150, request());
  const stopped = service.execute(170, request({ id: "cmd-2", type: "EMERGENCY_STOP", issuedAt: 160, authStrength: "SESSION" }));
  assert.equal(stopped.status, "ACCEPTED");
  assert.equal(store.load().runtime.mode, "STOPPED");
  assert.equal(store.load().runtime.killSwitchActive, true);
  assert.equal(store.listAuditRecords().length, 2);
  db.close();
});

test("rolls back audit and runtime when audit persistence fails", () => {
  const { db, store, service } = fixture();
  db.connection.exec(`
    CREATE TRIGGER reject_control_audit BEFORE INSERT ON control_audit_records
    BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END;
  `);
  assert.throws(() => service.execute(150, request()), /forced audit failure/);
  assert.equal(store.listAuditRecords().length, 0);
  assert.deepEqual(store.load().runtime, runtime());
  db.close();
});

test("fails closed when persisted runtime is inconsistent with audit replay", () => {
  const { db, service } = fixture();
  db.connection.prepare("UPDATE control_runtime_state SET mode = 'PAPER' WHERE singleton_id = 1").run();
  assert.throws(() => service.verifyPersistedState(), /mode does not match/);
  assert.throws(() => service.execute(150, request()), /mode does not match/);
  db.close();
});

test("is deterministic for rejected commands and stores the rejection", () => {
  const { db, store, service } = fixture();
  const weak = request({ authStrength: "SESSION" });
  const result = service.execute(150, weak);
  assert.equal(result.status, "REJECTED");
  assert.equal(store.load().runtime.mode, "STOPPED");
  assert.equal(store.listAuditRecords()[0].event.status, "REJECTED");
  service.verifyPersistedState();
  db.close();
});

test("PAPER control veto survives feed recovery, process restart and invalid ledger", () => {
  const { createPaperControlOverlay } = require("../dist/apps/cloud/src/paperControlOverlay.js");
  const { db, service } = fixture();
  try {
    const fresh = { mode: "PAPER", overallHealth: "HEALTHY", killSwitchActive: false, issues: [] };
    const stale = { ...fresh, overallHealth: "DOWN", killSwitchActive: true, issues: ["Market data unavailable"] };
    const read = createPaperControlOverlay(db);
    assert.equal(read(fresh).mode, "STOPPED");
    assert.equal(service.execute(150, request()).status, "ACCEPTED");
    assert.equal(read(stale), stale);
    assert.equal(read(fresh), fresh);
    db.connection.exec("UPDATE control_runtime_state SET kill_switch_active=2");
    assert.equal(read(fresh).headline, "CONTROL_UNVERIFIABLE");
    db.connection.exec("UPDATE control_runtime_state SET kill_switch_active=0");
    assert.equal(service.execute(170, request({ id: "cmd-2", type: "EMERGENCY_STOP", issuedAt: 160, authStrength: "SESSION" })).status, "ACCEPTED");
    assert.ok(read(stale).issues.includes("Market data unavailable"));
    assert.equal(createPaperControlOverlay(db)(fresh).headline, "CONTROL_EMERGENCY_STOP");
    db.connection.exec("UPDATE control_runtime_state SET kill_switch_active=0");
    assert.equal(read(fresh).headline, "CONTROL_UNVERIFIABLE");
    assert.equal(read(fresh).killSwitchActive, true);
  } finally { db.close(); }
});

test("tampering with stored health cannot authorize resume without current independent health", () => {
  const db = new SqliteDatabase(":memory:");
  try {
    const store = new SqliteControlPlaneStore(db);
    const service = new TransactionalControlCommandService(store);
    service.initialize(runtime({ healthy: false }));
    db.connection.exec("UPDATE control_runtime_state SET healthy=1");
    assert.equal(service.execute(150, request()).status, "REJECTED");
    assert.equal(store.load().runtime.mode, "STOPPED");
  } finally { db.close(); }
});

test("stale, future, failing or unhealthy runtime samples veto resume without corrupting stored health", () => {
  for (const read of [
    () => ({ healthy: true, observedAt: 99 }),
    () => ({ healthy: true, observedAt: 151 }),
    () => ({ healthy: false, observedAt: 150 }),
    () => { throw new Error("unavailable"); },
  ]) {
    const { db, store } = fixture();
    try {
      const service = new TransactionalControlCommandService(store, read);
      assert.equal(service.execute(150, request()).status, "REJECTED");
      assert.equal(store.load().runtime.healthy, true);
      service.verifyPersistedState();
    } finally { db.close(); }
  }
});

test("restarted service rejects expired post-command health even while the request remains valid", () => {
  for (const [observedAt, expected] of [[1001, "REJECTED"], [30000, "REJECTED"], [30001, "ACCEPTED"]]) {
    const { db, store } = fixture();
    try {
      const restarted = new TransactionalControlCommandService(new SqliteControlPlaneStore(db), () => ({ healthy: true, observedAt }));
      assert.equal(restarted.execute(60000, request({ issuedAt: 1000, expiresAt: 61000 })).status, expected);
      assert.equal(store.load().runtime.mode, expected === "ACCEPTED" ? "PAPER" : "STOPPED");
    } finally { db.close(); }
  }
});

test("missing control tables after restart cannot erase a stop", () => {
  const { createPaperControlOverlay } = require("../dist/apps/cloud/src/paperControlOverlay.js");
  const { db } = fixture();
  try {
    const state = { mode: "PAPER", overallHealth: "HEALTHY", killSwitchActive: false, issues: [] };
    db.connection.exec("DROP TABLE control_runtime_state; DROP TABLE control_audit_records");
    assert.equal(createPaperControlOverlay(db)(state).headline, "CONTROL_UNVERIFIABLE");
  } finally { db.close(); }
});

test("required schema fails closed on a clean database; legacy stops being optional once provisioned", () => {
  const { createPaperControlOverlay } = require("../dist/apps/cloud/src/paperControlOverlay.js");
  const db = new SqliteDatabase(":memory:");
  const state = { mode: "PAPER", overallHealth: "HEALTHY", killSwitchActive: false, issues: [] };
  try {
    assert.equal(createPaperControlOverlay(db)(state).killSwitchActive, true);
    assert.equal(createPaperControlOverlay(db, "legacy")(state), state);
    new SqliteControlPlaneStore(db).initialize(runtime());
    db.connection.exec("DROP TABLE control_runtime_state; DROP TABLE control_audit_records");
    assert.equal(createPaperControlOverlay(db, "legacy")(state).headline, "CONTROL_UNVERIFIABLE");
  } finally { db.close(); }
});

test("repeated reads reuse verified replay, but audit corruption invalidates it", () => {
  const { createPaperControlOverlay } = require("../dist/apps/cloud/src/paperControlOverlay.js");
  const { db, service } = fixture();
  try {
    service.execute(150, request());
    const read = createPaperControlOverlay(db);
    const fresh = { mode: "PAPER", overallHealth: "HEALTHY", killSwitchActive: false, issues: [] };
    const stale = { ...fresh, killSwitchActive: true };
    const prepare = db.connection.prepare.bind(db.connection);
    let scans = 0;
    db.connection.prepare = sql => {
      if (sql.includes("FROM control_audit_records ORDER BY")) scans++;
      return prepare(sql);
    };
    assert.equal(read(fresh), fresh);
    assert.equal(read(stale), stale);
    assert.equal(scans, 1);
    db.connection.exec("UPDATE control_audit_records SET hash='bad'");
    assert.equal(read(fresh).headline, "CONTROL_UNVERIFIABLE");
    assert.equal(scans, 2);
  } finally { db.close(); }
});

test("a separate writer emergency stop invalidates replay across SQLite connections", () => {
  const { createPaperControlOverlay } = require("../dist/apps/cloud/src/paperControlOverlay.js");
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "control-revision-"));
  const file = path.join(dir, "control.sqlite");
  const writer = new SqliteDatabase(file);
  const reader = new SqliteDatabase(file);
  try {
    const { initializeStopped } = require("../scripts/paper-control-bootstrap-rehearsal.js");
    assert.throws(() => initializeStopped(writer), /MEMORY_ONLY/);
    assert.equal(writer.connection.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name GLOB 'control_*'").get().n, 0);
    const service = new TransactionalControlCommandService(new SqliteControlPlaneStore(writer), () => ({ healthy: true, observedAt: 150 }));
    service.initialize(runtime());
    service.execute(150, request());
    const read = createPaperControlOverlay(reader);
    const state = { mode: "PAPER", overallHealth: "HEALTHY", killSwitchActive: false, issues: [] };
    assert.equal(read(state), state);
    service.execute(170, request({ id: "stop", type: "EMERGENCY_STOP", issuedAt: 160 }));
    assert.equal(read(state).headline, "CONTROL_EMERGENCY_STOP");
  } finally {
    reader.close();
    writer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const restored of [10, null]) {
  test(`restart rejects older resume after restoring accepted time to ${restored}`, () => {
    const { db, store, service } = fixture();
    try {
      assert.equal(service.execute(145, request({ id: "pause", type: "PAUSE", issuedAt: 140 })).status, "ACCEPTED");
      db.connection.prepare("UPDATE control_runtime_state SET last_accepted_command_at = ?").run(restored);
      const restarted = new TransactionalControlCommandService(store, () => ({ healthy: true, observedAt: 150 }));
      assert.throws(() => restarted.execute(155, request({ issuedAt: 120 })), /command timestamp/);
      assert.throws(() => restarted.verifyPersistedState(), /command timestamp/);
      assert.equal(store.load().runtime.mode, "STOPPED");
      assert.equal(store.listAuditRecords().length, 1);
    } finally { db.close(); }
  });
}

test("legacy accepted event remains readable but cannot authorize commands even with a null stored time", () => {
  const { appendControlAuditEvent, replayControlAuditLedger } = require("../dist/apps/cloud/src/controlAuditLedger.js");
  const { db, store, service } = fixture();
  try {
    const records = appendControlAuditEvent([], {
      commandId: "legacy", userId: "owner", deviceId: "device", type: "PAUSE", status: "ACCEPTED",
      decidedAt: 145, reason: "command accepted", resultingMode: "STOPPED", cancelOpenOrders: false
    });
    assert.equal(replayControlAuditLedger(records).lastAcceptedCommandAt, null);
    store.appendAndSave(records[0], runtime());
    assert.throws(() => service.verifyPersistedState(), /command timestamp/);
    assert.throws(() => service.execute(155, request()), /command timestamp/);
  } finally { db.close(); }
});

test("legacy PAPER can transition only to a durable emergency stop after the last decision", () => {
  const { appendControlAuditEvent } = require("../dist/apps/cloud/src/controlAuditLedger.js");
  const { createPaperControlOverlay } = require("../dist/apps/cloud/src/paperControlOverlay.js");
  const { db, store } = fixture();
  try {
    const [old] = appendControlAuditEvent([], {
      commandId: "old", userId: "owner", deviceId: "device", type: "RESUME_PAPER", status: "ACCEPTED",
      decidedAt: 145, reason: "command accepted", resultingMode: "PAPER", cancelOpenOrders: false
    });
    store.appendAndSave(old, runtime({ mode: "PAPER", lastAcceptedCommandAt: 100 }));
    const service = new TransactionalControlCommandService(new SqliteControlPlaneStore(db), () => ({ healthy: true, observedAt: 150 }));
    assert.equal(service.initialize(runtime()), "EMERGENCY_STOP_ONLY");
    assert.throws(() => service.verifyPersistedState(), /legacy command timestamp/);
    const read = createPaperControlOverlay(db);
    const dashboard = { mode: "PAPER", issues: [] };
    assert.equal(read(dashboard).headline, "CONTROL_UNVERIFIABLE");
    const stop = request({ type: "EMERGENCY_STOP", issuedAt: 146 });
    for (const patch of [{ type: "RESUME_PAPER" }, { type: "PAUSE" }, { issuedAt: 145 }, { id: "old" }, { expiresAt: 149 }]) {
      assert.throws(() => service.execute(150, { ...stop, ...patch }));
    }
    assert.deepEqual(store.listAuditRecords(), [old]);
    db.connection.exec("CREATE TRIGGER block_stop BEFORE INSERT ON control_audit_records BEGIN SELECT RAISE(ABORT, 'blocked insert'); END;");
    assert.throws(() => service.execute(150, stop), /blocked insert/);
    assert.equal(read(dashboard).headline, "CONTROL_UNVERIFIABLE");
    db.connection.exec("DROP TRIGGER block_stop");
    assert.equal(service.execute(150, stop).status, "ACCEPTED");
    assert.equal(read(dashboard).headline, "CONTROL_EMERGENCY_STOP");
    assert.equal(store.listAuditRecords()[1].previousHash, old.hash);
    const restarted = new TransactionalControlCommandService(new SqliteControlPlaneStore(db), () => ({ healthy: true, observedAt: 155 }));
    assert.equal(restarted.initialize(runtime()), "VERIFIED");
    assert.equal(restarted.verifyPersistedState().lastAcceptedCommandAt, 146);
    assert.equal(restarted.execute(155, stop).status, "DUPLICATE");
    assert.equal(restarted.execute(155, request({ id: "resume", issuedAt: 151 })).status, "REJECTED");
    assert.equal(restarted.verifyPersistedState().killSwitchActive, true);
  } finally { db.close(); }
});

test("isolated missing-control rehearsal stops at verified genesis and never resets accepted stops", () => {
  const { initializeStopped } = require("../scripts/paper-control-bootstrap-rehearsal.js");
  const { createPaperControlOverlay } = require("../dist/apps/cloud/src/paperControlOverlay.js");
  const db = new SqliteDatabase(":memory:");
  try {
    const read = createPaperControlOverlay(db);
    const fresh = { mode: "PAPER", issues: [], killSwitchActive: false };
    assert.equal(read(fresh).headline, "CONTROL_UNVERIFIABLE");
    assert.deepEqual(initializeStopped(db), runtime({ healthy: false }));
    const store = new SqliteControlPlaneStore(db, "existing");
    assert.equal(store.listAuditRecords().length, 0);
    assert.equal(read(fresh).killSwitchActive, true);
    const service = new TransactionalControlCommandService(store, () => ({ healthy: true, observedAt: 150 }));
    assert.equal(service.execute(150, request()).status, "REJECTED");
    assert.equal(service.execute(160, request({ id: "stop", type: "EMERGENCY_STOP", issuedAt: 155 })).status, "ACCEPTED");
    const before = store.listAuditRecords();
    assert.throws(() => initializeStopped(db), /CONTROL_HISTORY/);
    assert.deepEqual(store.listAuditRecords(), before);
    assert.equal(new TransactionalControlCommandService(store).verifyPersistedState().killSwitchActive, true);
    assert.equal(read(fresh).headline, "CONTROL_EMERGENCY_STOP");
  } finally { db.close(); }
});

test("rehearsal refuses residual schema and rolls back failed DDL", () => {
  const { initializeStopped } = require("../scripts/paper-control-bootstrap-rehearsal.js");
  const db = new SqliteDatabase(":memory:");
  try {
    for (const name of ["control_plane_required_v1", "control_runtime_state", "control_audit_records"]) {
      db.connection.exec(`CREATE TABLE ${name}(id INTEGER)`);
      assert.throws(() => initializeStopped(db), /CONTROL_HISTORY/);
      db.connection.exec(`DROP TABLE ${name}`);
    }
    const sql = db.connection;
    const afterSchema = new Proxy(sql, { get(target, key) {
      if (key === "prepare") return (query) => {
        if (query.includes("INSERT INTO control_runtime_state")) throw new Error("interrupted genesis");
        return target.prepare(query);
      };
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    } });
    assert.throws(() => initializeStopped({ connection: afterSchema, transaction: db.transaction.bind(db) }), /interrupted genesis/);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name GLOB 'control_*'").get().n, 0);
  } finally { db.close(); }
});

test("the overlay says where a control record failed to verify, as a fixed code, and changes no decision (stage is observation only)", () => {
  const { createPaperControlOverlay } = require("../dist/apps/cloud/src/paperControlOverlay.js");
  const state = { mode: "PAPER", overallHealth: "HEALTHY", killSwitchActive: false, issues: [] };
  // A clean database in the required policy: the control tables were never provisioned.
  const clean = new SqliteDatabase(":memory:");
  try {
    const read = createPaperControlOverlay(clean);
    assert.equal(read.lastUnverifiableStage(), "NONE", "nothing has failed before the first read");
    assert.equal(read(state).headline, "CONTROL_UNVERIFIABLE");
    assert.equal(read.lastUnverifiableStage(), "TABLES_MISSING");
  } finally { clean.close(); }
  // A provisioned database whose ledger was corrupted: the tables exist but the record does not verify.
  const { db, service } = fixture();
  try {
    const read = createPaperControlOverlay(db);
    assert.equal(service.execute(150, request()).status, "ACCEPTED");
    read(state);
    assert.equal(read.lastUnverifiableStage(), "NONE", "a verified record clears the stage");
    db.connection.exec("UPDATE control_runtime_state SET kill_switch_active=2");
    assert.equal(read(state).headline, "CONTROL_UNVERIFIABLE");
    assert.equal(read.lastUnverifiableStage(), "VERIFY_PERSISTED_STATE");
    db.connection.exec("UPDATE control_runtime_state SET kill_switch_active=0");
    read(state);
    assert.equal(read.lastUnverifiableStage(), "NONE", "the stage follows the latest read");
  } finally { db.close(); }
});
