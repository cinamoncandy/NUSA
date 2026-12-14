"use strict";

// Bounded acquisition for the OWNER-approved X3 direct-history preregistration.
// Importing this module performs no network or filesystem operations.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const BASE_URL = "https://api.upbit.com";
const START_MS = Date.parse("2021-12-20T00:00:00.000Z");
const END_MS = Date.parse("2023-07-03T00:00:00.000Z");
const MARKETS = Object.freeze(["KRW-BTC", "KRW-ETH", "KRW-NEAR", "KRW-SOL", "KRW-XRP"]);
const SERIES = Object.freeze([
  Object.freeze({ label: "5m", endpointUnit: 5, intervalMs: 5 * 60 * 1000 }),
  Object.freeze({ label: "60m", endpointUnit: 60, intervalMs: 60 * 60 * 1000 })
]);
const PAGE_SIZE = 200;
const MAX_PAGES_PER_SERIES = 2000;

class CollectionError extends Error {
  constructor(code) { super(code); this.name = "CollectionError"; this.code = code; }
}

function isoZ(ms) { return new Date(ms).toISOString().replace(/\.000Z$/, "Z"); }

function parseUtcOpen(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)) {
    throw new CollectionError("CANDLE_UTC_TIMESTAMP_INVALID");
  }
  const ms = Date.parse(value + "Z");
  if (!Number.isSafeInteger(ms) || new Date(ms).toISOString().slice(0, 19) !== value) {
    throw new CollectionError("CANDLE_UTC_TIMESTAMP_INVALID");
  }
  return ms;
}

function parsePrice(value, code) {
  const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new CollectionError(code);
  return n;
}

function normalizeInScopeRow(row, market, series) {
  if (!row || typeof row !== "object" || row.market !== market) {
    throw new CollectionError("CANDLE_MARKET_MISMATCH");
  }
  const openTimeMs = parseUtcOpen(row.candle_date_time_utc);
  if (openTimeMs % series.intervalMs !== 0) throw new CollectionError("CANDLE_BUCKET_ALIGNMENT_INVALID");
  const open = parsePrice(row.opening_price, "CANDLE_OPEN_INVALID");
  const high = parsePrice(row.high_price, "CANDLE_HIGH_INVALID");
  const low = parsePrice(row.low_price, "CANDLE_LOW_INVALID");
  const close = parsePrice(row.trade_price, "CANDLE_CLOSE_INVALID");
  const volume = typeof row.candle_acc_trade_volume === "number" || typeof row.candle_acc_trade_volume === "string"
    ? Number(row.candle_acc_trade_volume) : NaN;
  if (!Number.isFinite(volume) || volume < 0) throw new CollectionError("CANDLE_VOLUME_INVALID");
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
    throw new CollectionError("CANDLE_OHLC_INCONSISTENT");
  }
  return { openTimeMs, open, high, low, close, volume };
}

function assertOutputOutsideRepository(outDir) {
  const repoRoot = fs.realpathSync(path.resolve(__dirname, "../.."));
  const resolved = path.resolve(outDir);
  let probe = resolved;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) throw new CollectionError("OUTPUT_PATH_INVALID");
    probe = parent;
  }
  const real = path.join(fs.realpathSync(probe), path.relative(probe, resolved));
  const rel = path.relative(repoRoot, real);
  if (rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel))) {
    throw new CollectionError("OUTPUT_MUST_BE_OUTSIDE_REPOSITORY");
  }
  if (fs.existsSync(resolved)) throw new CollectionError("OUTPUT_DIRECTORY_ALREADY_EXISTS");
}

function parseRemainingSeconds(headers) {
  const value = headers?.get?.("remaining-req");
  if (typeof value !== "string") return 0;
  const match = /(?:^|;\s*)sec=(\d+)/.exec(value);
  return match ? Number(match[1]) : 0;
}

