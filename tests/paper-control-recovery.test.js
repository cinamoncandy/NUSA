"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { SqliteControlPlaneStore } = require("../dist/packages/storage/src/controlPlaneStore.js");
const { TransactionalControlCommandService } = require("../dist/apps/cloud/src/transactionalControlCommandService.js");
const { captureTargetIdentity, createLinuxWriterFence, recoverControlDatabase, recoverControlTables } = require("../scripts/paper-control-recovery.js");

function fixture(t, controls = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "control-recovery-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const targetPath = path.join(root, "cloud-state.db");
  const connection = new DatabaseSync(targetPath);
  connection.exec(`
    CREATE TABLE schema_migrations(id TEXT PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT);
    INSERT INTO schema_migrations VALUES ('008_cloud_dashboard_snapshots', 'synthetic', 'fixture');
    CREATE TABLE cloud_dashboard_snapshots(id INTEGER PRIMARY KEY, payload_json TEXT NOT NULL);
    INSERT INTO cloud_dashboard_snapshots VALUES (1, '{"fixture":true}');
  `);
  if (controls) {
    const db = adapter(connection);
    const service = new TransactionalControlCommandService(new SqliteControlPlaneStore(db), () => ({ healthy: true, observedAt: 150 }));
    service.initialize({ mode: "STOPPED", healthy: true, killSwitchActive: false });
    service.execute(150, command({ id: "resume", type: "RESUME_PAPER", issuedAt: 100 }));
    service.execute(170, command({ id: "stop", type: "EMERGENCY_STOP", issuedAt: 160 }));
  }
  connection.close();
  return { root, targetPath };
}

function adapter(connection) {
  return {
    connection,
    transaction(fn) {
      if (connection.isTransaction) return fn();
      connection.exec("BEGIN IMMEDIATE");
      try { const result = fn(); connection.exec("COMMIT"); return result; }
      catch (error) { if (connection.isTransaction) connection.exec("ROLLBACK"); throw error; }
    }
  };
}

function command(overrides = {}) {
  return { id: "resume", userId: "synthetic-owner", deviceId: "synthetic-device", type: "RESUME_PAPER",
    issuedAt: 100, expiresAt: 200, authStrength: "STRONG", reason: "synthetic test", ...overrides };
}

function apply(targetPath, backupDirectory, extra = {}) {
  return recoverControlDatabase({
    targetPath,
    expectedTarget: captureTargetIdentity(targetPath),
    backupDirectory,
    assertWriterFenced: () => true,
    ...extra
  });
}

function readControl(targetPath) {
  const connection = new DatabaseSync(targetPath, { readOnly: true });
  try {
    const db = adapter(connection);
    const store = new SqliteControlPlaneStore(db, "existing");
    const runtime = new TransactionalControlCommandService(store).verifyPersistedState();
    return { runtime, records: store.listAuditRecords() };
  } finally { connection.close(); }
}

