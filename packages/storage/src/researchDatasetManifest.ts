import { createHash } from "node:crypto";
import { calculateResearchCandleSha256, calculateResearchDatasetId, calculateResearchDatasetIdV2, canonicalSerializeResearchDatasetProvenanceV2, type CanonicalResearchCandle, type HistoricalDatasetManifest } from "../../contracts/src/researchDatasetSemantics";
import type { SqliteDatabase } from "./index";

const TABLE = "research_dataset_manifests";
const LATEST_PAGE_ROWS = 1;
const LOOKUP = "research_dataset_manifest_lookup";
/** Rows verified and indexed per slice, and the time one slice may take, so indexing an old table never holds the event loop. */
const INDEX_BATCH_ROWS = 25;
const INDEX_SLICE_BUDGET_MS = 15;

function fingerprint(manifest: HistoricalDatasetManifest): string {
  return createHash("sha256").update(JSON.stringify(manifest), "utf8").digest("hex");
}

function validateManifestSchema(manifest: HistoricalDatasetManifest): void {
  if (manifest.schemaVersion === 1) {
    if (manifest.provenance != null) throw new ResearchDatasetManifestStoreError("MANIFEST_SCHEMA_MISMATCH", "legacy v1 manifest must not carry v2 provenance");
    return;
  }
  if (manifest.schemaVersion !== 2) throw new ResearchDatasetManifestStoreError("MANIFEST_SCHEMA_UNSUPPORTED", "dataset manifest schema version is unsupported");
  if (manifest.provenance == null) throw new ResearchDatasetManifestStoreError("MANIFEST_PROVENANCE_REQUIRED", "v2 dataset manifest requires transitive provenance");
  try { canonicalSerializeResearchDatasetProvenanceV2(manifest.provenance); } catch (error) {
    throw new ResearchDatasetManifestStoreError("MANIFEST_PROVENANCE_INVALID", error instanceof Error ? error.message : "v2 dataset provenance is invalid");
  }
}

function parseVerifiedManifest(datasetId: string, manifestJson: string, manifestSha256: string): HistoricalDatasetManifest {
  let manifest: HistoricalDatasetManifest;
  try { manifest = JSON.parse(manifestJson) as HistoricalDatasetManifest; } catch { throw new ResearchDatasetManifestStoreError("MANIFEST_CORRUPT", "dataset manifest JSON is invalid"); }
  if (manifest.datasetId !== datasetId || fingerprint(manifest) !== manifestSha256) throw new ResearchDatasetManifestStoreError("MANIFEST_CHECKSUM_MISMATCH", "dataset manifest fingerprint does not match persisted content");
  validateManifestSchema(manifest);
  return Object.freeze(manifest);
}

export class ResearchDatasetManifestStoreError extends Error {
  public constructor(readonly code: string, message: string) { super(message); this.name = "ResearchDatasetManifestStoreError"; }
}