async function fetchSeries(market, series, deps, outDir) {
  let cursor = END_MS;
  let pageCount = 0;
  let acceptedRows = 0;
  let outOfWindowRows = 0;
  let previousOpenTimeMs = null;
  let firstOpenTimeMs = null;
  let lastOpenTimeMs = null;
  const pageLog = [];
  const seen = new Set();
  const outPath = path.join(outDir, market + "_" + series.label + ".ndjson");
  const stream = fs.createWriteStream(outPath, { flags: "wx", encoding: "utf8" });
  const write = (line) => new Promise((resolve, reject) => {
    stream.write(line, (error) => error ? reject(error) : resolve());
  });
  const basePath = "/v1/candles/minutes/" + series.endpointUnit;

  try {
    for (;;) {
      pageCount += 1;
      if (pageCount > MAX_PAGES_PER_SERIES) throw new CollectionError("PAGE_LIMIT_EXCEEDED");
      const url = new URL(basePath, BASE_URL);
      url.searchParams.set("market", market);
      url.searchParams.set("to", isoZ(cursor));
      url.searchParams.set("count", String(PAGE_SIZE));
      const response = await deps.fetchImpl(url.toString(), {
        method: "GET",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(20_000)
      });
      if (!response || !response.ok) throw new CollectionError("HTTP_ERROR_" + String(response?.status || "UNKNOWN"));
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new CollectionError("CANDLE_PAGE_NOT_ARRAY");
      if (rows.length === 0) break;

      let pagePrevious = cursor;
      let oldest = cursor;
      let retained = [];
      for (const row of rows) {
        const openTimeMs = parseUtcOpen(row?.candle_date_time_utc);
        if (row?.market !== market || openTimeMs % series.intervalMs !== 0) {
          throw new CollectionError("CANDLE_ROW_IDENTITY_INVALID");
        }
        if (openTimeMs >= pagePrevious) throw new CollectionError("DUPLICATE_OR_NONDECREASING_CURSOR");
        pagePrevious = openTimeMs;
        oldest = openTimeMs;
        if (openTimeMs >= END_MS) throw new CollectionError("CANDLE_AT_OR_AFTER_EXCLUSIVE_END");
        if (openTimeMs < START_MS) {
          outOfWindowRows += 1;
          continue;
        }
        if (seen.has(openTimeMs)) throw new CollectionError("DUPLICATE_CANDLE_TIMESTAMP");
        seen.add(openTimeMs);
        const normalized = normalizeInScopeRow(row, market, series);
        retained.push(normalized);
      }

      pageLog.push({
        page: pageCount,
        requestedToExclusiveUtc: isoZ(cursor),
        requestedCount: PAGE_SIZE,
        responseRows: rows.length,
        newestOpenTimeMs: parseUtcOpen(rows[0].candle_date_time_utc),
        oldestOpenTimeMs: oldest,
        retainedInScopeRows: retained.length
      });

      // Pages are newest-first. Store only approved-window rows; rows before START_MS
      // are boundary spillover needed for Upbit's cursor API and their OHLCV is never read or retained.
      for (const row of retained) await write(JSON.stringify(row) + "\n");
      acceptedRows += retained.length;
      if (retained.length > 0) {
        const opens = retained.map((row) => row.openTimeMs);
        const pageMin = Math.min(...opens);
        const pageMax = Math.max(...opens);
        firstOpenTimeMs = firstOpenTimeMs === null ? pageMin : Math.min(firstOpenTimeMs, pageMin);
        lastOpenTimeMs = lastOpenTimeMs === null ? pageMax : Math.max(lastOpenTimeMs, pageMax);
      }

      if (oldest <= START_MS || rows.length < PAGE_SIZE) break;
      if (oldest >= cursor) throw new CollectionError("CURSOR_STALLED");
      cursor = oldest;
      const secRemaining = parseRemainingSeconds(response.headers);
      await deps.sleep(secRemaining <= 1 ? 1000 : 150);
    }
  } finally {
    await new Promise((resolve) => stream.end(resolve));
  }

  if (acceptedRows === 0) throw new CollectionError("SERIES_EMPTY");
  const expectedSlots = (END_MS - START_MS) / series.intervalMs;
  const file = fs.readFileSync(outPath);
  return {
    market,
    interval: series.label,
    endpoint: basePath,
    normalizedRowOrder: "NEWEST_FIRST_AS_RECEIVED; consumers must sort by openTimeMs ascending and recheck uniqueness before evaluation",
    pageCount,
    pages: pageLog,
    returnedInScopeRows: acceptedRows,
    unclassifiedAbsentSlots: expectedSlots - acceptedRows,
    cursorBoundaryRowsExcludedWithoutOHLCRead: outOfWindowRows,
    firstOpenTimeMs,
    lastOpenTimeMs,
    outputFile: path.basename(outPath),
    normalizedRowsSha256: crypto.createHash("sha256").update(file).digest("hex")
  };
}

