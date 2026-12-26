import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cloudPaperAccountReturnObservationMigration } from "./cloudPaperAccountReturnObservationMigration";

test("PAPER account-return observations enforce identity, positive intervals, and closed dispositions", () => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(cloudPaperAccountReturnObservationMigration.sql);
    const columns = database.prepare("PRAGMA table_info(cloud_paper_account_return_observations)").all() as Array<{ name: string }>;
    assert.deepEqual(columns.map((column) => column.name), ["account_id", "series_id", "interval_index", "interval_start_at", "interval_end_at", "available_at", "disposition", "payload_json", "checksum_sha256"]);
    const insert = database.prepare(`
      INSERT INTO cloud_paper_account_return_observations
      (account_id, series_id, interval_index, interval_start_at, interval_end_at, available_at, disposition, payload_json, checksum_sha256)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insert.run("paper-default", "series-v1", 0, 0, 1_000, 1_100, "NO_TRADE", "{}", "a".repeat(64));
    assert.throws(() => database.prepare("UPDATE cloud_paper_account_return_observations SET payload_json = '{}' WHERE account_id = ?").run("paper-default"), /immutable/);
    assert.throws(() => database.prepare("DELETE FROM cloud_paper_account_return_observations WHERE account_id = ?").run("paper-default"), /immutable/);
    assert.throws(() => insert.run("paper-default", "series-v1", 0, 0, 1_000, 1_100, "NO_TRADE", "{}", "a".repeat(64)));
    assert.throws(() => insert.run("paper-default", "series-v1", 1, 1_000, 1_000, 1_100, "NO_TRADE", "{}", "b".repeat(64)));
    assert.throws(() => insert.run("paper-default", "series-v1", 1, 1_000, 2_000, 1_900, "NO_TRADE", "{}", "b".repeat(64)));
    assert.throws(() => insert.run("paper-default", "series-v1", 1, 1_000, 2_000, 2_100, "MISSING", "{}", "b".repeat(64)));
  } finally {
    database.close();
  }
});