export class SqliteResearchDatasetManifestStore {
  public constructor(private readonly db: SqliteDatabase) {
    this.db.connection.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (dataset_id TEXT PRIMARY KEY, manifest_json TEXT NOT NULL, manifest_sha256 TEXT NOT NULL)`);
    // A small side index of (market, interval) per manifest row, written from the verified manifest. The large JSON rows are never rewritten.
    // Invariant: it holds exactly the manifest rows with rowid <= its largest src_rowid; a row beyond that is "not indexed yet".
    this.db.connection.exec(`CREATE TABLE IF NOT EXISTS ${LOOKUP} (src_rowid INTEGER PRIMARY KEY, dataset_id TEXT NOT NULL, market TEXT NOT NULL, interval TEXT NOT NULL)`);
    this.db.connection.exec(`CREATE INDEX IF NOT EXISTS ${LOOKUP}_by_identity ON ${LOOKUP} (market, interval, src_rowid)`);
  }

  private indexedThrough(): number {
    const row = this.db.connection.prepare(`SELECT COALESCE(MAX(src_rowid), 0) AS pointer FROM ${LOOKUP}`).get() as { pointer: number };
    return Number(row.pointer);
  }

  private hasUnindexedRows(): boolean {
    return this.db.connection.prepare(`SELECT 1 FROM ${TABLE} WHERE rowid > ? LIMIT 1`).get(this.indexedThrough()) != null;
  }

  /**
   * Verifies and indexes manifest rows that are not indexed yet, oldest first, for at most `budgetMs`. A row that does not verify is indexed with an
   * empty market so that a lookup newer than it fails closed (MANIFEST_CORRUPT) as the earlier full scan did. Returns whether everything is indexed.
   */
  public indexPending(budgetMs: number = INDEX_SLICE_BUDGET_MS): { readonly indexed: number; readonly complete: boolean } {
    const started = performance.now();
    let indexed = 0;
    for (;;) {
      const rows = this.db.connection.prepare(`SELECT rowid AS rid, dataset_id AS datasetId, manifest_json AS manifestJson, manifest_sha256 AS manifestSha256 FROM ${TABLE} WHERE rowid > ? ORDER BY rowid LIMIT ?`).all(this.indexedThrough(), INDEX_BATCH_ROWS) as Array<{ rid: number; datasetId: string; manifestJson: string; manifestSha256: string }>;
      if (rows.length === 0) return Object.freeze({ indexed, complete: true });
      this.db.transaction(() => {
        const insert = this.db.connection.prepare(`INSERT INTO ${LOOKUP} (src_rowid, dataset_id, market, interval) VALUES (?, ?, ?, ?)`);
        for (const row of rows) {
          let market = ""; let interval = "";
          try {
            const manifest = parseVerifiedManifest(row.datasetId, row.manifestJson, row.manifestSha256);
            if (typeof manifest.market === "string" && typeof manifest.interval === "string") { market = manifest.market; interval = manifest.interval; }
          } catch { /* stays empty: the row is marked unverifiable */ }
          insert.run(Number(row.rid), row.datasetId, market, interval);
        }
      });
      indexed += rows.length;
      if (performance.now() - started >= budgetMs) return Object.freeze({ indexed, complete: !this.hasUnindexedRows() });
    }
  }

  /** Indexes everything in short slices with a turn for the event loop between them. Run once after start; safe to call again. */
  public async indexUntilComplete(options: { readonly yieldControl: () => Promise<void>; readonly run?: <T>(work: () => T) => T }): Promise<void> {
    const run = options.run ?? (<T>(work: () => T): T => work());
    for (;;) {
      if (run(() => this.indexPending()).complete) return;
      await options.yieldControl();
    }
  }

  public persist(manifest: HistoricalDatasetManifest): string {
    validateManifestSchema(manifest);
    const manifestJson = JSON.stringify(manifest);
    const manifestSha256 = fingerprint(manifest);
    const existing = this.db.connection.prepare(`SELECT manifest_json AS manifestJson, manifest_sha256 AS manifestSha256 FROM ${TABLE} WHERE dataset_id = ?`).get(manifest.datasetId) as { manifestJson: string; manifestSha256: string } | undefined;
    if (existing != null && (existing.manifestJson !== manifestJson || existing.manifestSha256 !== manifestSha256)) throw new ResearchDatasetManifestStoreError("MANIFEST_CONFLICT", "a different manifest already exists for this datasetId");
    if (manifest.schemaVersion === 1) {
      if (existing != null) return manifestSha256; // Exact historical retry is a read-equivalent no-op.
      throw new ResearchDatasetManifestStoreError("MANIFEST_LEGACY_WRITE_DISABLED", "new dataset manifests require schema v2 provenance");
    }
    if (existing == null) {
      this.db.transaction(() => {
        // Index the new row in the same transaction, but only when everything before it is already indexed (the invariant above).
        const caughtUp = !this.hasUnindexedRows();
        const inserted = this.db.connection.prepare(`INSERT INTO ${TABLE} (dataset_id, manifest_json, manifest_sha256) VALUES (?, ?, ?)`).run(manifest.datasetId, manifestJson, manifestSha256);
        if (caughtUp) this.db.connection.prepare(`INSERT INTO ${LOOKUP} (src_rowid, dataset_id, market, interval) VALUES (?, ?, ?, ?)`).run(Number(inserted.lastInsertRowid), manifest.datasetId, manifest.market, manifest.interval);
      });
    }
    return manifestSha256;
  }

  public persistVerified(manifest: HistoricalDatasetManifest, candles: readonly CanonicalResearchCandle[]): string {
    validateManifestSchema(manifest);
    const contentSha256 = calculateResearchCandleSha256(candles);
    const expectedDatasetId = manifest.schemaVersion === 2
      ? calculateResearchDatasetIdV2(manifest.source, candles, contentSha256, manifest.provenance!)
      : calculateResearchDatasetId(manifest.source, candles, contentSha256);
    if (manifest.contentSha256 !== contentSha256 || manifest.datasetId !== expectedDatasetId) throw new ResearchDatasetManifestStoreError("MANIFEST_CONTENT_MISMATCH", "manifest does not match canonical candle content and provenance identity");
    return this.persist(manifest);
  }

  public read(datasetId: string): HistoricalDatasetManifest {
    const row = this.db.connection.prepare(`SELECT manifest_json AS manifestJson, manifest_sha256 AS manifestSha256 FROM ${TABLE} WHERE dataset_id = ?`).get(datasetId) as { manifestJson: string; manifestSha256: string } | undefined;
    if (row == null) throw new ResearchDatasetManifestStoreError("MANIFEST_NOT_FOUND", "dataset manifest is missing");
    return parseVerifiedManifest(datasetId, row.manifestJson, row.manifestSha256);
  }

  /**
   * The newest manifest for a market and interval, fully verified (checksum, dataset id, schema, and that its own market and interval are the
   * ones asked for). Once every row is indexed (see indexPending) the row is found through the side index of (market, interval) written from
   * each verified manifest, so a row whose JSON was later damaged is still selected and fails its checksum instead of being skipped, and a
   * row that never verified makes a lookup newer than it fail closed. Before that (a table indexed in the background after the upgrade) the
   * lookup narrows by the JSON text as it did since 2026-12-17; before then every row was loaded and hashed on each call, which cost seconds
   * as manifests accumulated and held the event loop. A damaged row of another market no longer fails this lookup; reading it by id still does.
   */
  public latest(market: string, interval: string): HistoricalDatasetManifest | undefined {
    if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(market) || !/^[0-9]+[mhd]$/.test(interval)) return undefined;
    this.indexPending();
    return this.hasUnindexedRows() ? this.latestByText(market, interval) : this.latestIndexed(market, interval);
  }

  private latestIndexed(market: string, interval: string): HistoricalDatasetManifest | undefined {
    const candidate = this.db.connection.prepare(`SELECT src_rowid AS rid, dataset_id AS datasetId FROM ${LOOKUP} WHERE market = ? AND interval = ? ORDER BY src_rowid DESC LIMIT 1`).get(market, interval) as { rid: number; datasetId: string } | undefined;
    const unverifiable = this.db.connection.prepare(`SELECT src_rowid AS rid, dataset_id AS datasetId FROM ${LOOKUP} WHERE market = '' ORDER BY src_rowid DESC LIMIT 1`).get() as { rid: number; datasetId: string } | undefined;
    // A row newer than the match that never verified is what the full scan would have hit first: look at it again (it may have been repaired), else fail closed.
    if (unverifiable != null && (candidate == null || unverifiable.rid > candidate.rid)) {
      const row = this.db.connection.prepare(`SELECT manifest_json AS manifestJson, manifest_sha256 AS manifestSha256 FROM ${TABLE} WHERE rowid = ? AND dataset_id = ?`).get(Number(unverifiable.rid), unverifiable.datasetId) as { manifestJson: string; manifestSha256: string } | undefined;
      if (row == null) throw new ResearchDatasetManifestStoreError("MANIFEST_CORRUPT", "an indexed dataset manifest row is missing");
      const repaired = parseVerifiedManifest(unverifiable.datasetId, row.manifestJson, row.manifestSha256); // throws while still damaged
      this.db.connection.prepare(`UPDATE ${LOOKUP} SET market = ?, interval = ? WHERE src_rowid = ?`).run(repaired.market, repaired.interval, Number(unverifiable.rid));
      return this.latestIndexed(market, interval);
    }
    if (candidate == null) return undefined;
    const row = this.db.connection.prepare(`SELECT manifest_json AS manifestJson, manifest_sha256 AS manifestSha256 FROM ${TABLE} WHERE rowid = ? AND dataset_id = ?`).get(Number(candidate.rid), candidate.datasetId) as { manifestJson: string; manifestSha256: string } | undefined;
    if (row == null) throw new ResearchDatasetManifestStoreError("MANIFEST_CORRUPT", "an indexed dataset manifest row is missing");
    const manifest = parseVerifiedManifest(candidate.datasetId, row.manifestJson, row.manifestSha256);
    if (manifest.market !== market || manifest.interval !== interval) throw new ResearchDatasetManifestStoreError("MANIFEST_CHECKSUM_MISMATCH", "dataset manifest identity differs from the indexed identity");
    return manifest;
  }

  /** The text-narrowed lookup used only while rows are still waiting to be indexed. */
  private latestByText(market: string, interval: string): HistoricalDatasetManifest | undefined {
    const marketNeedle = `"market":"${market}"`;
    const intervalNeedle = `"interval":"${interval}"`;
    const page = this.db.connection.prepare(`SELECT rowid AS rid, dataset_id AS datasetId, manifest_json AS manifestJson, manifest_sha256 AS manifestSha256 FROM ${TABLE} WHERE rowid < ? AND instr(manifest_json, ?) > 0 AND instr(manifest_json, ?) > 0 ORDER BY rowid DESC LIMIT ${LATEST_PAGE_ROWS}`);
    let before = Number.MAX_SAFE_INTEGER;
    for (;;) {
      const rows = page.all(before, marketNeedle, intervalNeedle) as Array<{ rid: number; datasetId: string; manifestJson: string; manifestSha256: string }>;
      for (const row of rows) {
        const manifest = parseVerifiedManifest(row.datasetId, row.manifestJson, row.manifestSha256);
        if (manifest.market === market && manifest.interval === interval) return manifest;
      }
      if (rows.length < LATEST_PAGE_ROWS) return undefined;
      before = Number(rows[rows.length - 1]!.rid);
    }
  }
}