async function collect({ outDir, fetchImpl = globalThis.fetch, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  if (typeof outDir !== "string" || outDir.trim() === "") throw new CollectionError("OUTPUT_DIRECTORY_REQUIRED");
  if (typeof fetchImpl !== "function") throw new CollectionError("FETCH_IMPLEMENTATION_REQUIRED");
  if (END_MS > now()) throw new CollectionError("APPROVED_WINDOW_NOT_CLOSED");
  assertOutputOutsideRepository(outDir);
  fs.mkdirSync(outDir, { recursive: false });
  const deps = { fetchImpl, sleep, now };
  const startedAtUtc = new Date(now()).toISOString();
  const seriesResults = [];
  for (const market of MARKETS) {
    for (const series of SERIES) {
      seriesResults.push(await fetchSeries(market, series, deps, outDir));
    }
  }
  const manifest = {
    schemaVersion: 1,
    status: "COLLECTION_COMPLETE_REQUIRES_PREREGISTRATION_REVIEW_BEFORE_EVALUATION",
    source: "UPBIT_PUBLIC_UNAUTHENTICATED_CANDLE_API",
    startedAtUtc,
    acquiredAtUtc: new Date(now()).toISOString(),
    acquisitionScriptSha256: crypto.createHash("sha256").update(fs.readFileSync(__filename)).digest("hex"),
    openTimeIntervalUtc: { startInclusive: isoZ(START_MS), endExclusive: isoZ(END_MS) },
    markets: [...MARKETS],
    series: seriesResults,
    missingnessInterpretation: "Absent candle slots are unclassified and may reflect no trade or provider omission; no zero-volume row is synthesized.",
    provenanceLimit: "Provider responses are unsigned; hashes establish reproducibility/integrity only.",
    consumerRequirement: "Sort retained rows by openTimeMs ascending and recheck uniqueness before evaluation; no analysis is performed by this collector."
  };
  const manifestText = JSON.stringify(manifest, null, 2) + "\n";
  fs.writeFileSync(path.join(outDir, "manifest.json"), manifestText, { flag: "wx" });
  return { manifest, manifestSha256: crypto.createHash("sha256").update(manifestText).digest("hex") };
}

if (require.main === module) {
  const outArg = process.argv[2];
  if (process.argv.length !== 3 || !outArg) {
    process.stderr.write("usage: node scripts/alpha-lab/fetch-x3-direct-history.js <new-output-directory-outside-repository>\n");
    process.exitCode = 2;
  } else {
    collect({ outDir: outArg }).then((result) => {
      process.stdout.write(JSON.stringify({ status: result.manifest.status, manifestSha256: result.manifestSha256, outputDirectory: path.resolve(outArg) }) + "\n");
    }).catch((error) => {
      process.stderr.write(String(error?.code || error?.message || "COLLECTION_FAILED") + "\n");
      process.exitCode = 1;
    });
  }
}

module.exports = { CollectionError, END_MS, MARKETS, PAGE_SIZE, SERIES, START_MS, collect, isoZ, normalizeInScopeRow, parseUtcOpen };
