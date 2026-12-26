"use strict";

// Controlled SQLite recovery support. This module never stops or starts the
// service and has no production-host entry point. A caller must provide a
// writer-fence assertion and a previously captured target identity.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { SqliteControlPlaneStore } = require("../dist/packages/storage/src/controlPlaneStore.js");
const { TransactionalControlCommandService } = require("../dist/apps/cloud/src/transactionalControlCommandService.js");

const CONTROL_TABLES = Object.freeze([
  "control_plane_required_v1",
  "control_runtime_state",
  "control_audit_records"
]);
const GENESIS_HASH = "0".repeat(64);
const SIDECARS = Object.freeze(["-wal", "-journal"]);
const VERIFIED_HISTORY = Symbol("verified-control-history");

function hashFile(filename) {
  const hash = createHash("sha256");
  const fd = fs.openSync(filename, "r");
  const buffer = Buffer.alloc(1024 * 1024);
  try {
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read));
    return hash.digest("hex");
  } finally { fs.closeSync(fd); }
}

function inspectFile(filename) {
  const link = fs.lstatSync(filename);
  if (!link.isFile() || link.isSymbolicLink()) throw new Error("TARGET_NOT_REGULAR_FILE");
  const realPath = fs.realpathSync(filename);
  if (realPath !== filename) throw new Error("TARGET_PATH_NOT_CANONICAL");
  const stat = fs.statSync(filename);
  return Object.freeze({
    path: filename,
    dev: Number(stat.dev),
    ino: Number(stat.ino),
    size: Number(stat.size),
    mtimeMs: stat.mtimeMs,
    mode: stat.mode & 0o777,
    uid: stat.uid,
    gid: stat.gid,
    sha256: hashFile(filename)
  });
}

function assertParentDirectoryPinned(filename) {
  const parent = path.dirname(filename);
  if (fs.realpathSync(parent) !== parent) throw new Error("TARGET_PARENT_NOT_CANONICAL");
  const stat = fs.statSync(parent);
  // Node exposes meaningful POSIX write bits on Linux. On Windows the
  // synthesized mode is not an ACL check; production fencing is Linux-only.
  if (!stat.isDirectory() || (process.platform === "linux" && (stat.mode & 0o022) !== 0)) {
    throw new Error("TARGET_PARENT_DIRECTORY_NOT_PRIVATE");
  }
}

function captureTargetIdentity(targetPath) {
  if (typeof targetPath !== "string" || !path.isAbsolute(targetPath) || path.resolve(targetPath) !== targetPath) {
    throw new Error("TARGET_PATH_REQUIRED_AS_ABSOLUTE_CANONICAL_PATH");
  }
  const files = [inspectFile(targetPath)];
  for (const suffix of SIDECARS) {
    const sidecar = targetPath + suffix;
    try { files.push(inspectFile(sidecar)); }
    catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
  }
  return Object.freeze({ version: 1, path: targetPath, files: Object.freeze(files) });
}

function stableIdentity(identity) {
  return JSON.stringify({
    version: identity.version,
    path: identity.path,
    files: identity.files.map(file => ({
      path: file.path, dev: file.dev, ino: file.ino, size: file.size, mtimeMs: file.mtimeMs,
      mode: file.mode, uid: file.uid, gid: file.gid, sha256: file.sha256
    }))
  });
}

function assertIdentity(targetPath, expected) {
  if (expected == null || expected.version !== 1 || expected.path !== targetPath || !Array.isArray(expected.files)) {
    throw new Error("TARGET_IDENTITY_REQUIRED");
  }
  if (stableIdentity(captureTargetIdentity(targetPath)) !== stableIdentity(expected)) {
    throw new Error("TARGET_IDENTITY_CHANGED");
  }
}

function assertTargetPinned(targetPath, expected) {
  if (fs.realpathSync(targetPath) !== targetPath) throw new Error("TARGET_PATH_NOT_CANONICAL");
  const stat = fs.statSync(targetPath);
  const main = expected?.files?.find(file => file.path === targetPath);
  if (main == null || Number(stat.dev) !== main.dev || Number(stat.ino) !== main.ino) {
    throw new Error("TARGET_IDENTITY_CHANGED");
  }
}

