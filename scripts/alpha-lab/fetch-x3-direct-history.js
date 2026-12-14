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
const MIN_REQUEST_DELAY_MS = 2000;
const LOW_REMAINING_DELAY_MS = 2500;
const MAX_PAGES_PER_SERIES = 2000;

class CollectionError extends Error {
  constructor(code, details = null) {
    super(code);
    this.name = "CollectionError";
    this.code = code;
    this.details = details;
    this.result = null;
  }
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
  if (typeof value !== "string") return null;
  const match = /(?:^|;\s*)sec=(\d+)/.exec(value);
  return match ? Number(match[1]) : null;
}

function selectedResponseHeaders(headers) {
  const names = ["date", "content-type", "remaining-req", "retry-after"];
  const result = {};
  for (const name of names) {
    const value = headers?.get?.(name);
    if (typeof value === "string") result[name] = value;
  }
  return result;
}

function requestDelayMs(headers) {
  const remaining = parseRemainingSeconds(headers);
  return remaining !== null && remaining <= 1
    ? LOW_REMAINING_DELAY_MS
    : MIN_REQUEST_DELAY_MS;
}

function extractArrayElementSlices(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new CollectionError("CANDLE_PAGE_BUFFER_REQUIRED");
  const whitespace = (byte) => byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
  let position = 0;
  while (position < buffer.length && whitespace(buffer[position])) position += 1;
  if (buffer[position] !== 0x5b) throw new CollectionError("CANDLE_PAGE_NOT_ARRAY");
  position += 1;
  const elements = [];

  for (;;) {
    while (position < buffer.length && whitespace(buffer[position])) position += 1;
    if (buffer[position] === 0x5d) {
      position += 1;
      while (position < buffer.length && whitespace(buffer[position])) position += 1;
      if (position !== buffer.length) throw new CollectionError("CANDLE_PAGE_TRAILING_BYTES");
      return elements;
    }
    if (position >= buffer.length) throw new CollectionError("CANDLE_PAGE_ARRAY_TRUNCATED");

    const start = position;
    let objectDepth = 0;
    let arrayDepth = 0;
    let inString = false;
    let escaped = false;
    for (; position < buffer.length; position += 1) {
      const byte = buffer[position];
      if (inString) {
        if (escaped) escaped = false;
        else if (byte === 0x5c) escaped = true;
        else if (byte === 0x22) inString = false;
        continue;
      }
      if (byte === 0x22) inString = true;
      else if (byte === 0x7b) objectDepth += 1;
      else if (byte === 0x7d) objectDepth -= 1;
      else if (byte === 0x5b) arrayDepth += 1;
      else if (byte === 0x5d) {
        if (arrayDepth > 0) arrayDepth -= 1;
        else if (objectDepth === 0) break;
      } else if (byte === 0x2c && objectDepth === 0 && arrayDepth === 0) {
        break;
      }
      if (objectDepth < 0 || arrayDepth < 0) throw new CollectionError("CANDLE_PAGE_JSON_STRUCTURE_INVALID");
    }
    let end = position;
    while (end > start && whitespace(buffer[end - 1])) end -= 1;
    if (end <= start || inString || objectDepth !== 0 || arrayDepth !== 0) {
      throw new CollectionError("CANDLE_PAGE_JSON_STRUCTURE_INVALID");
    }
    elements.push(buffer.subarray(start, end));
    if (buffer[position] === 0x2c) {
      position += 1;
      continue;
    }
    if (buffer[position] === 0x5d) continue;
    throw new CollectionError("CANDLE_PAGE_JSON_STRUCTURE_INVALID");
  }
}


