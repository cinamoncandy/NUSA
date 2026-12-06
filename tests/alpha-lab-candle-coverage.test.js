"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { summarizeCoverageManifests, renderMarkdown } = require("../scripts/alpha-lab/candle-coverage.js");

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

  assert.deepEqual(report.markets, ["KRW-BTC", "KRW-ETH"]);
  assert.equal(report.intervals["1h"].markets[0].missingCandleCount, 1);
  assert.equal(report.intervals["1h"].markets[1].status, "NO_MANIFEST");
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