function quoteSqliteText(value) { return `'${String(value).replaceAll("'", "''")}'`; }

function verifyIntegrity(connection) {
  const integrity = connection.prepare("PRAGMA integrity_check").all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new Error("INTEGRITY_FAILED");
  if (connection.prepare("PRAGMA foreign_key_check").get() !== undefined) throw new Error("FOREIGN_KEY_CHECK_FAILED");
}

function assertNusaDashboardDatabase(connection) {
  const dashboard = connection.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='cloud_dashboard_snapshots'").get();
  const migrations = connection.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='schema_migrations'").get();
  if (!dashboard || !migrations) throw new Error("UNRECOGNIZED_TARGET_DATABASE");
  const migration = connection.prepare("SELECT 1 FROM schema_migrations WHERE id = '008_cloud_dashboard_snapshots'").get();
  if (!migration) throw new Error("UNRECOGNIZED_TARGET_DATABASE");
  const attached = connection.prepare("PRAGMA database_list").all();
  if (attached.some(row => row.name !== "main" && row.name !== "temp")) throw new Error("ATTACHED_DATABASE_NOT_ALLOWED");
}

function inspectControlSchema(connection) {
  const objects = connection.prepare(`
    SELECT type, name, tbl_name FROM main.sqlite_schema
    WHERE substr(lower(name), 1, 8) = 'control_'
       OR substr(lower(tbl_name), 1, 8) = 'control_'
    ORDER BY type, name
  `).all();
  const tableNames = objects.filter(row => row.type === "table").map(row => String(row.name)).sort();
  if (objects.length === 0) return "MISSING";
  if (tableNames.some(name => !CONTROL_TABLES.includes(name))) throw new Error("UNKNOWN_CONTROL_SCHEMA_REQUIRES_REVIEW");
  if (CONTROL_TABLES.some(name => !tableNames.includes(name))) throw new Error("PARTIAL_CONTROL_SCHEMA_REQUIRES_REVIEW");
  const unexpected = objects.filter(row => row.type === "trigger" ||
    (row.type === "index" && !String(row.name).startsWith("sqlite_autoindex_")));
  if (unexpected.length) throw new Error("UNEXPECTED_CONTROL_SCHEMA_OBJECT_REQUIRES_REVIEW");
  // Ask the canonical store implementation to materialize its own schema in
  // memory, then compare SQLite's stored definitions. This checks constraints
  // and uniqueness as well as column names without duplicating the DDL here.
  const canonicalConnection = new DatabaseSync(":memory:");
  try {
    new SqliteControlPlaneStore(databaseAdapter(canonicalConnection));
    const canonical = canonicalConnection.prepare(`SELECT name, sql FROM main.sqlite_schema
      WHERE type='table' AND name IN (${CONTROL_TABLES.map(quoteSqliteText).join(",")}) ORDER BY name`).all();
    const actual = connection.prepare(`SELECT name, sql FROM main.sqlite_schema
      WHERE type='table' AND name IN (${CONTROL_TABLES.map(quoteSqliteText).join(",")}) ORDER BY name`).all();
    if (JSON.stringify(actual) !== JSON.stringify(canonical)) throw new Error("CONTROL_SCHEMA_SHAPE_REQUIRES_REVIEW");
  } finally { canonicalConnection.close(); }
  return "COMPLETE";
}

function inspectHistoricalBackup(filename, expectedIdentity) {
  if (typeof filename !== "string" || !path.isAbsolute(filename) || path.resolve(filename) !== filename) {
    throw new Error("HISTORY_BACKUP_PATH_REQUIRED_AS_ABSOLUTE_PATH");
  }
  assertIdentity(filename, expectedIdentity);
  const connection = new DatabaseSync(filename, { readOnly: true });
  try {
    connection.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0");
    assertNusaDashboardDatabase(connection);
    verifyIntegrity(connection);
    const schema = inspectControlSchema(connection);
    if (schema === "MISSING") return undefined;
    const store = new SqliteControlPlaneStore(databaseAdapter(connection), "existing");
    const state = new TransactionalControlCommandService(store).verifyPersistedState();
    const rows = connection.prepare(`SELECT sequence, previous_hash, event_json, hash FROM control_audit_records
      ORDER BY sequence ASC`).all();
    if (state.mode !== "STOPPED") throw new Error("HISTORY_BACKUP_NOT_FAIL_CLOSED_STOPPED");
    if (rows.length === 0) throw new Error("HISTORY_BACKUP_HAS_NO_VERIFIABLE_HISTORY");
    assertIdentity(filename, expectedIdentity);
    return Object.freeze({
      [VERIFIED_HISTORY]: true,
      filename,
      expectedIdentity,
      state,
      rows: Object.freeze(rows.map(row => Object.freeze({ ...row })))
    });
  } finally { connection.close(); }
}

