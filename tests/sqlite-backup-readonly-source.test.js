const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");

const script = path.resolve(__dirname, "..", "scripts", "sqlite-backup.js");

// Reproduces the production failure deterministically on any platform:
// opening the database succeeds, but WAL checkpoint throws SQLITE_READONLY
// ("attempt to write a readonly database"), exactly as observed when the
// backup process lacks write access to the source database files.
const FAULT_HOOK = `
const { DatabaseSync } = require("node:sqlite");
const originalExec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql, ...args) {
  if (/wal_checkpoint/i.test(String(sql))) {
    const error = new Error("attempt to write a readonly database");
    error.code = "ERR_SQLITE_ERROR";
    throw error;
  }
  return Reflect.apply(originalExec, this, [sql, ...args]);
};
`;

function makeSource(root) {
  const source = path.join(root, "cloud-state.db");
  const setup = new DatabaseSync(source);
  try {
    setup.exec("CREATE TABLE ledger(id INTEGER PRIMARY KEY, amount INTEGER)");
    setup.exec("INSERT INTO ledger(amount) VALUES (100), (200)");
    setup.exec("PRAGMA journal_mode=WAL");
    setup.exec("INSERT INTO ledger(amount) VALUES (300)");
  } finally {
    setup.close();
  }
  return source;
}


function writeVerifiedFixture(destination, name, contents = "fixture") {
  const output = path.join(destination, name);
  fs.writeFileSync(output, contents);
  const digest = crypto.createHash("sha256").update(contents).digest("hex");
  fs.writeFileSync(`${output}.sha256`, `${digest}  ${name}\n`);
}

function runBackup(source, destination, hook) {
  return spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      NUSA_DB: source,
      NUSA_BACKUP_DIR: destination,
      ...(hook ? { NODE_OPTIONS: `--require ${hook}` } : {}),
    },
  });
}

test("sqlite backup succeeds when WAL checkpoint cannot write (read-only source)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-sqlite-backup-"));
  const hook = path.join(root, "fault-hook.cjs");
  fs.writeFileSync(hook, FAULT_HOOK);
  const source = makeSource(root);
  const destination = path.join(root, "backups");
  const result = runBackup(source, destination, hook);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.status, "PASS");
  assert.match(payload.sha256, /^[a-f0-9]{64}$/);
  assert.ok(fs.existsSync(payload.output));
  const check = new DatabaseSync(payload.output, { readOnly: true });
  try {
    const rows = check.prepare("SELECT SUM(amount) AS total FROM ledger").get();
    assert.equal(rows.total, 600);
  } finally {
    check.close();
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test("sqlite backup still succeeds without injected faults", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-sqlite-backup-clean-"));
  const source = makeSource(root);
  const destination = path.join(root, "backups");
  const result = runBackup(source, destination, null);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.status, "PASS");
  if (new Date().getUTCDay() === 0) {
    const weekly = path.join(destination, path.basename(payload.output).replace("daily-cloud-state-", "weekly-cloud-state-"));
    assert.ok(fs.existsSync(weekly), "Sunday backup must create the weekly recovery name");
    assert.deepEqual(fs.readFileSync(weekly), fs.readFileSync(payload.output), "daily and weekly recovery names must contain the same snapshot");
  }
  fs.rmSync(root, { recursive: true, force: true });
});


