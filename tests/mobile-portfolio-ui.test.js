const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildPortfolioViewModel } = require("../dist/apps/mobile/src/portfolioViewModel.js");

const response = (overrides = {}) => {
  const { account: accountOverrides, ...rest } = overrides;
  return {
  observedAt: "2026-08-03T00:00:00.000Z",
  mode: "PAPER",
  account: {
    available: true,
    cash: 500,
    equity: 1_000,
    unrealizedPnl: 100,
    markPrice: 500,
    position: { market: "KRW-BTC", quantity: 1, averagePrice: 400, realizedPnl: 25 },
    ...(accountOverrides ?? {})
  },
  openOrderCount: 2,
  ...rest
  };
};

test("Portfolio UI model reconciles equity and exposes position metrics", () => {
  const result = buildPortfolioViewModel(response());
  assert.equal(result.totalEquity, 1_000);
  assert.equal(result.assetValue, 500);
  assert.equal(result.totalPnl, 125);
  assert.equal(result.position.currentPrice, 500);
  assert.equal(result.returnRate, null, "return stays unavailable without a verified baseline");
});

test("Portfolio UI model snapshot is deterministic", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(buildPortfolioViewModel(response()))), {
    totalEquity: 1000,
    cash: 500,
    assetValue: 500,
    totalPnl: 125,
    realizedPnl: 25,
    unrealizedPnl: 100,
    returnRate: null,
    position: { market: "KRW-BTC", quantity: 1, averagePrice: 400, currentPrice: 500, unrealizedPnl: 100, realizedPnl: 25 },
    openOrderCount: 2
  });
});

test("Portfolio UI model fails closed for unavailable or inconsistent data", () => {
  assert.throws(() => buildPortfolioViewModel(response({ account: { available: false, reason: "MARKET_DATA_UNAVAILABLE" } })), /MARKET_DATA_UNAVAILABLE/);
  assert.throws(() => buildPortfolioViewModel(response({ account: { equity: 900 } })), /reconcile/);
});

test("Portfolio screen exposes server-backed values and does not derive account or position metrics", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "apps", "mobile", "src", "portfolioView.tsx"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "..", "apps", "mobile", "App.tsx"), "utf8");
  assert.match(source, /PAPER 서버 값 확인 불가/);
  assert.match(source, /모르는 값은 0으로 채우지 않습니다/);
  assert.match(source, /보유 종목 없음/);
  assert.match(source, /RefreshControl/);
  assert.match(source, /testID="portfolio-supervisor-summary"/);
  assert.match(source, /money\(account\?\.equity\)/);
  assert.match(source, /signedMoney\(account\?\.realizedPnl\)/);
  assert.match(source, /signedMoney\(account\?\.unrealizedPnl\)/);
  assert.match(source, /portfolio-server-positions/);
  assert.match(source, /position\.markPrice/);
  assert.match(source, /position\.openedAt === undefined/);
  assert.match(source, /portfolio-server-risk-summary/);
  assert.match(source, /formatRiskEvaluationAge\(riskSummary\?\.evaluatedAt\)/);
  assert.match(source, /label="노출 · 현재 낙폭 · 최대 낙폭 · 당일 손실" value="알 수 없음"/);
  assert.match(source, /const localModel = buildLocalModel\(localPortfolio\)/);
  assert.doesNotMatch(source, /buildLocalModel\(snapshot\)|snapshot\.account\.position\.quantity \*/);
  assert.match(source, /testID="portfolio-upbit-read-only"/);
  assert.match(source, /실계좌 잔고는 감독용 기준선이며 PAPER 성과와 절대 합산하지 않습니다\./);
  assert.doesNotMatch(source, /대표 포지션|대표 열린 포지션/);
  assert.doesNotMatch(source, /수익률/);
  assert.doesNotMatch(source, /testID="portfolio-summary"/);
  assert.doesNotMatch(source, /MetricTile/);
  assert.match(source, /PAPER ONLY · LIVE NONE · AI ZERO AUTHORITY/);
  assert.match(app, /detailSurface === "Portfolio" \? <PortfolioView/);
  assert.doesNotMatch(app, /activeTab === "Portfolio"/);
  assert.match(app, /<PortfolioView/);
});
