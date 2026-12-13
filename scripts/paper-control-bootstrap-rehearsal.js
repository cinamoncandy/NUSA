"use strict";
// Isolated rehearsal only. No path, production DB handle, operator command or network input.
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { initializeStopped } = require("./paper-control-offline.js");

if (require.main === module) {
  if (process.argv.length !== 2) throw new Error("REHEARSAL_ACCEPTS_NO_ARGUMENTS");
  const db = new SqliteDatabase(":memory:");
  try {
    const state = initializeStopped(db);
    console.log(JSON.stringify({ rehearsal: true, mode: state.mode, healthy: state.healthy, productionMutationAllowed: false }));
  } finally { db.close(); }
}

module.exports = { initializeStopped };