async function fetchSeries(market, series, deps, outDir) {
  let cursor = END_MS;
  let pageCount = 0;
  let acceptedRows = 0;
  let outOfWindowRows = 0;
  let firstOpenTimeMs = null;
  let lastOpenTimeMs = null;
  const pageLog = [];
  const seen = new Set();
  const outPath = path.join(outDir, market + "_" + series.label + ".ndjson");
  const rawDir = path.join(outDir, "raw");
  fs.mkdirSync(rawDir, { recursive: true });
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
      const requestUrl = url.toString();
      const requestStartedAtUtc = new Date(deps.now()).toISOString();
      let response;
      try {
        response = await deps.fetchImpl(requestUrl, {
          method: "GET",
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(20_000)
        });
      } catch {
        pageLog.push({
          page: pageCount,
          requestUrl,
          requestedToExclusiveUtc: isoZ(cursor),
          requestedCount: PAGE_SIZE,
          requestStartedAtUtc,
          responseStatus: null,
          transportOutcome: "FETCH_FAILED_NO_RESPONSE_BODY"
        });
        throw new CollectionError("FETCH_FAILED");
      }
      if (!response) throw new CollectionError("EMPTY_HTTP_RESPONSE");

      let rawBody;
      try {
        rawBody = Buffer.from(await response.arrayBuffer());
      } catch {
        pageLog.push({
          page: pageCount,
          requestUrl,
          requestedToExclusiveUtc: isoZ(cursor),
          requestedCount: PAGE_SIZE,
          requestStartedAtUtc,
          responseReceivedAtUtc: new Date(deps.now()).toISOString(),
          responseStatus: response.status,
          responseHeaders: selectedResponseHeaders(response.headers),
          transportOutcome: "RESPONSE_BODY_UNAVAILABLE"
        });
        throw new CollectionError("RESPONSE_BODY_READ_FAILED");
      }

      const pageRecord = {
        page: pageCount,
        requestUrl,
        requestedToExclusiveUtc: isoZ(cursor),
        requestedCount: PAGE_SIZE,
        requestStartedAtUtc,
        responseReceivedAtUtc: new Date(deps.now()).toISOString(),
        responseStatus: response.status,
        responseHeaders: selectedResponseHeaders(response.headers),
        responseBodyRepresentation: "FETCH_ARRAYBUFFER_BYTES_AS_DELIVERED_AFTER_HTTP_CONTENT_DECODING; NOT_TLS_WIRE_BYTES",
        responseBodyBytes: rawBody.length,
        responseBodySha256: crypto.createHash("sha256").update(rawBody).digest("hex"),
        rawResponseFile: null,
        retainedArtifactBytes: null,
        retainedArtifactSha256: null,
        rawResponseFileSemantics: null,
        responseRows: null,
        retainedInScopeRows: 0
      };
      pageLog.push(pageRecord);
      const saveFullResponseBody = () => {
        const rawFileName = market + "_" + series.label + "_page_" + String(pageCount).padStart(4, "0") + ".body";
        const rawRelativePath = path.join("raw", rawFileName);
        fs.writeFileSync(path.join(outDir, rawRelativePath), rawBody, { flag: "wx" });
        pageRecord.rawResponseFile = rawRelativePath;
        pageRecord.retainedArtifactBytes = rawBody.length;
        pageRecord.retainedArtifactSha256 = crypto.createHash("sha256").update(rawBody).digest("hex");
        pageRecord.rawResponseFileSemantics = "EXACT_FULL_FETCH_RESPONSE_BODY";
      };
      if (!response.ok) {
        saveFullResponseBody();
        throw new CollectionError("HTTP_ERROR_" + String(response.status));
      }

      let rows;
      try {
        rows = JSON.parse(rawBody.toString("utf8"));
      } catch {
        throw new CollectionError("CANDLE_PAGE_INVALID_JSON");
      }
      if (!Array.isArray(rows)) throw new CollectionError("CANDLE_PAGE_NOT_ARRAY");
      pageRecord.responseRows = rows.length;
      if (rows.length === 0) {
        saveFullResponseBody();
        break;
      }
      const rawSlices = extractArrayElementSlices(rawBody);
      if (rawSlices.length !== rows.length) throw new CollectionError("CANDLE_PAGE_RAW_ROW_COUNT_MISMATCH");

      let pagePrevious = cursor;
      let oldest = cursor;
      let outOfWindowPageRows = 0;
      const retained = [];
      const retainedRawSlices = [];
      for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        const row = rows[rowIndex];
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
          outOfWindowPageRows += 1;
          continue;
        }
        if (seen.has(openTimeMs)) throw new CollectionError("DUPLICATE_CANDLE_TIMESTAMP");
        seen.add(openTimeMs);
        retained.push(normalizeInScopeRow(row, market, series));
        retainedRawSlices.push(rawSlices[rowIndex]);
      }

      pageRecord.newestOpenTimeMs = parseUtcOpen(rows[0].candle_date_time_utc);
      pageRecord.oldestOpenTimeMs = oldest;
      pageRecord.retainedInScopeRows = retained.length;
      pageRecord.cursorBoundaryRowsExcludedWithoutOHLCRead = outOfWindowPageRows;
      if (outOfWindowPageRows === 0) {
        saveFullResponseBody();
      } else {
        const rawInScopeRows = Buffer.concat(retainedRawSlices.flatMap((slice) => [slice, Buffer.from("\n")]));
        const rawFileName = market + "_" + series.label + "_page_" + String(pageCount).padStart(4, "0") + ".in-scope-rows.ndjson";
        const rawRelativePath = path.join("raw", rawFileName);
        fs.writeFileSync(path.join(outDir, rawRelativePath), rawInScopeRows, { flag: "wx" });
        pageRecord.rawResponseFile = rawRelativePath;
        pageRecord.retainedArtifactBytes = rawInScopeRows.length;
        pageRecord.retainedArtifactSha256 = crypto.createHash("sha256").update(rawInScopeRows).digest("hex");
        pageRecord.rawResponseFileSemantics = "EXACT_IN_SCOPE_JSON_OBJECT_BYTES_ONLY; OUT_OF_WINDOW_CURSOR_SPILLOVER_DISCARDED";
        pageRecord.fullResponseBodyNotRetainedReason = "FULL_BODY_CONTAINED_OUT_OF_WINDOW_CANDLE_ROWS";
      }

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
      await deps.sleep(requestDelayMs(response.headers));
    }
  } catch (error) {
    if (error instanceof CollectionError) {
      error.details = {
        market,
        interval: series.label,
        outputFile: path.basename(outPath),
        pageCount,
        acceptedRows,
        outOfWindowRows,
        firstOpenTimeMs,
        lastOpenTimeMs,
        pages: pageLog
      };
    }
    throw error;
  } finally {
    await new Promise((resolve) => stream.end(resolve));
  }

  if (acceptedRows === 0) {
    throw new CollectionError("SERIES_EMPTY", {
      market,
      interval: series.label,
      outputFile: path.basename(outPath),
      pageCount,
      acceptedRows,
      outOfWindowRows,
      firstOpenTimeMs,
      lastOpenTimeMs,
      pages: pageLog
    });
  }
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
  const deps = { fetchImpl, now, sleep };
  const startedAtUtc = new Date(now()).toISOString();
  const seriesResults = [];
  let failure = null;

  for (const market of MARKETS) {
    for (const series of SERIES) {
      try {
        seriesResults.push(await fetchSeries(market, series, deps, outDir));
      } catch (error) {
        failure = error instanceof CollectionError ? error : new CollectionError("COLLECTION_IO_ERROR");
        if (failure.details?.outputFile) {
          const partialPath = path.join(outDir, failure.details.outputFile);
          if (fs.existsSync(partialPath)) {
            failure.details.partialNormalizedRowsSha256 = crypto.createHash("sha256")
              .update(fs.readFileSync(partialPath))
              .digest("hex");
          }
        }
        break;
      }
    }
    if (failure) break;
  }

  const pageDescriptors = [];
  const allSeries = [...seriesResults];
  if (failure?.details) allSeries.push(failure.details);
  for (const item of allSeries) {
    for (const page of item.pages || []) {
      if (page.retainedArtifactSha256) {
        pageDescriptors.push(item.market + "/" + item.interval + "/" + page.page + ":" + page.retainedArtifactSha256);
      }
    }
  }
  pageDescriptors.sort();
  const normalizedDescriptors = seriesResults
    .map((item) => item.market + "/" + item.interval + ":" + item.normalizedRowsSha256);
  if (failure?.details?.partialNormalizedRowsSha256) {
    normalizedDescriptors.push(
      failure.details.market + "/" + failure.details.interval + ":" + failure.details.partialNormalizedRowsSha256
    );
  }
  normalizedDescriptors.sort();

  const manifest = {
    schemaVersion: 2,
    status: failure ? "COLLECTION_INCOMPLETE" : "COLLECTION_COMPLETE_REQUIRES_PREREGISTRATION_REVIEW_BEFORE_EVALUATION",
    source: "UPBIT_PUBLIC_UNAUTHENTICATED_CANDLE_API",
    startedAtUtc,
    acquiredAtUtc: new Date(now()).toISOString(),
    acquisitionScriptSha256: crypto.createHash("sha256").update(fs.readFileSync(__filename)).digest("hex"),
    openTimeIntervalUtc: { startInclusive: isoZ(START_MS), endExclusive: isoZ(END_MS) },
    markets: [...MARKETS],
    completedSeries: seriesResults,
    partialSeries: failure?.details || null,
    retainedSourceArtifactsDatasetSha256: crypto.createHash("sha256").update(pageDescriptors.join("\n")).digest("hex"),
    normalizedDatasetSha256: crypto.createHash("sha256").update(normalizedDescriptors.join("\n")).digest("hex"),
    missingnessInterpretation: "Absent candle slots are unclassified and may reflect no trade or provider omission; no zero-volume row is synthesized.",
    provenanceLimit: "Provider responses are unsigned. In-scope raw JSON row bytes are retained. A full Fetch body is retained only when the response contains no out-of-window candle rows or is an HTTP error; when a success page contains cursor-boundary spillover, only exact in-scope row byte slices are retained and out-of-window OHLCV is discarded without field access. Full-body hashes are metadata only. Hashes establish reproducibility/integrity, not provider authenticity.",
    consumerRequirement: "For a complete collection only, sort retained rows by openTimeMs ascending and recheck uniqueness before any preregistered evaluation; no analysis is performed by this collector.",
    rateLimitPolicy: {
      minimumDelayBetweenSuccessfulPagesMs: MIN_REQUEST_DELAY_MS,
      delayWhenRemainingReqSecAtMostOneMs: LOW_REMAINING_DELAY_MS,
      apiErrorPolicy: "Persist available response body and selected headers, write an incomplete manifest, then stop; do not retry."
    },
    failure: failure ? { code: failure.code, market: failure.details?.market || null, interval: failure.details?.interval || null } : null,
    series: seriesResults
  };
  const manifestText = JSON.stringify(manifest, null, 2) + "\n";
  fs.writeFileSync(path.join(outDir, "manifest.json"), manifestText, { flag: "wx" });
  const result = {
    manifest,
    manifestSha256: crypto.createHash("sha256").update(manifestText).digest("hex"),
    errorCode: failure?.code || null
  };
  if (failure) {
    failure.result = result;
    throw failure;
  }
  return result;
}