test("unobserved history gets only stopped genesis after verified pre-backup; rerun is idempotent", t => {
  const { root, targetPath } = fixture(t);
  const before = fs.readFileSync(targetPath);
  const backupDirectory = path.join(root, "backup-1");
  let fences = 0;
  const result = recoverControlDatabase({ targetPath, expectedTarget: captureTargetIdentity(targetPath), backupDirectory,
    assertWriterFenced: () => { fences += 1; return true; } });
  assert.equal(result.result, "NO_CONTROL_HISTORY_OBSERVED_INITIALIZED_STOPPED");
  assert.equal(result.changed, true);
  assert.equal(result.mode, "STOPPED");
  assert.equal(result.healthy, false);
  assert.equal(result.killSwitchActive, false);
  assert.equal(result.auditRecordCount, 0);
  assert.equal(result.targetPinned, true);
  assert.equal(result.writerFenced, true);
  if (process.platform === "linux") assert.equal(result.backupMode, 0o600);
  assert.match(result.backupSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.backupSha256, createHash("sha256").update(fs.readFileSync(result.backupPath)).digest("hex"));
  assert.equal(result.paperOnly, true);
  assert.equal(result.liveAuthority, "NONE");
  assert.equal(result.serverCutoverAllowed, false);
  assert.equal(result.resumeAllowed, false);
  assert.ok(fences >= 4, "fence is rechecked before backup and inside the atomic transaction");
  const backup = new DatabaseSync(result.backupPath, { readOnly: true });
  try { assert.equal(backup.prepare("SELECT count(*) AS n FROM main.sqlite_schema WHERE name LIKE 'control_%'").get().n, 0); }
  finally { backup.close(); }
  assert.notDeepEqual(fs.readFileSync(targetPath), before);
  assert.deepEqual(readControl(targetPath), { runtime: { mode: "STOPPED", healthy: false, killSwitchActive: false }, records: [] });

  const targetAfterFirst = fs.readFileSync(targetPath);
  const second = apply(targetPath, path.join(root, "backup-2"));
  assert.equal(second.result, "EXISTING_STOPPED_GENESIS_VERIFIED");
  assert.equal(second.changed, false);
  assert.deepEqual(fs.readFileSync(targetPath), targetAfterFirst);
  assert.deepEqual(readControl(targetPath).records, []);
});

test("valid STOPPED history from a pinned backup is restored exactly without adding a stop event", t => {
  const { root, targetPath } = fixture(t);
  const historical = fixture(t, true);
  const sourceBefore = fs.readFileSync(historical.targetPath);
  const beforeState = readControl(historical.targetPath);
  assert.equal(beforeState.records.length, 2);
  const result = recoverControlDatabase({
    targetPath,
    expectedTarget: captureTargetIdentity(targetPath),
    backupDirectory: path.join(root, "history-backup"),
    historyBackups: [{ path: historical.targetPath, expectedIdentity: captureTargetIdentity(historical.targetPath) }],
    assertWriterFenced: () => true
  });
  assert.equal(result.result, "VERIFIED_STOPPED_HISTORY_RESTORED");
  assert.equal(result.changed, true);
  assert.equal(result.auditRecordCount, 2);
  assert.deepEqual(readControl(targetPath), beforeState);
  assert.deepEqual(fs.readFileSync(historical.targetPath), sourceBefore, "historical source is read only");
});

test("a discovered non-stopped historical backup blocks initialization and is never replayed", t => {
  const { root, targetPath } = fixture(t);
  const historical = fixture(t);
  const connection = new DatabaseSync(historical.targetPath);
  const db = adapter(connection);
  const service = new TransactionalControlCommandService(new SqliteControlPlaneStore(db), () => ({ healthy: true, observedAt: 180 }));
  service.initialize({ mode: "STOPPED", healthy: true, killSwitchActive: false });
  service.execute(180, command({ id: "resume", type: "RESUME_PAPER", issuedAt: 100, expiresAt: 200 }));
  connection.close();
  const before = fs.readFileSync(targetPath);
  assert.throws(() => recoverControlDatabase({
    targetPath,
    expectedTarget: captureTargetIdentity(targetPath),
    backupDirectory: path.join(root, "non-stopped-backup"),
    historyBackups: [{ path: historical.targetPath, expectedIdentity: captureTargetIdentity(historical.targetPath) }],
    assertWriterFenced: () => true
  }), /HISTORY_BACKUP_NOT_FAIL_CLOSED_STOPPED/);
  assert.deepEqual(fs.readFileSync(targetPath), before);
  assert.equal(fs.existsSync(path.join(root, "non-stopped-backup", "pre-recovery.db")), true);
});

