import type { SqliteMigration } from "./migrationRunner";

/** Durable interval observations for the existing canonical PAPER account; never a second ledger. */
export const cloudPaperAccountReturnObservationMigration: SqliteMigration = Object.freeze({
  id: "033_cloud_paper_account_return_observations",
  sql: `
CREATE TABLE IF NOT EXISTS cloud_paper_account_return_observations (
  account_id TEXT NOT NULL,
  series_id TEXT NOT NULL,
  interval_index INTEGER NOT NULL CHECK (interval_index >= 0),
  interval_start_at INTEGER NOT NULL CHECK (interval_start_at >= 0),
  interval_end_at INTEGER NOT NULL CHECK (interval_end_at > interval_start_at),
  available_at INTEGER NOT NULL CHECK (available_at >= interval_end_at),
  disposition TEXT NOT NULL CHECK (disposition IN ('TRADE', 'NO_TRADE')),
  payload_json TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL CHECK (length(checksum_sha256) = 64),
  PRIMARY KEY (account_id, series_id, interval_index),
  UNIQUE (account_id, series_id, interval_end_at)
);
CREATE INDEX IF NOT EXISTS idx_cloud_paper_account_return_series
  ON cloud_paper_account_return_observations (account_id, series_id, interval_index ASC);
CREATE TRIGGER IF NOT EXISTS trg_cloud_paper_account_return_observations_no_update
BEFORE UPDATE ON cloud_paper_account_return_observations
BEGIN
  SELECT RAISE(ABORT, 'PAPER account-return observations are immutable');
END;
CREATE TRIGGER IF NOT EXISTS trg_cloud_paper_account_return_observations_no_delete
BEFORE DELETE ON cloud_paper_account_return_observations
BEGIN
  SELECT RAISE(ABORT, 'PAPER account-return observations are immutable');
END;
`,
});
