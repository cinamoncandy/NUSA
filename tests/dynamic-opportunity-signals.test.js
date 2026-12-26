"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { rankDynamicOpportunity } = require("../scripts/alpha-lab/dynamic-opportunity-signals.js");

const decisionAt = Date.parse("2026-12-15T12:00:00Z");
const markets = Array.from({ length: 20 }, (_, i) => `KRW-${String(i).padStart(3, "0")}`);
function row(market, values = {}, featureEndAt = decisionAt, featureAvailableAt = featureEndAt) {
  return { market, complete: true, featureEndAt, featureAvailableAt, return60m: -0.01, ...values };
}
function request(strategy, rows, at = decisionAt, maxFeatureAgeMs = 120_000) {
  return { strategy, decisionAt: at, maxFeatureAgeMs, universeMarkets: markets, rows, universeComplete: true };
}

test("M0 ranks positive 60-minute momentum and abstains when all returns are nonpositive", () => {
  const rows = markets.map((m, i) => row(m, { return60m: i === 3 ? 0.04 : i === 8 ? 0.02 : -0.01 }));
  assert.equal(rankDynamicOpportunity(request("M0", rows)).selectedMarket, markets[3]);
  assert.equal(rankDynamicOpportunity(request("M0", rows.map((r) => ({ ...r, return60m: 0 })))).status, "NO_ELIGIBLE_OPPORTUNITY");
});

test("M1 requires positive acceleration and relative turnover above one", () => {
  const rows = markets.map((m, i) => row(m, { return15m: 0.01, previousReturn15m: 0, relativeTurnover15m: i === 2 ? 3 : 1 }));
  const out = rankDynamicOpportunity(request("M1", rows));
  assert.equal(out.selectedMarket, markets[2]);
  assert.equal(out.candidateCount, 1);
});

test("M1P rejects slowing declines and admits confirmed positive direction", () => {
  const fallingButSlowing = markets.map((m) => row(m, {
    return15m: -0.01, previousReturn15m: -0.03, relativeTurnover15m: 2,
  }));
  assert.equal(rankDynamicOpportunity(request("M1", fallingButSlowing)).status, "CANDIDATE_SELECTED");
  assert.equal(rankDynamicOpportunity(request("M1P", fallingButSlowing)).status, "NO_ELIGIBLE_OPPORTUNITY");

  const upward = fallingButSlowing.map((r, i) => i === 4
    ? { ...r, return15m: 0.01, previousReturn15m: 0, relativeTurnover15m: 2 }
    : r);
  assert.equal(rankDynamicOpportunity(request("M1P", upward)).selectedMarket, markets[4]);
});

test("M1P ranks qualified candidates by positive acceleration and relative turnover", () => {
  const rows = markets.map((m) => row(m, {
    return15m: -0.02, previousReturn15m: -0.01, relativeTurnover15m: 1,
  }));
  rows[2] = { ...rows[2], return15m: 0.02, previousReturn15m: 0, relativeTurnover15m: 2 };
  rows[7] = { ...rows[7], return15m: 0.01, previousReturn15m: 0, relativeTurnover15m: 8 };
  rows[11] = { ...rows[11], return15m: 0.03, previousReturn15m: 0.02, relativeTurnover15m: 3 };

  const out = rankDynamicOpportunity(request("M1P", rows));
  assert.equal(out.candidateCount, 3);
  assert.equal(out.selectedMarket, markets[7]);
  assert.ok(Math.abs(out.score - 0.01 * Math.log(8)) < 1e-12);
});

test("M2 requires a breakout above the prior high with elevated turnover", () => {
  const rows = markets.map((m, i) => row(m, {
    close: i === 1 ? 102 : i === 2 ? 104 : 99,
    prior24hHigh: 100,
    atr14h: i === 2 ? 4 : 1,
    relativeTurnover1h: 2,
  }));
  assert.equal(rankDynamicOpportunity(request("M2", rows)).selectedMarket, markets[1]);
});

test("M3 ranks positive relative strength together with liquidity and resolves ties by market code", () => {
  const rows = markets.map((m, i) => row(m, { return60m: i >= 18 ? 0.02 : 0, turnover24hKrw: i === 18 || i === 19 ? 10_000 : 100 }));
  assert.equal(rankDynamicOpportunity(request("M3", rows)).selectedMarket, markets[18]);
});

test("M3 liquidity percentile can change the selected market when relative strength is tied", () => {
  const rows = markets.map((m, i) => row(m, {
    return60m: i >= 18 ? 0.02 : 0,
    turnover24hKrw: i === 18 ? 100 : i === 19 ? 10_000 : 500,
  }));
  assert.equal(rankDynamicOpportunity(request("M3", rows)).selectedMarket, markets[19]);
});

test("M3 abstains when the whole universe has negative absolute returns", () => {
  const rows = markets.map((m, i) => row(m, { return60m: -0.20 + i * 0.005, turnover24hKrw: 1_000 + i }));
  const out = rankDynamicOpportunity(request("M3", rows));
  assert.equal(out.status, "NO_ELIGIBLE_OPPORTUNITY");
  assert.equal(out.selectedMarket, null);
});

