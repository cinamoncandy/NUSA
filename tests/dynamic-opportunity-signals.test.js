"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { rankDynamicOpportunity } = require("../scripts/alpha-lab/dynamic-opportunity-signals.js");

const decisionAt = Date.parse("2026-12-15T12:00:00Z");
const markets = Array.from({ length: 20 }, (_, i) => `KRW-${String(i).padStart(3, "0")}`);
function row(market, values = {}) {
  return { market, complete: true, featureEndAt: decisionAt, featureAvailableAt: decisionAt, return60m: -0.01, ...values };
}
function request(strategy, rows) {
  return { strategy, decisionAt, universeMarkets: markets, rows, universeComplete: true };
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