if (require.main === module) {
  const outArg = process.argv[2];
  if (process.argv.length !== 3 || !outArg) {
    process.stderr.write("usage: node scripts/alpha-lab/fetch-x3-direct-history.js <new-output-directory-outside-repository>\\n");
    process.exitCode = 2;
  } else {
    collect({ outDir: outArg }).then((result) => {
      process.stdout.write(JSON.stringify({ status: result.manifest.status, manifestSha256: result.manifestSha256, outputDirectory: path.resolve(outArg) }) + "\\n");
    }).catch((error) => {
      if (error?.result) {
        process.stderr.write(JSON.stringify({
          status: error.result.manifest.status,
          errorCode: error.code || "COLLECTION_FAILED",
          manifestSha256: error.result.manifestSha256,
          outputDirectory: path.resolve(outArg)
        }) + "\\n");
      } else {
        process.stderr.write(String(error?.code || error?.message || "COLLECTION_FAILED") + "\\n");
      }
      process.exitCode = 1;
    });
  }
}

module.exports = {
  CollectionError,
  extractArrayElementSlices,
  END_MS,
  LOW_REMAINING_DELAY_MS,
  MARKETS,
  MIN_REQUEST_DELAY_MS,
  PAGE_SIZE,
  SERIES,
  START_MS,
  collect,
  isoZ,
  normalizeInScopeRow,
  parseUtcOpen,
  requestDelayMs,
  selectedResponseHeaders
};
