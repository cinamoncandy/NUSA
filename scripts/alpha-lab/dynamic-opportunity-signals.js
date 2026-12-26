"use strict";

const STRATEGIES = new Set(["M0", "M1", "M1P", "M2", "M3"]);
const MIN_UNIVERSE = 20;
const HOUR_MS = 3_600_000;
// Reuse the existing active/validated completed-candle freshness ceiling in featureRegistry.ts.
const MAX_COMPLETED_CANDLE_FEATURE_AGE_MS = 120_000;

function finite(value) { return Number.isFinite(value); }
function compareMarket(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function insufficient(reasonCode) {
  return { status: "INSUFFICIENT_DATA", reasonCode, action: "RESEARCH_RANK_ONLY", authority: "ZERO_AUTHORITY" };
}

function validateRequest(request) {
  if (!request || !STRATEGIES.has(request.strategy)) return "INVALID_STRATEGY";
  if (!Number.isSafeInteger(request.decisionAt) || request.decisionAt <= 0) return "INVALID_DECISION_TIME";
  if (!Number.isSafeInteger(request.maxFeatureAgeMs) || request.maxFeatureAgeMs <= 0 || request.maxFeatureAgeMs > MAX_COMPLETED_CANDLE_FEATURE_AGE_MS) return "FEATURE_AGE_POLICY_MISSING_OR_INVALID";
  const decisionHour = Math.floor(request.decisionAt / HOUR_MS) * HOUR_MS;
  if (request.universeComplete !== true) return "UNIVERSE_NOT_COMPLETE";
  if (!Array.isArray(request.universeMarkets) || !Array.isArray(request.rows)) return "UNIVERSE_INPUT_MISSING";
  if (request.universeMarkets.length < MIN_UNIVERSE) return "UNIVERSE_BELOW_MINIMUM";
  if (request.universeMarkets.some((market) => typeof market !== "string" || !market.startsWith("KRW-"))) return "INVALID_UNIVERSE";
  const expected = [...request.universeMarkets].sort(compareMarket);
  if (new Set(expected).size !== expected.length) return "INVALID_UNIVERSE";
  if (request.rows.length !== expected.length) return "UNIVERSE_ROW_COUNT_MISMATCH";
  const rows = new Map();
  for (const row of request.rows) {
    if (!row || typeof row.market !== "string" || rows.has(row.market)) return "DUPLICATE_OR_INVALID_MARKET_ROW";
    if (!expected.includes(row.market)) return "MARKET_ROW_OUTSIDE_UNIVERSE";
    if (row.complete !== true) return "INCOMPLETE_MARKET_FEATURES";
    if (!Number.isSafeInteger(row.featureEndAt) || row.featureEndAt > request.decisionAt) return "FUTURE_FEATURE_INPUT";
    if (row.featureEndAt !== decisionHour) return "STALE_FEATURE_INPUT";
    if (!Number.isSafeInteger(row.featureAvailableAt) || row.featureAvailableAt > request.decisionAt) return "FUTURE_FEATURE_AVAILABILITY";
    if (row.featureAvailableAt < row.featureEndAt) return "FEATURE_AVAILABLE_BEFORE_END";
    if (row.featureAvailableAt - row.featureEndAt > request.maxFeatureAgeMs) return "FEATURE_AVAILABILITY_TOO_LATE";
    if (request.decisionAt - row.featureEndAt > request.maxFeatureAgeMs) return "FEATURE_TOO_OLD_AT_DECISION";
    rows.set(row.market, row);
  }
  if (expected.some((market) => !rows.has(market))) return "UNIVERSE_ROW_MISSING";
  const acceptedRows = [...rows.values()];
  return {
    rows: acceptedRows,
    maxObservedAvailabilityLagMs: Math.max(...acceptedRows.map((row) => row.featureAvailableAt - row.featureEndAt)),
    maxObservedFeatureAgeAtDecisionMs: Math.max(...acceptedRows.map((row) => request.decisionAt - row.featureEndAt)),
  };
}

function requiredFinite(rows, names) {
  return rows.every((row) => names.every((name) => finite(row[name])));
}

function rankPercentiles(rows, valueOf) {
  const ordered = rows.map((row) => ({ row, value: valueOf(row) }))
    .sort((a, b) => a.value - b.value || compareMarket(a.row.market, b.row.market));
  const out = new Map();
  for (let start = 0; start < ordered.length;) {
    let end = start + 1;
    while (end < ordered.length && ordered[end].value === ordered[start].value) end += 1;
    const averageRank = (start + 1 + end) / 2;
    const percentile = ordered.length === 1 ? 1 : (averageRank - 1) / (ordered.length - 1);
    for (let index = start; index < end; index += 1) out.set(ordered[index].row.market, percentile);
    start = end;
  }
  return out;
}

function candidatesFor(strategy, rows) {
  if (strategy === "M0") {
    if (!requiredFinite(rows, ["return60m"])) return null;
    return rows.filter((row) => row.return60m > 0).map((row) => ({ market: row.market, score: row.return60m }));
  }
  if (strategy === "M1" || strategy === "M1P") {
    if (!requiredFinite(rows, ["return15m", "previousReturn15m", "relativeTurnover15m"]) || rows.some((row) => row.relativeTurnover15m <= 0)) return null;
    return rows.map((row) => ({ row, acceleration: row.return15m - row.previousReturn15m }))
      .filter((x) => x.acceleration > 0 && x.row.relativeTurnover15m > 1
        && (strategy !== "M1P" || x.row.return15m > 0))
      .map((x) => ({ market: x.row.market, score: x.acceleration * Math.log(x.row.relativeTurnover15m) }));
  }
  if (strategy === "M2") {
    if (!requiredFinite(rows, ["close", "prior24hHigh", "atr14h", "relativeTurnover1h"]) || rows.some((row) => row.prior24hHigh <= 0 || row.atr14h <= 0 || row.relativeTurnover1h <= 0)) return null;
    return rows.map((row) => ({ row, breakout: (row.close - row.prior24hHigh) / row.atr14h }))
      .filter((x) => x.breakout > 0 && x.row.relativeTurnover1h > 1)
      .map((x) => ({ market: x.row.market, score: x.breakout * Math.log(x.row.relativeTurnover1h) }));
  }
  if (!requiredFinite(rows, ["return60m", "turnover24hKrw"]) || rows.some((row) => row.turnover24hKrw <= 0)) return null;
  const benchmark = median(rows.map((row) => row.return60m));
  const eligible = rows.filter((row) => row.return60m > 0 && row.return60m > benchmark);
  const strength = rankPercentiles(eligible, (row) => row.return60m - benchmark);
  const liquidity = rankPercentiles(eligible, (row) => Math.log(row.turnover24hKrw));
  return eligible.map((row) => ({
    market: row.market,
    score: (strength.get(row.market) + liquidity.get(row.market)) / 2,
  }));
}

/**
 * Research-only M0-M3 opportunity ranker. Inputs are point-in-time features, not orders.
 * The caller must supply the complete active KRW universe and availability timestamps.
 */
function rankDynamicOpportunity(request) {
  const checked = validateRequest(request);
  if (typeof checked === "string") return insufficient(checked);
  const candidates = candidatesFor(request.strategy, checked.rows);
  if (candidates == null) return insufficient("FEATURES_MISSING_OR_INVALID");
  if (candidates.some((candidate) => !finite(candidate.score))) return insufficient("NONFINITE_SCORE");
  candidates.sort((a, b) => b.score - a.score || compareMarket(a.market, b.market));
  const selected = candidates[0] || null;
  return {
    status: selected ? "CANDIDATE_SELECTED" : "NO_ELIGIBLE_OPPORTUNITY",
    strategy: request.strategy,
    decisionAt: request.decisionAt,
    candidateCount: candidates.length,
    timing: {
      maxFeatureAgeMs: request.maxFeatureAgeMs,
      maxObservedAvailabilityLagMs: checked.maxObservedAvailabilityLagMs,
      maxObservedFeatureAgeAtDecisionMs: checked.maxObservedFeatureAgeAtDecisionMs,
    },
    selectedMarket: selected?.market ?? null,
    score: selected?.score ?? null,
    action: "RESEARCH_RANK_ONLY",
    authority: "ZERO_AUTHORITY",
  };
}

module.exports = { rankDynamicOpportunity };