function historyFingerprint(history) {
  return JSON.stringify({ state: history.state, rows: history.rows });
}

function databaseAdapter(connection) {
  return Object.freeze({
    connection,
    transaction(fn) {
      if (connection.isTransaction) return fn();
      connection.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        connection.exec("COMMIT");
        return result;
      } catch (error) {
        if (connection.isTransaction) connection.exec("ROLLBACK");
        throw error;
      }
    }
  });
}

function recoverControlTables(database, assertWriterFenced, historical = undefined) {
  if (typeof assertWriterFenced !== "function") throw new Error("WRITER_FENCE_REQUIRED");
  if (historical !== undefined && historical?.[VERIFIED_HISTORY] !== true) {
    throw new Error("HISTORY_BACKUP_NOT_VERIFIED");
  }
  const connection = database.connection;
  assertNusaDashboardDatabase(connection);
  verifyIntegrity(connection);
  return database.transaction(() => {
    if (assertWriterFenced("pre-mutation") !== true) throw new Error("WRITER_FENCE_REQUIRED");
    const schema = inspectControlSchema(connection);
    const store = schema === "COMPLETE"
      ? new SqliteControlPlaneStore(database, "existing")
      : undefined;
    if (schema === "COMPLETE") {
      const service = new TransactionalControlCommandService(store);
      const state = service.verifyPersistedState();
      const records = store.listAuditRecords();
      if (assertWriterFenced("post-verification") !== true) throw new Error("WRITER_FENCE_REQUIRED");
      return Object.freeze({
        result: records.length > 0 ? "EXISTING_CONTROL_HISTORY_VERIFIED" : "EXISTING_STOPPED_GENESIS_VERIFIED",
        mode: state.mode,
        healthy: state.healthy,
        killSwitchActive: state.killSwitchActive,
        auditRecordCount: records.length,
        changed: false
      });
    }

    if (historical !== undefined) {
      const initialized = new SqliteControlPlaneStore(database, "initialize");
      initialized.initialize(historical.state);
      const insert = connection.prepare(`INSERT INTO control_audit_records
        (sequence, previous_hash, event_json, hash) VALUES (?, ?, ?, ?)`);
      for (const row of historical.rows) insert.run(row.sequence, row.previous_hash, row.event_json, row.hash);
      connection.prepare("UPDATE control_runtime_state SET ledger_hash = ? WHERE singleton_id = 1")
        .run(historical.rows[historical.rows.length - 1].hash);
      const restored = new SqliteControlPlaneStore(database, "existing");
      const state = new TransactionalControlCommandService(restored).verifyPersistedState();
      const records = restored.listAuditRecords();
      if (state.mode !== "STOPPED" || records.length !== historical.rows.length) {
        throw new Error("RESTORED_HISTORY_VERIFICATION_FAILED");
      }
      verifyIntegrity(connection);
      if (assertWriterFenced("post-verification") !== true) throw new Error("WRITER_FENCE_REQUIRED");
      return Object.freeze({ result: "VERIFIED_STOPPED_HISTORY_RESTORED", mode: state.mode, healthy: state.healthy,
        killSwitchActive: state.killSwitchActive, auditRecordCount: records.length, changed: true });
    }

    // Only the no-observed-history case may create genesis. The audited
    // history remains empty: initialization never invents a stop event.
    const initialized = new SqliteControlPlaneStore(database, "initialize");
    const service = new TransactionalControlCommandService(initialized);
    service.initialize({ mode: "STOPPED", healthy: false, killSwitchActive: false });
    const existing = new SqliteControlPlaneStore(database, "existing");
    const state = new TransactionalControlCommandService(existing).verifyPersistedState();
    const records = existing.listAuditRecords();
    const persisted = existing.load();
    if (state.mode !== "STOPPED" || state.healthy || state.killSwitchActive ||
        state.lastAcceptedCommandAt !== undefined || records.length !== 0 || persisted?.ledgerHash !== GENESIS_HASH) {
      throw new Error("STOPPED_GENESIS_VERIFICATION_FAILED");
    }
    verifyIntegrity(connection);
    if (assertWriterFenced("post-verification") !== true) throw new Error("WRITER_FENCE_REQUIRED");
    return Object.freeze({
      result: "NO_CONTROL_HISTORY_OBSERVED_INITIALIZED_STOPPED",
      mode: state.mode,
      healthy: state.healthy,
      killSwitchActive: state.killSwitchActive,
      auditRecordCount: records.length,
      changed: true
    });
  });
}

