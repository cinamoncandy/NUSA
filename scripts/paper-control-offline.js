"use strict";
// CLI accepts only an offline snapshot and a NEW directory. No in-place installation.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { SqliteControlPlaneStore } = require("../dist/packages/storage/src/controlPlaneStore.js");
const { TransactionalControlCommandService } = require("../dist/apps/cloud/src/transactionalControlCommandService.js");

function initializeGenesis(db) {
  return db.transaction(() => {
    if (db.connection.prepare("SELECT 1 FROM sqlite_temp_schema LIMIT 1").get()) throw new Error("TEMP_SCHEMA_PRESENT");
    const dashboard = db.connection.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='cloud_dashboard_snapshots'").get();
    if (!dashboard) throw new Error("DASHBOARD_REQUIRED");
    const history = db.connection.prepare("SELECT 1 FROM main.sqlite_schema WHERE lower(name) GLOB 'control_*' LIMIT 1").get();
    if (history) throw new Error("CONTROL_HISTORY_REQUIRES_REVIEW");

    const service = new TransactionalControlCommandService(new SqliteControlPlaneStore(db));
    // Health cannot be inferred from an empty history. No implicit resume.
    service.initialize({ mode: "STOPPED", healthy: false, killSwitchActive: false });
    const store = new SqliteControlPlaneStore(db, "existing");
    const state = new TransactionalControlCommandService(store).verifyPersistedState();
    if (state.mode !== "STOPPED" || state.healthy || state.killSwitchActive ||
        state.lastAcceptedCommandAt !== undefined || store.listAuditRecords().length !== 0) {
      throw new Error("CONTROL_GENESIS_INVALID");
    }
    return state;
  });
}

function initializeStopped(db) {
  const schemas = db.connection.prepare("PRAGMA database_list").all();
  if (schemas[0]?.name !== "main" || schemas.some(row => row.file !== "" || !["main", "temp"].includes(row.name))) {
    throw new Error("REHEARSAL_MEMORY_ONLY");
  }
  return initializeGenesis(db);
}

function requireStandalone(src) {
  if (["-wal", "-shm", "-journal"].some(suffix => fs.existsSync(src + suffix))) throw new Error("SIDECAR_PRESENT");
}

function hashFile(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, "r");
  try {
    let n;
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, n));
    return hash.digest("hex");
  } finally { fs.closeSync(fd); }
}

function verifyIntegrity(connection) {
  const rows = connection.prepare("PRAGMA integrity_check(1)").all();
  if (rows.length !== 1 || rows[0].integrity_check !== "ok" ||
      connection.prepare("PRAGMA foreign_key_check").get()) throw new Error("INTEGRITY_FAILED");
}

function onCopy(file, readOnly) {
  const connection = new DatabaseSync(file, { readOnly });
  try {
    connection.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON");
    const db = { connection, transaction(fn) {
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
    } };
    verifyIntegrity(connection);
    if (readOnly) {
      const store = new SqliteControlPlaneStore(db, "existing");
      const state = new TransactionalControlCommandService(store).verifyPersistedState();
      if (state.mode !== "STOPPED" || state.healthy || state.killSwitchActive ||
          state.lastAcceptedCommandAt !== undefined || store.listAuditRecords().length) throw new Error("REOPEN_FAILED");
      return;
    }
    const migration = connection.prepare("SELECT 1 FROM schema_migrations WHERE id = '008_cloud_dashboard_snapshots'").get();
    if (!migration) throw new Error("UNRECOGNIZED_SOURCE");
    // Only the private copy may change journal mode. A read-only WAL reopen
    // can create sidecars and would not prove a standalone handoff.
    if (connection.prepare("PRAGMA journal_mode=DELETE").get().journal_mode !== "delete") {
      throw new Error("STANDALONE_REQUIRED");
    }
    initializeGenesis(db);
  } finally { connection.close(); }
}

function prepareCandidate(src, out, digest) {
  const name = path.basename(src);
  if (!/^(daily|weekly)-cloud-state-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.db$/.test(name) ||
      !path.isAbsolute(src) || !path.isAbsolute(out) || path.resolve(out) !== out || !/^[a-f0-9]{64}$/.test(digest) ||
      fs.realpathSync(src) !== src || fs.realpathSync(path.dirname(out)) !== path.dirname(out) ||
      !fs.lstatSync(src).isFile() || !fs.lstatSync(src + ".sha256").isFile() ||
      fs.readFileSync(src + ".sha256", "utf8") !== digest + "  " + name + "\n") throw new Error("INVALID_SOURCE");
  requireStandalone(src);
  fs.mkdirSync(out, { mode: 0o700 });
  const staged = path.join(out, "pending.db");
  const target = path.join(out, "stopped.db");
  try {
    fs.copyFileSync(src, staged, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(staged, 0o600);
    requireStandalone(src);
    if (hashFile(staged) !== digest) throw new Error("DIGEST_MISMATCH");
    onCopy(staged, false);
    requireStandalone(staged);
    onCopy(staged, true);
    requireStandalone(staged);
    const sha256 = hashFile(staged);
    fs.renameSync(staged, target);
    return { result: "STOPPED_COPY_VERIFIED", sha256, productionMutationAllowed: false };
  } catch (error) {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(staged + suffix, { force: true });
    fs.rmdirSync(out);
    throw error;
  }
}

if (require.main === module) {
  try {
    if (process.argv.length !== 5) throw new Error("INVALID_ARGUMENTS");
    console.log(JSON.stringify(prepareCandidate(...process.argv.slice(2))));
  } catch {
    console.log(JSON.stringify({ result: "BLOCKED", productionMutationAllowed: false }));
    process.exitCode = 1;
  }
}
module.exports = { initializeStopped, prepareCandidate };