test("partial control schema is refused and target is not changed", t => {
  const { root, targetPath } = fixture(t);
  const connection = new DatabaseSync(targetPath);
  connection.exec("CREATE TABLE control_runtime_state(singleton_id INTEGER PRIMARY KEY)");
  connection.close();
  const before = fs.readFileSync(targetPath);
  assert.throws(() => apply(targetPath, path.join(root, "partial-backup")), /PARTIAL_CONTROL_SCHEMA/);
  assert.deepEqual(fs.readFileSync(targetPath), before);
});

test("identity drift and a failed writer fence refuse before database mutation", t => {
  const { root, targetPath } = fixture(t);
  const expectedTarget = captureTargetIdentity(targetPath);
  const connection = new DatabaseSync(targetPath);
  connection.exec("INSERT INTO cloud_dashboard_snapshots VALUES (2, '{\"changed\":true}')");
  connection.close();
  assert.throws(() => recoverControlDatabase({ targetPath, expectedTarget, backupDirectory: path.join(root, "identity-backup"), assertWriterFenced: () => true }), /TARGET_IDENTITY_CHANGED/);
  assert.equal(fs.existsSync(path.join(root, "identity-backup")), false);
  assert.throws(() => apply(targetPath, path.join(root, "fence-backup"), { assertWriterFenced: () => false }), /WRITER_FENCE_REQUIRED/);
  assert.equal(fs.existsSync(path.join(root, "fence-backup")), false);
  const verify = new DatabaseSync(targetPath, { readOnly: true });
  try { assert.equal(verify.prepare("SELECT count(*) AS n FROM main.sqlite_schema WHERE name LIKE 'control_%'").get().n, 0); }
  finally { verify.close(); }
});