function createLinuxWriterFence(options = {}) {
  const serviceName = options.serviceName ?? "nusa.service";
  const procRoot = options.procRoot ?? "/proc";
  const systemctl = options.systemctl ?? "/usr/bin/systemctl";
  const exec = options.execFileSync ?? execFileSync;
  const platform = options.platform ?? process.platform;
  return ({ targetIdentity }) => {
    if (platform !== "linux") throw new Error("LINUX_WRITER_FENCE_REQUIRED");
    let status;
    try {
      status = exec(systemctl, ["show", serviceName, "-p", "ActiveState", "-p", "MainPID"], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000
      });
    } catch { throw new Error("SERVICE_FENCE_UNVERIFIABLE"); }
    if (!/^ActiveState=(?:inactive|failed)$/m.test(status) || !/^MainPID=0$/m.test(status)) {
      throw new Error("SERVICE_NOT_STOPPED");
    }
    const wanted = new Set(targetIdentity.files.map(file => `${file.dev}:${file.ino}`));
    let pids;
    try { pids = fs.readdirSync(procRoot); } catch { throw new Error("PROCESS_FENCE_UNVERIFIABLE"); }
    for (const pid of pids) {
      if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
      const fdDir = path.join(procRoot, pid, "fd");
      let fds;
      try { fds = fs.readdirSync(fdDir); }
      catch (error) {
        if (error?.code === "ENOENT" || error?.code === "ESRCH") continue;
        throw new Error("PROCESS_FENCE_UNVERIFIABLE");
      }
      for (const fd of fds) {
        try {
          const stat = fs.statSync(path.join(fdDir, fd));
          if (wanted.has(`${Number(stat.dev)}:${Number(stat.ino)}`)) throw new Error("DATABASE_WRITER_OR_READER_STILL_OPEN");
        } catch (error) {
          if (error?.message === "DATABASE_WRITER_OR_READER_STILL_OPEN") throw error;
          if (error?.code === "ENOENT" || error?.code === "ESRCH") continue;
          throw new Error("PROCESS_FENCE_UNVERIFIABLE");
        }
      }
    }
    return true;
  };
}