test("M0 accepts a feature that arrives 1 ms after the hour when decision time follows availability", () => {
  const decisionTime = decisionAt + 1;
  const rows = markets.map((m, i) => row(m, { return60m: i === 3 ? 0.04 : -0.01 }, decisionAt, decisionTime));
  const out = rankDynamicOpportunity(request("M0", rows, decisionTime));
  assert.equal(out.status, "CANDIDATE_SELECTED");
  assert.equal(out.selectedMarket, markets[3]);
  assert.equal(out.decisionAt, decisionTime);
  assert.equal(out.timing.maxObservedAvailabilityLagMs, 1);
  assert.equal(out.timing.maxObservedFeatureAgeAtDecisionMs, 1);
});

test("accepts the inclusive 120-second completed-candle freshness boundary", () => {
  const boundaryAt = decisionAt + 120_000;
  const rows = markets.map((m) => row(m, { return60m: 0.01 }, decisionAt, boundaryAt));
  const out = rankDynamicOpportunity(request("M0", rows, boundaryAt));
  assert.equal(out.status, "CANDIDATE_SELECTED");
  assert.equal(out.timing.maxObservedAvailabilityLagMs, 120_000);
  assert.equal(out.timing.maxObservedFeatureAgeAtDecisionMs, 120_000);
});

test("rejects availability lag and decision-time age independently above the freshness limit", () => {
  const tooLateAt = decisionAt + 120_001;
  const lateRows = markets.map((m) => row(m, { return60m: 0.01 }, decisionAt, tooLateAt));
  assert.equal(rankDynamicOpportunity(request("M0", lateRows, tooLateAt)).reasonCode, "FEATURE_AVAILABILITY_TOO_LATE");

  const staleDecisionRows = markets.map((m) => row(m, { return60m: 0.01 }, decisionAt, decisionAt + 1));
  assert.equal(rankDynamicOpportunity(request("M0", staleDecisionRows, tooLateAt)).reasonCode, "FEATURE_TOO_OLD_AT_DECISION");
});

test("rejects the independently reviewed almost-one-hour late feature", () => {
  const delayedAt = decisionAt + 3_599_999;
  const rows = markets.map((m) => row(m, { return60m: 0.01 }, decisionAt, delayedAt));
  assert.equal(rankDynamicOpportunity(request("M0", rows, delayedAt)).reasonCode, "FEATURE_AVAILABILITY_TOO_LATE");
});

test("requires a positive freshness policy no greater than the canonical completed-candle limit", () => {
  const rows = markets.map((m) => row(m, { return60m: 0.01 }));
  const missingPolicy = request("M0", rows);
  delete missingPolicy.maxFeatureAgeMs;
  assert.equal(rankDynamicOpportunity(missingPolicy).reasonCode, "FEATURE_AGE_POLICY_MISSING_OR_INVALID");
  assert.equal(rankDynamicOpportunity(request("M0", rows, decisionAt, 0)).reasonCode, "FEATURE_AGE_POLICY_MISSING_OR_INVALID");
  assert.equal(rankDynamicOpportunity(request("M0", rows, decisionAt, 120_001)).reasonCode, "FEATURE_AGE_POLICY_MISSING_OR_INVALID");
});

test("features from the previous hour are stale after the next hourly bucket begins", () => {
  const nextHourDecisionAt = decisionAt + 3_600_000;
  const rows = markets.map((m) => row(m, { return60m: 0.01 }, decisionAt, decisionAt + 1));
  assert.equal(rankDynamicOpportunity(request("M0", rows, nextHourDecisionAt)).reasonCode, "STALE_FEATURE_INPUT");
});

test("ranker fails closed on incomplete universe, duplicate rows, and future feature availability", () => {
  const rows = markets.map((m) => row(m, { return60m: 0.01 }));
  assert.equal(rankDynamicOpportunity({ ...request("M0", rows), universeComplete: false }).reasonCode, "UNIVERSE_NOT_COMPLETE");
  assert.equal(rankDynamicOpportunity(request("M0", [...rows.slice(0, -1), rows[0]])).reasonCode, "DUPLICATE_OR_INVALID_MARKET_ROW");
  assert.equal(rankDynamicOpportunity(request("M0", rows.map((r, i) => i ? r : { ...r, featureAvailableAt: decisionAt + 1 }))).reasonCode, "FUTURE_FEATURE_AVAILABILITY");
  assert.equal(rankDynamicOpportunity(request("M0", rows.map((r, i) => i ? r : { ...r, featureEndAt: decisionAt + 1 }))).reasonCode, "FUTURE_FEATURE_INPUT");
  assert.equal(rankDynamicOpportunity(request("M0", rows.map((r, i) => i ? r : { ...r, featureEndAt: decisionAt - 60_000 }))).reasonCode, "STALE_FEATURE_INPUT");
});

test("ranker refuses missing market features and preserves zero-authority output", () => {
  const rows = markets.map((m) => row(m, { return60m: 0.02 }));
  rows[4] = { ...rows[4], complete: false };
  const out = rankDynamicOpportunity(request("M0", rows));
  assert.equal(out.status, "INSUFFICIENT_DATA");
  assert.equal(out.reasonCode, "INCOMPLETE_MARKET_FEATURES");
  assert.equal(out.authority, "ZERO_AUTHORITY");
});