test("sqlite backup retention keeps one snapshot per UTC day/week bucket", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-sqlite-backup-retention-"));
  const source = makeSource(root);
  const destination = path.join(root, "backups");
  fs.mkdirSync(destination, { recursive: true });

  const stamp = (date, hour) => {
    const copy = new Date(date);
    copy.setUTCHours(hour, 0, 0, 0);
    return copy.toISOString().replaceAll(/[:.]/g, "-");
  };
  const startOfUtcDay = new Date();
  startOfUtcDay.setUTCHours(0, 0, 0, 0);
  const writePair = (prefix, date, hour) => {
    const name = `${prefix}${stamp(date, hour)}.db`;
    writeVerifiedFixture(destination, name);
    return name;
  };

  // Nine distinct days, with two snapshots in one historical day. Final retention must
  // contain the latest snapshot from at most one distinct UTC day, not one release.
  for (let daysAgo = 1; daysAgo <= 9; daysAgo += 1) {
    const d = new Date(startOfUtcDay);
    d.setUTCDate(d.getUTCDate() - daysAgo);
    writePair("daily-cloud-state-", d, 1);
    if (daysAgo === 2) writePair("daily-cloud-state-", d, 20);
  }

  // Five distinct UTC weeks, each with two Sunday snapshots. Only the latest snapshot per
  // week may survive, and only one distinct week is retained.
  const mostRecentSunday = new Date(startOfUtcDay);
  mostRecentSunday.setUTCDate(mostRecentSunday.getUTCDate() - mostRecentSunday.getUTCDay());
  for (let weeksAgo = 0; weeksAgo < 5; weeksAgo += 1) {
    const d = new Date(mostRecentSunday);
    d.setUTCDate(d.getUTCDate() - (weeksAgo * 7));
    writePair("weekly-cloud-state-", d, 1);
    writePair("weekly-cloud-state-", d, 20);
  }

  const result = runBackup(source, destination, null);
  assert.equal(result.status, 0, result.stderr);

  const names = fs.readdirSync(destination);
  const dailyFiles = names.filter((name) => name.startsWith("daily-cloud-state-") && name.endsWith(".db"));
  const weeklyFiles = names.filter((name) => name.startsWith("weekly-cloud-state-") && name.endsWith(".db"));
  const dailyKeys = dailyFiles.map((name) => name.slice("daily-cloud-state-".length, "daily-cloud-state-YYYY-MM-DD".length));
  const weeklyKey = (name) => {
    const day = name.slice("weekly-cloud-state-".length, "weekly-cloud-state-YYYY-MM-DD".length);
    const d = new Date(`${day}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };

  assert.equal(dailyFiles.length, 1);
  assert.equal(new Set(dailyKeys).size, dailyFiles.length, "daily retention must deduplicate same-day releases");
  assert.equal(weeklyFiles.length, 1);
  assert.equal(new Set(weeklyFiles.map(weeklyKey)).size, weeklyFiles.length, "weekly retention must deduplicate same-week releases");
  for (const sidecar of names.filter((name) => name.endsWith(".db.sha256"))) {
    assert.ok(fs.existsSync(path.join(destination, sidecar.slice(0, -".sha256".length))), `orphan sidecar: ${sidecar}`);
  }

  fs.rmSync(root, { recursive: true, force: true });
});


test("malformed timestamp cannot displace a verified backup", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-sqlite-backup-malformed-"));
  const source = makeSource(root);
  const destination = path.join(root, "backups");
  fs.mkdirSync(destination, { recursive: true });

  const malformed = "daily-cloud-state-9999-12-31T99-99-99-999Z.db";
  writeVerifiedFixture(destination, malformed, "malformed-fixture");

  const result = runBackup(source, destination, null);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.ok(fs.existsSync(payload.output), "new verified backup must survive malformed prefixed filenames");
  assert.ok(fs.existsSync(`${payload.output}.sha256`), "new verified backup sidecar must survive");
  assert.ok(fs.existsSync(path.join(destination, malformed)), "malformed backup is preserved fail-closed");

  fs.rmSync(root, { recursive: true, force: true });
});

test("unverified snapshot is preserved without changing one-daily retention", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-sqlite-backup-unverified-"));
  const source = makeSource(root);
  const destination = path.join(root, "backups");
  fs.mkdirSync(destination, { recursive: true });

  const yesterday = new Date();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  yesterday.setUTCHours(1, 0, 0, 0);
  const verifiedStamp = yesterday.toISOString().replaceAll(/[:.]/g, "-");
  yesterday.setUTCHours(23, 0, 0, 0);
  const interruptedStamp = yesterday.toISOString().replaceAll(/[:.]/g, "-");
  const verified = `daily-cloud-state-${verifiedStamp}.db`;
  const interrupted = `daily-cloud-state-${interruptedStamp}.db`;
  writeVerifiedFixture(destination, verified, "verified-fixture");
  fs.writeFileSync(path.join(destination, interrupted), "interrupted-fixture");

  const result = runBackup(source, destination, null);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.ok(fs.existsSync(payload.output), "new verified snapshot must remain");
  assert.ok(fs.existsSync(`${payload.output}.sha256`), "new verified snapshot sidecar must remain");
  assert.equal(fs.existsSync(path.join(destination, verified)), false, "the older daily bucket falls outside one-daily retention");
  assert.ok(fs.existsSync(path.join(destination, interrupted)), "unverified artifact remains fail-closed and does not compete for retention");

  fs.rmSync(root, { recursive: true, force: true });
});


test("post-prune preserves the just-created backup across same-day clock rollback", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-sqlite-backup-clock-rollback-"));
  const source = makeSource(root);
  const destination = path.join(root, "backups");
  const hook = path.join(root, "fixed-clock.cjs");
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(hook, `
const RealDate = Date;
const fixed = "2026-10-21T12:00:00.000Z";
global.Date = class FixedDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(fixed);
    else super(...args);
  }
  static now() { return new RealDate(fixed).getTime(); }
};
`);

  const laterLooking = "daily-cloud-state-2026-10-21T23-00-00-000Z.db";
  writeVerifiedFixture(destination, laterLooking, "later-looking-same-day-fixture");

  const result = runBackup(source, destination, hook);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(path.basename(payload.output), "daily-cloud-state-2026-10-21T12-00-00-000Z.db");
  assert.ok(fs.existsSync(payload.output), "the backup created by this invocation must survive post-prune");
  assert.ok(fs.existsSync(`${payload.output}.sha256`), "the current verification receipt must survive post-prune");
  assert.equal(fs.existsSync(path.join(destination, laterLooking)), false, "same-bucket older recovery intent must yield to the current invocation");
  assert.equal(fs.existsSync(path.join(destination, `${laterLooking}.sha256`)), false, "pruned duplicate sidecar must be removed with its DB");

  fs.rmSync(root, { recursive: true, force: true });
});

test("sqlite backup digest is computed in chunks and matches the whole-file sha256 of a multi-chunk snapshot", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-sqlite-backup-chunks-"));
  const source = path.join(root, "cloud-state.db");
  const setup = new DatabaseSync(source);
  try {
    setup.exec("CREATE TABLE blob_rows(id INTEGER PRIMARY KEY, body BLOB)");
    const insert = setup.prepare("INSERT INTO blob_rows(body) VALUES (?)");
    for (let i = 0; i < 40; i += 1) insert.run(crypto.randomBytes(80 * 1024));
  } finally {
    setup.close();
  }
  const destination = path.join(root, "backups");
  const result = runBackup(source, destination, null);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  const bytes = fs.readFileSync(payload.output);
  assert.ok(bytes.length > 2 * 1024 * 1024, "the snapshot spans several 1 MiB chunks");
  const expected = crypto.createHash("sha256").update(bytes).digest("hex");
  assert.equal(payload.sha256, expected);
  assert.equal(fs.readFileSync(`${payload.output}.sha256`, "utf8"), `${expected}  ${path.basename(payload.output)}\n`);
  fs.rmSync(root, { recursive: true, force: true });
});

test("sqlite backup never reads a whole snapshot into memory to hash it", () => {
  const text = fs.readFileSync(script, "utf8");
  assert.doesNotMatch(text, /update\(fs\.readFileSync\(/);
  assert.match(text, /fs\.readSync\(fd, buffer, 0, buffer\.length, null\)/);
});