function fsyncFile(filename) {
  // Windows runners validate the synthetic transaction path only. The live
  // writer fence and durable backup procedure are intentionally Linux-only.
  if (process.platform !== "linux") return;
  const fd = fs.openSync(filename, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function fsyncDirectory(directory) {
  // Directory handles are not fsync-able on Windows. The recovery fence is
  // Linux-only; Windows executes synthetic tests only.
  if (process.platform !== "linux") return;
  const fd = fs.openSync(directory, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function createPreRecoveryBackup(connection, directory) {
  if (typeof directory !== "string" || !path.isAbsolute(directory) || path.resolve(directory) !== directory) {
    throw new Error("BACKUP_DIRECTORY_REQUIRED_AS_ABSOLUTE_PATH");
  }
  const parent = path.dirname(directory);
  if (fs.realpathSync(parent) !== parent) throw new Error("BACKUP_PARENT_NOT_CANONICAL");
  fs.mkdirSync(directory, { mode: 0o700 });
  const stat = fs.statSync(directory);
  if (process.platform === "linux" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.geteuid())) {
    throw new Error("BACKUP_DIRECTORY_NOT_PRIVATE");
  }
  const backupPath = path.join(directory, "pre-recovery.db");
  connection.exec(`VACUUM INTO ${quoteSqliteText(backupPath)}`);
  fs.chmodSync(backupPath, 0o600);
  fsyncFile(backupPath);
  const backup = new DatabaseSync(backupPath, { readOnly: true });
  try { backup.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON"); verifyIntegrity(backup); }
  finally { backup.close(); }
  fsyncDirectory(directory);
  return Object.freeze({ path: backupPath, sha256: hashFile(backupPath), mode: fs.statSync(backupPath).mode & 0o777 });
}

function recoverControlDatabase(input) {
  const { targetPath, expectedTarget, backupDirectory, assertWriterFenced, historyBackups = [] } = input ?? {};
  const openDatabase = input?.openDatabase ?? (filename => new DatabaseSync(filename));
  if (typeof assertWriterFenced !== "function") throw new Error("WRITER_FENCE_REQUIRED");
  assertParentDirectoryPinned(targetPath);
  assertIdentity(targetPath, expectedTarget);
  const lockPath = `${targetPath}.control-recovery.lock`;
  let lock;
  let lockAcquired = false;
  let connection;
  try {
    lock = fs.openSync(lockPath, "wx", 0o600);
    lockAcquired = true;
    fs.writeFileSync(lock, `${JSON.stringify({ pid: process.pid, target: expectedTarget.path, dev: expectedTarget.files[0].dev, ino: expectedTarget.files[0].ino })}\n`);
    fs.fsyncSync(lock);
    assertIdentity(targetPath, expectedTarget);
    if (assertWriterFenced({ targetIdentity: expectedTarget }) !== true) throw new Error("WRITER_FENCE_REQUIRED");
    connection = openDatabase(targetPath);
    connection.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0");
    const database = databaseAdapter(connection);
    assertNusaDashboardDatabase(connection);
    verifyIntegrity(connection);
    const backup = createPreRecoveryBackup(connection, backupDirectory);
    assertIdentity(targetPath, expectedTarget);
    if (assertWriterFenced({ targetIdentity: expectedTarget }) !== true) throw new Error("WRITER_FENCE_REQUIRED");
    if (!Array.isArray(historyBackups)) throw new Error("HISTORY_BACKUP_LIST_REQUIRED");
    const candidates = historyBackups.map(candidate => {
      if (candidate == null || typeof candidate !== "object") throw new Error("HISTORY_BACKUP_ENTRY_INVALID");
      return inspectHistoricalBackup(candidate.path, candidate.expectedIdentity);
    }).filter(Boolean);
    if (candidates.length > 1 && candidates.some(candidate => historyFingerprint(candidate) !== historyFingerprint(candidates[0]))) {
      throw new Error("HISTORY_BACKUPS_DISAGREE_REQUIRES_REVIEW");
    }
    const historical = candidates[0];
    const result = recoverControlTables(database, phase => {
      assertParentDirectoryPinned(targetPath);
      if (phase === "pre-mutation") assertIdentity(targetPath, expectedTarget);
      else assertTargetPinned(targetPath, expectedTarget);
      return assertWriterFenced({ targetIdentity: expectedTarget });
    }, historical);
    return Object.freeze({ ...result, targetPinned: true, writerFenced: true, backupPath: backup.path,
      backupSha256: backup.sha256, backupMode: backup.mode, paperOnly: true, liveAuthority: "NONE",
      historyBackupSourcesChecked: historyBackups.length, verifiedHistorySourceCount: candidates.length,
      serverCutoverAllowed: false, resumeAllowed: false });
  } catch (error) {
    // SQLite DDL and genesis writes are enclosed in BEGIN IMMEDIATE; throwing
    // from recoverControlTables rolls all of them back. The verified preimage
    // is intentionally retained for operator-led rollback/review.
    throw error;
  } finally {
    if (connection?.isOpen) connection.close();
    if (lock !== undefined) fs.closeSync(lock);
    if (lockAcquired) {
      try { fs.unlinkSync(lockPath); } catch (error) { if (error?.code !== "ENOENT") throw error; }
    }
  }
}

module.exports = {
  captureTargetIdentity,
  createLinuxWriterFence,
  inspectControlSchema,
  inspectHistoricalBackup,
  recoverControlTables,
  recoverControlDatabase
};
