"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../..");
const DEFAULT_CUTOFF = "2026-11-05T00:00:00.000Z";
const REPORT_DATE = "2026-12-06";
const INTERVALS = Object.freeze({
  "5m": 5 * 60 * 1000,
  "60m": 60 * 60 * 1000
});
const DEFAULT_MANIFESTS = Object.freeze([
  "docs/research-data/history-mining-upbit-60m-manifest-2026-11-23.json"
]);

function parseUtc(value, name) {
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a valid UTC timestamp`);
  return parsed;
}

function validateEntry(fileName, metadata, intervalMinutes) {
  const intervalMs = intervalMinutes * 60 * 1000;
  const rows = metadata?.rows;
  const firstStartMs = metadata?.firstStartMs;
  const lastStartMs = metadata?.lastStartMs;
  const expectedCount = metadata?.listedBars ?? metadata?.listedHours;
  const recordedMissing = metadata?.missingBars ?? metadata?.missingHours;
  if (!Number.isSafeInteger(rows) || rows < 0
      || !Number.isSafeInteger(firstStartMs) || firstStartMs < 0
      || !Number.isSafeInteger(lastStartMs) || lastStartMs < firstStartMs
      || !Number.isSafeInteger(expectedCount) || expectedCount < 1
      || !Number.isSafeInteger(recordedMissing) || recordedMissing < 0) {
    throw new Error(`${fileName} has incomplete or invalid coverage metadata`);
  }
  if ((lastStartMs - firstStartMs) % intervalMs !== 0) {
    throw new Error(`${fileName} has non-aligned interval boundaries`);
  }
  const rangeCount = Math.floor((lastStartMs - firstStartMs) / intervalMs) + 1;
  if (rangeCount !== expectedCount || rows + recordedMissing !== expectedCount) {
    throw new Error(`${fileName} coverage counts do not reconcile`);
  }
  const missingFraction = recordedMissing / expectedCount;
  const reportedFraction = metadata.missingShare;
  if (reportedFraction !== undefined
      && (typeof reportedFraction !== "number" || !Number.isFinite(reportedFraction)
        || Math.abs(reportedFraction - missingFraction) > 0.000050000001)) {
    throw new Error(`${fileName} missingShare does not reconcile with counts`);
  }
  return {
    rows,
    firstStartMs,
    lastStartMs,
    expectedCount,
    missingCount: recordedMissing,
    missingFraction
  };
}

function summarizeCoverageManifests(manifests, options = {}) {
  if (!Array.isArray(manifests)) throw new Error("manifests must be an array");
  const cutoffExclusiveUtc = options.cutoffExclusiveUtc ?? DEFAULT_CUTOFF;
  const cutoffMs = parseUtc(cutoffExclusiveUtc, "cutoffExclusiveUtc");
  const selected = new Map();
  const discoveredMarkets = new Set();
  const sourceManifests = [];
  const excludedCrossingCutoff = [];

  for (const source of manifests) {
    if (source == null || typeof source !== "object" || source.document == null || typeof source.document !== "object") {
      throw new Error("each manifest source must include a document object");
    }
    const document = source.document;
    if (document.source !== "upbit-public-60m" && document.source !== "upbit-public-5m") {
      continue;
    }
    if (document.files == null || typeof document.files !== "object" || Array.isArray(document.files)) {
      throw new Error("manifest.files must be an object");
    }
    const usedEntries = [];
    for (const fileName of Object.keys(document.files)) {
      // Ignore holdback keys without reading their metadata values. The manifest JSON
      // itself is parsed, but no holdback entry or candle CSV is used in this report.
      const match = /^(KRW-[A-Z0-9]+)_discovery_(5m|60m)\.csv$/.exec(fileName);
      if (match == null) continue;
      const metadata = document.files[fileName];
      const [, market, interval] = match;
      discoveredMarkets.add(market);
      const intervalMinutes = interval === "5m" ? 5 : 60;
      const entry = validateEntry(fileName, metadata, intervalMinutes);
      const intervalMs = INTERVALS[interval];
      // Exclude the whole segment if a candle reaches or crosses the protected cutoff.
      if (entry.lastStartMs + intervalMs >= cutoffMs) {
        excludedCrossingCutoff.push({ market, interval: interval === "60m" ? "1h" : interval, source: source.path });
        continue;
      }
      const intervalLabel = interval === "60m" ? "1h" : interval;
      const key = `${market}|${intervalLabel}`;
      if (selected.has(key)) throw new Error(`duplicate discovery coverage segment for ${key}`);
      const coverage = {
        status: "MANIFEST_REPORTED",
        market,
        interval: intervalLabel,
        startUtc: new Date(entry.firstStartMs).toISOString(),
        lastCandleStartUtc: new Date(entry.lastStartMs).toISOString(),
        observedCandleCount: entry.rows,
        expectedCandleCount: entry.expectedCount,
        missingCandleCount: entry.missingCount,
        missingFraction: entry.missingFraction,
        contiguousGapLocationsAvailable: false,
        candleFileContentsRead: false
      };
      selected.set(key, coverage);
      usedEntries.push(key);
    }
    if (usedEntries.length > 0) {
      sourceManifests.push({
        path: source.path,
        sha256: source.sha256,
        source: document.source,
        discoveryEntriesUsed: usedEntries.sort()
      });
    }
  }

  const markets = [...discoveredMarkets].sort();
  const intervalResults = {};
  for (const interval of ["5m", "1h"]) {
    const byMarket = markets.map((market) => selected.get(`${market}|${interval}`) ?? {
      status: "NO_MANIFEST",
      market,
      interval,
      observedCandleCount: null,
      expectedCandleCount: null,
      missingCandleCount: null,
      missingFraction: null,
      contiguousGapLocationsAvailable: false,
      candleFileContentsRead: false
    });
    const covered = byMarket.filter((entry) => entry.status === "MANIFEST_REPORTED").length;
    intervalResults[interval] = {
      status: covered === 0 ? "NO_MANIFEST" : covered === markets.length ? "MANIFESTS_REPORTED" : "PARTIAL_MANIFEST_COVERAGE",
      markets: byMarket
    };
  }

  const excluded5mSegments = excludedCrossingCutoff.filter((entry) => entry.interval === "5m");
  const fiveMinuteMarkets = intervalResults["5m"].markets;
  const uncoveredFiveMinuteMarkets = fiveMinuteMarkets.filter((entry) => entry.status === "NO_MANIFEST");
  const limitations = [
    "Manifest counts are reconciled arithmetically; underlying candle CSV contents are not opened or hash-verified.",
    "This report includes aggregate missing counts only; it does not list individual gap timestamps.",
    "Manifest-reported ranges do not establish current data freshness or coverage outside the supplied market set."
  ];
  if (intervalResults["5m"].status === "NO_MANIFEST") {
    limitations.push(excluded5mSegments.length > 0
      ? "No 5m coverage remains after cutoff filtering; excluded segments are not reported as observed coverage, and missing coverage is unknown, not zero."
      : "No safe 5m discovery coverage was present in the supplied manifest inputs; 5m coverage is unknown, not zero.");
  } else if (uncoveredFiveMinuteMarkets.length > 0) {
    limitations.push(`5m coverage is unavailable for ${uncoveredFiveMinuteMarkets.length} of ${fiveMinuteMarkets.length} discovered markets; NO_MANIFEST means unknown, not zero.`);
    if (excluded5mSegments.length > 0) {
      limitations.push(`${excluded5mSegments.length} 5m segment(s) were excluded by the protected cutoff; see excludedSegmentsCrossingCutoff.`);
    }
  }

  return {
    schemaVersion: 1,
    reportDateUtc: options.reportDateUtc ?? REPORT_DATE,
    sourcePolicy: "TRACKED_MANIFEST_JSON; DISCOVERY METADATA ONLY; HOLD-BACK VALUES NOT USED; NO CANDLE CSV CONTENTS",
    cutoffExclusiveUtc,
    markets,
    intervals: intervalResults,
    sources: sourceManifests.sort((a, b) => a.path.localeCompare(b.path)),
    excludedSegmentsCrossingCutoff: excludedCrossingCutoff.sort((a, b) => `${a.market}|${a.interval}`.localeCompare(`${b.market}|${b.interval}`)),
    limitations
  };
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function loadManifest(relativePath) {
  const absolutePath = path.resolve(ROOT, relativePath);
  const document = JSON.parse(fs.readFileSync(absolutePath, "utf8"));
  return { path: relativePath, sha256: sha256File(absolutePath), document };
}

function renderMarkdown(summary) {
  const lines = [
    "# Alpha Lab X1 — KRW candle coverage and gaps",
    "",
    `Report date: ${summary.reportDateUtc} UTC`,
    "",
    `Protected cutoff: candles ending at or after ${summary.cutoffExclusiveUtc} are excluded.`,
    "",
    "Inputs: tracked manifest metadata only; discovery segments only. No candle CSVs, holdout/hold-back segments, order-book data, or network fetches were used.",
    "",
    "## Results",
    "",
    "| Interval | Market | Coverage | Observed | Expected | Missing | Missing share |",
    "|---|---|---:|---:|---:|---:|---:|"
  ];
  for (const interval of ["5m", "1h"]) {
    for (const item of summary.intervals[interval].markets) {
      lines.push(`| ${interval} | ${item.market} | ${item.status} | ${item.observedCandleCount ?? "—"} | ${item.expectedCandleCount ?? "—"} | ${item.missingCandleCount ?? "—"} | ${item.missingFraction == null ? "—" : `${(item.missingFraction * 100).toFixed(4)}%`} |`);
    }
  }
  lines.push("", "## Limits", "", ...summary.limitations.map((item) => `- ${item}`), "");
  return lines.join("\n");
}

function generateReport(options = {}) {
  const manifestPaths = options.manifestPaths ?? DEFAULT_MANIFESTS;
  const manifests = manifestPaths.map(loadManifest);
  const summary = summarizeCoverageManifests(manifests, options);
  const jsonPath = path.join(ROOT, "docs/research-data/alpha-lab-candle-coverage-x1-2026-12-06.json");
  const markdownPath = path.join(ROOT, "docs/ALPHA_LAB_CANDLE_COVERAGE_X1_2026-12-06.md");
  fs.writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`);
  fs.writeFileSync(markdownPath, renderMarkdown(summary));
  return { summary, jsonPath, markdownPath };
}

if (require.main === module) {
  try {
    const { summary, jsonPath, markdownPath } = generateReport();
    process.stdout.write(`Wrote ${path.relative(ROOT, jsonPath)} and ${path.relative(ROOT, markdownPath)}\n`);
    process.stdout.write(`Manifest-reported 1h markets: ${summary.intervals["1h"].markets.filter((entry) => entry.status === "MANIFEST_REPORTED").length}; 5m: ${summary.intervals["5m"].status}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

module.exports = { summarizeCoverageManifests, renderMarkdown };
