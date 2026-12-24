"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { assessMultiTimeframeDirection } = require("../scripts/alpha-lab/market-state-mtf.js");

const MARKET = "KRW-BTC";
const AS_OF = 86_400_000;
const INTERVALS = ["60m", "240m"];

function observation(market, interval, asOf, lookbackReturn, lastClose = 100) {
  return { market, interval, asOf, lookbackReturn, lastClose };
}

function frame(markets, lookbackPeriods = 20) {
  return { schemaVersion: 1, lookbackPeriods, markets };
}

function baselineFrames(market = MARKET) {
  return [frame([
    observation(market, "60m", AS_OF, 0.025),
    observation(market, "240m", AS_OF, 0.01),
  ])];
}

function assess(frames, overrides = {}) {
  return assessMultiTimeframeDirection({ market: MARKET, asOf: AS_OF, intervals: INTERVALS, frames, ...overrides });
}

function assertInvalidWithoutNumbers(result) {
  assert.equal(result.status, "INVALID");
  assert.deepEqual(Object.keys(result).sort(), ["reasonCode", "status"]);
  assert.equal(typeof result.reasonCode, "string");
}

test("multi-timeframe direction is deterministic and remains descriptive", () => {
  const frames = baselineFrames();
  const first = assess(frames);
  const second = assess(frames);

  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.status, "VALID");
  assert.equal(first.market, MARKET);
  assert.equal(first.trend, "UP_TREND");
  assert.deepEqual(first.intervals.map((entry) => entry.interval), ["60m", "240m"]);
  assert.ok(first.intervals.every((entry) => entry.direction === "UP"));
  assert.equal("probability" in first, false);
});

test("prefix direction is unchanged when future observations are appended", () => {
  const prefixFrames = baselineFrames();
  const futureFrame = frame([
    observation(MARKET, "60m", AS_OF + 3_600_000, -0.4),
    observation(MARKET, "240m", AS_OF + 14_400_000, -0.3),
  ]);

  assert.deepEqual(assess([...prefixFrames, futureFrame]), assess(prefixFrames));
});

test("latest eligible timeframe rows are selected without reading later rows", () => {
  const prior = frame([
    observation(MARKET, "60m", AS_OF - 3_600_000, -0.02),
    observation(MARKET, "240m", AS_OF - 3_600_000, -0.03),
  ]);
  const current = baselineFrames()[0];

  const result = assess([prior, current]);
  assert.equal(result.trend, "UP_TREND");
  assert.deepEqual(result.intervals.map((entry) => entry.barCloseAsOf), [AS_OF, AS_OF]);
});

test("mixed and flat directions are explicit and use no fitted threshold", () => {
  const mixed = assess([frame([
    observation(MARKET, "60m", AS_OF, 0.000001),
    observation(MARKET, "240m", AS_OF, -0.000001),
  ])]);
  const flat = assess([frame([
    observation(MARKET, "60m", AS_OF, 0),
    observation(MARKET, "240m", AS_OF, -0),
  ])]);

  assert.equal(mixed.trend, "MIXED");
  assert.equal(flat.trend, "RANGE");
});

test("generic market key supports BTC and ETH direction hooks independently", () => {
  const btc = assess(baselineFrames("KRW-BTC"));
  const eth = assess(baselineFrames("KRW-ETH"), { market: "KRW-ETH" });

  assert.equal(btc.market, "KRW-BTC");
  assert.equal(eth.market, "KRW-ETH");
});

test("missing, stale, corrupt, and ambiguous observations fail closed without numeric output", () => {
  const missing = assess([frame([observation(MARKET, "60m", AS_OF, 0.01)])]);
  const stale = assess([frame([
    observation(MARKET, "60m", AS_OF - 3_600_001, 0.01),
    observation(MARKET, "240m", AS_OF, 0.01),
  ])]);
  const corrupt = assess([frame([
    observation(MARKET, "60m", AS_OF, Number.NaN),
    observation(MARKET, "240m", AS_OF, 0.01),
  ])]);
  const ambiguous = assess([
    ...baselineFrames(),
    frame([observation(MARKET, "60m", AS_OF, 0.02)]),
  ]);

  for (const result of [missing, stale, corrupt, ambiguous]) assertInvalidWithoutNumbers(result);
  assert.equal(missing.reasonCode, "OBSERVATION_MISSING");
  assert.equal(stale.reasonCode, "OBSERVATION_STALE");
  assert.equal(corrupt.reasonCode, "OBSERVATION_VALUE_INVALID");
  assert.equal(ambiguous.reasonCode, "OBSERVATION_AMBIGUOUS");
});

test("invalid time, invalid price return, and malformed frame fail closed", () => {
  const badTime = assess([frame([
    observation(MARKET, "60m", Number.NaN, 0.01),
    observation(MARKET, "240m", AS_OF, 0.01),
  ])]);
  const impossibleReturn = assess([frame([
    observation(MARKET, "60m", AS_OF, -1.1),
    observation(MARKET, "240m", AS_OF, 0.01),
  ])]);
  const malformedFrame = assess([{ schemaVersion: 2, lookbackPeriods: 20, markets: [] }]);

  for (const result of [badTime, impossibleReturn, malformedFrame]) assertInvalidWithoutNumbers(result);
  assert.equal(badTime.reasonCode, "OBSERVATION_TIME_INVALID");
  assert.equal(impossibleReturn.reasonCode, "OBSERVATION_VALUE_INVALID");
  assert.equal(malformedFrame.reasonCode, "FRAME_INVALID");
});

test("incomparable lookback configurations fail closed", () => {
  const result = assess([
    frame([observation(MARKET, "60m", AS_OF, 0.01)], 20),
    frame([observation(MARKET, "240m", AS_OF, 0.01)], 10),
  ]);

  assertInvalidWithoutNumbers(result);
  assert.equal(result.reasonCode, "LOOKBACK_MISMATCH");
});
