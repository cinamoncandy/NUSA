"use strict";

const INTERVAL_MS = Object.freeze({
  "1m": 60_000,
  "3m": 180_000,
  "5m": 300_000,
  "10m": 600_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "60m": 3_600_000,
  "240m": 14_400_000,
  "1d": 86_400_000,
});

const invalid = (reasonCode) => Object.freeze({ status: "INVALID", reasonCode });

function directionForReturn(value) {
  if (value > 0) return "UP";
  if (value < 0) return "DOWN";
  return "FLAT";
}

function trendForDirections(directions) {
  const unique = new Set(directions);
  if (unique.size !== 1) return "MIXED";
  const [direction] = unique;
  if (direction === "UP") return "UP_TREND";
  if (direction === "DOWN") return "DOWN_TREND";
  return "RANGE";
}

/**
 * Creates a descriptive, research-only multi-timeframe direction candidate
 * from existing MarketStateFrame observations. It is not a forecast or a
 * strategy decision. `asOf` is the decision cutoff; future rows are ignored.
 */
function assessMultiTimeframeDirection(input) {
  if (input == null || typeof input !== "object") return invalid("REQUEST_INVALID");
  const { market, asOf, intervals, frames } = input;
  if (typeof market !== "string" || market.trim().length === 0) return invalid("MARKET_INVALID");
  if (!Number.isSafeInteger(asOf) || asOf < 0) return invalid("AS_OF_INVALID");
  if (!Array.isArray(intervals) || intervals.length < 2) return invalid("INTERVALS_INVALID");
  if (!Array.isArray(frames) || frames.length === 0) return invalid("FRAMES_INVALID");

  const expected = new Set();
  for (const interval of intervals) {
    if (typeof interval !== "string" || !Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) {
      return invalid("INTERVAL_UNSUPPORTED");
    }
    if (expected.has(interval)) return invalid("INTERVAL_DUPLICATE");
    expected.add(interval);
  }

  const candidates = new Map([...expected].map((interval) => [interval, []]));
  for (const frame of frames) {
    if (frame == null || typeof frame !== "object" || frame.schemaVersion !== 1
      || !Number.isInteger(frame.lookbackPeriods) || frame.lookbackPeriods < 2
      || !Array.isArray(frame.markets)) {
      return invalid("FRAME_INVALID");
    }
    for (const observation of frame.markets) {
      if (observation == null || typeof observation !== "object") return invalid("OBSERVATION_INVALID");
      if (observation.market !== market || !expected.has(observation.interval)) continue;
      if (!Number.isSafeInteger(observation.asOf) || observation.asOf < 0) return invalid("OBSERVATION_TIME_INVALID");
      if (observation.asOf > asOf) continue;
      candidates.get(observation.interval).push({ frame, observation });
    }
  }

  const selected = [];
  for (const interval of [...expected].sort((left, right) => INTERVAL_MS[left] - INTERVAL_MS[right])) {
    const rows = candidates.get(interval);
    if (rows.length === 0) return invalid("OBSERVATION_MISSING");
    let latestAsOf = -1;
    for (const { observation } of rows) latestAsOf = Math.max(latestAsOf, observation.asOf);
    const latest = rows.filter(({ observation }) => observation.asOf === latestAsOf);
    if (latest.length !== 1) return invalid("OBSERVATION_AMBIGUOUS");

    const { observation, frame } = latest[0];
    if (!Number.isFinite(observation.lastClose) || observation.lastClose <= 0
      || !Number.isFinite(observation.lookbackReturn) || observation.lookbackReturn <= -1) {
      return invalid("OBSERVATION_VALUE_INVALID");
    }
    if (asOf - observation.asOf > INTERVAL_MS[interval]) return invalid("OBSERVATION_STALE");

    const direction = directionForReturn(observation.lookbackReturn);
    selected.push(Object.freeze({
      interval,
      barCloseAsOf: observation.asOf,
      lookbackPeriods: frame.lookbackPeriods,
      lookbackReturn: Object.is(observation.lookbackReturn, -0) ? 0 : observation.lookbackReturn,
      direction,
    }));
  }

  if (new Set(selected.map((entry) => entry.lookbackPeriods)).size !== 1) return invalid("LOOKBACK_MISMATCH");

  const trend = trendForDirections(selected.map((entry) => entry.direction));
  return Object.freeze({
    schemaVersion: 1,
    status: "VALID",
    market,
    decisionAsOf: asOf,
    trend,
    intervals: Object.freeze(selected),
  });
}

module.exports = { assessMultiTimeframeDirection };
