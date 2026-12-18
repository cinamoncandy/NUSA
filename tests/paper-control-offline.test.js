"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
const { prepareCandidate } = require("../scripts/paper-control-offline.js");

function fixture(t, extra = "") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "control-copy-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, "daily-cloud-state-2026-12-12T00-00-00-000Z.db");
  const out = path.join(root, "candidate");
  const db = new SqliteDatabase(src);
  try {
    db.connection.exec("CREATE TABLE fixture_ledger(id INTEGER PRIMARY KEY, net INTEGER); INSERT INTO fixture_ledger VALUES(1, -123);" + extra);
  } finally { db.close(); }
  const original = fs.readFileSync(src);
  const digest = createHash("sha256").update(original).digest("hex");
  fs.writeFileSync(src + ".sha256", digest + "  " + path.basename(src) + "\n");
  return { src, out, original, digest };
}

test("sealed copy reopens stopped, preserves source and ledger and refuses destination reuse", t => {
  const { src, out, original, digest } = fixture(t);
  const result = prepareCandidate(src, out, digest);
  assert.equal(result.result, "STOPPED_COPY_VERIFIED");
  assert.deepEqual(fs.readdirSync(out), ["stopped.db"]);
  assert.equal(result.sha256, createHash("sha256").update(fs.readFileSync(path.join(out, "stopped.db"))).digest("hex"));
  assert.throws(() => prepareCandidate(src, out, digest));
  assert.deepEqual(fs.readFileSync(src), original);
  const db = new DatabaseSync(path.join(out, "stopped.db"), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT net FROM fixture_ledger").get().net, -123);
    assert.equal(db.prepare("SELECT count(*) AS n FROM control_audit_records").get().n, 0);
    assert.deepEqual({ ...db.prepare("SELECT mode, healthy, last_accepted_command_at FROM control_runtime_state").get() },
      { mode: "STOPPED", healthy: 0, last_accepted_command_at: null });
  } finally { db.close(); }
});

test("independent digest, manifest and standalone snapshot are all required", t => {
  const { src, out, digest } = fixture(t);
  assert.throws(() => prepareCandidate(src, out, "0".repeat(64)));
  const manifest = fs.readFileSync(src + ".sha256");
  fs.writeFileSync(src + ".sha256", digest + "  other.db\n");
  assert.throws(() => prepareCandidate(src, out, digest));
  fs.writeFileSync(src + ".sha256", manifest);
  fs.writeFileSync(src + "-wal", "");
  assert.throws(() => prepareCandidate(src, out, digest));
  fs.unlinkSync(src + "-wal");
  fs.appendFileSync(src, "tamper");
  assert.throws(() => prepareCandidate(src, out, digest));
  assert.equal(fs.existsSync(out), false);
});

for (const sql of ["CREATE TABLE CONTROL_archived_v0(x)", "DROP TABLE cloud_dashboard_snapshots",
  "PRAGMA foreign_keys=OFF; CREATE TABLE orphan(id INTEGER REFERENCES fixture_ledger(id)); INSERT INTO orphan VALUES(9)",
  "CREATE TABLE control_audit_records(x)"]) {
  test("refuses incompatible snapshot " + sql, t => {
    const { src, out, original, digest } = fixture(t, sql);
    assert.throws(() => prepareCandidate(src, out, digest));
    assert.equal(fs.existsSync(out), false);
    assert.deepEqual(fs.readFileSync(src), original);
  });
}

test("existing backup helper output feeds the offline CLI without altering the input DB", t => {
  const { execFileSync } = require("node:child_process");
  const { src, out, original } = fixture(t);
  const env = { ...process.env, NUSA_DB: src, NUSA_BACKUP_DIR: out + "-backups", NUSA_DRY_RUN: "0" };
  const backup = JSON.parse(execFileSync(process.execPath, [require.resolve("../scripts/sqlite-backup.js")], { env, encoding: "utf8" }));
  const result = JSON.parse(execFileSync(process.execPath, [require.resolve("../scripts/paper-control-offline.js"),
    backup.output, out, backup.sha256], { encoding: "utf8" }));
  assert.equal(result.result, "STOPPED_COPY_VERIFIED");
  assert.equal(result.productionMutationAllowed, false);
  assert.deepEqual(fs.readFileSync(src), original);
});
