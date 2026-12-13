"use strict";
// Isolated rehearsal only. No path, production DB handle, operator command or network input.
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { SqliteControlPlaneStore } = require("../dist/packages/storage/src/controlPlaneStore.js");
const { TransactionalControlCommandService } = require("../dist/apps/cloud/src/transactionalControlCommandService.js");

function initializeStopped(db) {
  const schemas = db.connection.prepare("PRAGMA database_list").all();
  if (schemas[0]?.name !== "main" || schemas.some(row => row.file !== "" || !["main", "temp"].includes(row.name))) {
    throw new Error("REHEARSAL_MEMORY_ONLY");
  }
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

if (require.main === module) {
  if (process.argv.length !== 2) throw new Error("REHEARSAL_ACCEPTS_NO_ARGUMENTS");
  const db = new SqliteDatabase(":memory:");
  try {
    const state = initializeStopped(db);
    console.log(JSON.stringify({ rehearsal: true, mode: state.mode, healthy: state.healthy, productionMutationAllowed: false }));
  } finally { db.close(); }
}

module.exports = { initializeStopped };