test("transactional failure rolls back both control DDL and genesis rows", () => {
  const connection = new DatabaseSync(":memory:");
  connection.exec(`CREATE TABLE schema_migrations(id TEXT PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT);
    INSERT INTO schema_migrations VALUES ('008_cloud_dashboard_snapshots', 'synthetic', 'fixture');
    CREATE TABLE cloud_dashboard_snapshots(id INTEGER PRIMARY KEY, payload_json TEXT NOT NULL);`);
  const failingConnection = new Proxy(connection, {
    get(target, key) {
      if (key === "prepare") return sql => {
        if (String(sql).includes("INSERT INTO control_runtime_state")) throw new Error("injected initialization failure");
        return target.prepare(sql);
      };
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  const database = adapter(failingConnection);
  try {
    assert.throws(() => recoverControlTables(database, () => true), /injected initialization failure/);
    assert.equal(connection.prepare("SELECT count(*) AS n FROM main.sqlite_schema WHERE substr(name,1,8)='control_'").get().n, 0);
    assert.equal(connection.isTransaction, false);
  } finally { connection.close(); }
});

test("direct table recovery refuses caller-injected unverified historical state", t => {
  const { targetPath } = fixture(t);
  const connection = new DatabaseSync(targetPath);
  const before = fs.readFileSync(targetPath);
  try {
    assert.throws(() => recoverControlTables(adapter(connection), () => true, {
      state: { mode: "STOPPED", healthy: false, killSwitchActive: false },
      rows: []
    }), /HISTORY_BACKUP_NOT_VERIFIED/);
    assert.deepEqual(fs.readFileSync(targetPath), before);
    assert.equal(connection.prepare("SELECT count(*) AS n FROM main.sqlite_schema WHERE substr(name,1,8)='control_'").get().n, 0);
  } finally { connection.close(); }
});

test("file procedure retains its preimage and rolls failed DDL back to the unchanged target", t => {
  const { root, targetPath } = fixture(t);
  const before = fs.readFileSync(targetPath);
  const backupDirectory = path.join(root, "rollback-backup");
  const openDatabase = filename => {
    const connection = new DatabaseSync(filename);
    return new Proxy(connection, {
      get(target, key) {
        if (key === "prepare") return sql => {
          if (String(sql).includes("INSERT INTO control_runtime_state")) throw new Error("injected file recovery failure");
          return target.prepare(sql);
        };
        const value = target[key];
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
  };
  assert.throws(() => apply(targetPath, backupDirectory, { openDatabase }), /injected file recovery failure/);
  assert.deepEqual(fs.readFileSync(targetPath), before);
  const backupPath = path.join(backupDirectory, "pre-recovery.db");
  assert.equal(fs.existsSync(backupPath), true, "verified pre-recovery snapshot remains available for operator rollback");
  const backup = new DatabaseSync(backupPath, { readOnly: true });
  try {
    assert.equal(backup.prepare("SELECT count(*) AS n FROM main.sqlite_schema WHERE substr(name,1,8)='control_'").get().n, 0);
    assert.equal(backup.prepare("SELECT count(*) AS n FROM cloud_dashboard_snapshots").get().n, 1);
  } finally { backup.close(); }
  const verify = new DatabaseSync(targetPath, { readOnly: true });
  try { assert.equal(verify.prepare("SELECT count(*) AS n FROM main.sqlite_schema WHERE substr(name,1,8)='control_'").get().n, 0); }
  finally { verify.close(); }
});

test("recovery refuses an existing invocation lock and Linux fence requires inactive service with no open DB handles", t => {
  const { root, targetPath } = fixture(t);
  const lockPath = `${targetPath}.control-recovery.lock`;
  fs.writeFileSync(lockPath, "another recovery is active\n", { mode: 0o600 });
  assert.throws(() => apply(targetPath, path.join(root, "locked-backup")), /EEXIST/);
  fs.unlinkSync(lockPath);
  assert.equal(fs.existsSync(path.join(root, "locked-backup")), false);

  const procRoot = path.join(root, "proc");
  const fdDir = path.join(procRoot, "424242", "fd");
  fs.mkdirSync(fdDir, { recursive: true });
  fs.symlinkSync(targetPath, path.join(fdDir, "7"));
  const fence = createLinuxWriterFence({
    procRoot,
    systemctl: "/synthetic/systemctl",
    platform: "linux",
    execFileSync: (_file, args) => {
      assert.deepEqual(args, ["show", "nusa.service", "-p", "ActiveState", "-p", "MainPID"]);
      return "ActiveState=inactive\nMainPID=0\n";
    }
  });
  assert.throws(() => fence({ targetIdentity: captureTargetIdentity(targetPath) }), /DATABASE_WRITER_OR_READER_STILL_OPEN/);
  fs.unlinkSync(path.join(fdDir, "7"));
  assert.equal(fence({ targetIdentity: captureTargetIdentity(targetPath) }), true);
  const activeFence = createLinuxWriterFence({ procRoot, platform: "linux", execFileSync: () => "ActiveState=active\nMainPID=99\n" });
  assert.throws(() => activeFence({ targetIdentity: captureTargetIdentity(targetPath) }), /SERVICE_NOT_STOPPED/);
  const unsupportedFence = createLinuxWriterFence({ platform: "win32" });
  assert.throws(() => unsupportedFence({ targetIdentity: captureTargetIdentity(targetPath) }), /LINUX_WRITER_FENCE_REQUIRED/);
});

test("invalid database integrity is rejected before schema application", t => {
  const { root, targetPath } = fixture(t);
  const connection = new DatabaseSync(targetPath);
  connection.exec("PRAGMA foreign_keys=OFF; CREATE TABLE fixture_child(id INTEGER REFERENCES cloud_dashboard_snapshots(id)); INSERT INTO fixture_child VALUES(999)");
  connection.close();
  assert.throws(() => apply(targetPath, path.join(root, "integrity-backup")), /FOREIGN_KEY_CHECK_FAILED/);
  const verify = new DatabaseSync(targetPath, { readOnly: true });
  try { assert.equal(verify.prepare("SELECT count(*) AS n FROM main.sqlite_schema WHERE substr(name,1,8)='control_'").get().n, 0); }
  finally { verify.close(); }
});
