"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const test = require("node:test");
const { summarizeCoverageManifests, renderMarkdown } = require("../scripts/alpha-lab/candle-coverage.js");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

const stamp = (value) => Date.parse(value);

function sourceWith(entries) {
  return {
    path: "synthetic-manifest.json",
    sha256: "a".repeat(64),
    document: { source: "upbit-public-60m", files: entries }
  };
}

test("coverage summarizes discovery metadata, excludes holdback, and treats absent intervals as unknown", () => {
  const report = summarizeCoverageManifests([
    sourceWith({
      "KRW-BTC_discovery_60m.csv": {
        rows: 2, firstStartMs: stamp("2026-11-04T20:00:00Z"), lastStartMs: stamp("2026-11-04T22:00:00Z"),
        listedHours: 3, missingHours: 1, missingShare: 1 / 3
      },
      "KRW-BTC_holdback_60m.csv": {
        rows: 999, firstStartMs: stamp("2026-12-01T00:00:00Z"), lastStartMs: stamp("2026-12-01T23:00:00Z"),
        listedHours: 24, missingHours: 0, missingShare: 0
      },
      "KRW-ETH_discovery_5m.csv": {
        rows: 4, firstStartMs: stamp("2026-11-04T23:35:00Z"), lastStartMs: stamp("2026-11-04T23:50:00Z"),
        listedBars: 4, missingBars: 0, missingShare: 0
      },
      "KRW-SOL_discovery_60m.csv": {
        rows: 2, firstStartMs: stamp("2026-11-04T22:00:00Z"), lastStartMs: stamp("2026-11-05T00:00:00Z"),
        listedHours: 3, missingHours: 1, missingShare: 1 / 3
      }
    })
  ], { cutoffExclusiveUtc: "2026-11-05T00:00:00Z" });

  assert.deepEqual(report.markets, ["KRW-BTC", "KRW-ETH", "KRW-SOL"]);
  assert.equal(report.intervals["1h"].markets[0].missingCandleCount, 1);
  assert.equal(report.intervals["1h"].markets[1].status, "NO_MANIFEST");
  assert.equal(report.intervals["1h"].markets[2].status, "NO_MANIFEST");
  assert.equal(report.intervals["5m"].markets[0].status, "NO_MANIFEST");
  assert.equal(report.intervals["5m"].markets[1].observedCandleCount, 4);
  assert.equal(report.excludedSegmentsCrossingCutoff.length, 1);
  assert.equal(report.intervals["1h"].markets.some((entry) => entry.observedCandleCount === 999), false);
  assert.match(renderMarkdown(report), /NO_MANIFEST/);
});

test("manifest count disagreement fails closed", () => {
  assert.throws(() => summarizeCoverageManifests([
    sourceWith({
      "KRW-BTC_discovery_60m.csv": {
        rows: 2, firstStartMs: stamp("2026-11-04T20:00:00Z"), lastStartMs: stamp("2026-11-04T22:00:00Z"),
        listedHours: 4, missingHours: 0, missingShare: 0
      }
    })
  ]), /coverage counts do not reconcile/);
});

test("duplicate discovery coverage for one market and interval is rejected rather than double-counted", () => {
  const entry = {
    rows: 1, firstStartMs: stamp("2026-11-04T21:00:00Z"), lastStartMs: stamp("2026-11-04T21:00:00Z"),
    listedHours: 1, missingHours: 0, missingShare: 0
  };
  assert.throws(() => summarizeCoverageManifests([
    sourceWith({ "KRW-BTC_discovery_60m.csv": entry }),
    sourceWith({ "KRW-BTC_discovery_60m.csv": entry })
  ]), /duplicate discovery coverage segment/);
});


test("holdback metadata is not dereferenced", () => {
  const files = {
    "KRW-BTC_discovery_60m.csv": {
      rows: 1, firstStartMs: stamp("2026-11-04T21:00:00Z"), lastStartMs: stamp("2026-11-04T21:00:00Z"),
      listedHours: 1, missingHours: 0, missingShare: 0
    }
  };
  Object.defineProperty(files, "KRW-BTC_holdback_60m.csv", {
    enumerable: true,
    get() { throw new Error("holdback metadata must not be read"); }
  });
  const report = summarizeCoverageManifests([{
    path: "synthetic-manifest.json", sha256: "a".repeat(64), document: { source: "upbit-public-60m", files }
  }]);
  assert.equal(report.intervals["1h"].markets[0].observedCandleCount, 1);
});

test("X1 stays outside product and operational import paths", () => {
  const trackedFiles = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8"
  }).split("\0").filter(Boolean);
  const sourceFile = /\.(?:[cm]?js|jsx?|tsx?|json|ya?ml|sh|ps1|bat|cmd)$/i;
  const testPath = /(?:^|\/)(?:tests?|__tests__)(?:\/|$)/i;
  const testFile = /\.(?:test|spec)\.[^.]+$/i;
  const boundaryPath = /^(?:apps\/|deploy\/|\.github\/|packages\/|services\/|scripts\/)/;
  const x1Path = "scripts/alpha-lab/candle-coverage.js";
  const importers = trackedFiles.filter((file) => {
    if (!sourceFile.test(file) || testPath.test(file) || testFile.test(file) || file === x1Path) return false;
    if (!boundaryPath.test(file) || file.startsWith("scripts/alpha-lab/")) return false;
    return fs.readFileSync(path.join(ROOT, file), "utf8").includes("candle-coverage");
  });

  assert.deepEqual(importers, [], "product/shared/deploy/release source must not import the research-only X1 module");
});
