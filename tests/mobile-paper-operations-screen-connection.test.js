const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildPersonalPaperOperationsSnapshot } = require("../dist/packages/contracts/src/personalPaperOperations.js");
const { parsePersonalPaperOperationsSnapshot } = require("../dist/apps/mobile/src/personalPaperOperationsClient.js");
const { shouldWarnAboutOrderHistoryTruncation } = require("../dist/apps/mobile/src/orderHistory.js");
const { mapPersonalPaperClosedTrades } = require("../dist/apps/mobile/src/tradeHistoryJournalScreen.js");
const { formatRiskEvaluationAge } = require("../dist/apps/mobile/src/paperOperationsPresentation.js");

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);

function makeSnapshot(optional = {}) {
  const dashboard = {
    apiVersion: "1", generatedAt: NOW, mode: "PAPER", killSwitchActive: false, overallHealth: "HEALTHY", tradingAllowed: true,
    headline: "PAPER healthy", issues: [], deployableCapital: 1_000, deployedCapital: 500, cashCapital: 500,
    reservedCapital: 0, spotCapital: 500, futuresCapital: 0, positions: [], decisions: [], staleIntelligenceSources: []
  };
  const operations = {
    runtimeState: "READY", schedulerRunning: true, schedulerMode: "OBSERVE", pipelineStage: "MONITORING", transport: "ONLINE",
    killSwitchActive: false, accountHalted: false, pendingWrites: 0, lastEventAt: NOW, updatedAt: NOW
  };
  return buildPersonalPaperOperationsSnapshot({ dashboard, research: null, operations, ...optional }, NOW);
}

const closedTrade = {
  id: "trade-server-1", timestamp: NOW - 60_000, symbol: "KRW-BTC", strategy: "trend-v1", direction: "LONG",
  entryPrice: 100, exitPrice: 110, quantity: 2, holdingTimeMs: 60_000, pnl: 18, fees: 2, status: "FILLED",
  rMultiple: 0.9, slippage: 1, mae: -2, mfe: 12, exitEfficiency: 0.8, ruleViolations: ["LATE_EXIT"]
};

test("old server responses keep optional projections absent and core snapshot available", () => {
  const parsed = parsePersonalPaperOperationsSnapshot(makeSnapshot(), NOW);
  for (const field of ["positions", "closedTrades", "riskSummary", "strategyStats"]) assert.equal(parsed[field], undefined, field);
  assert.equal(parsed.liveAuthority, "NONE");
  assert.equal(parsed.productionMutationAllowed, false);
});

test("valid server projections survive parsing and closed trades map without client-derived metrics", () => {
  const sample = {
    positions: [{ symbol: "KRW-ETH", quantity: 1.5, averagePrice: 200, markPrice: 210, unrealizedPnl: 15 }],
    closedTrades: [closedTrade],
    riskSummary: { evaluatedAt: NOW - 5_000, consecutiveLosses: 2 },
    strategyStats: [{ strategyId: "trend-v1", closedTrades: 3, winRate: 0.5, netPnl: 42, maxDrawdown: 0.1 }]
  };
  const parsed = parsePersonalPaperOperationsSnapshot(makeSnapshot(sample), NOW);
  assert.deepEqual(parsed.positions, sample.positions);
  assert.deepEqual(parsed.closedTrades, sample.closedTrades);
  assert.deepEqual(parsed.riskSummary, sample.riskSummary);
  assert.deepEqual(parsed.strategyStats, sample.strategyStats);

  const [mapped] = mapPersonalPaperClosedTrades(parsed.closedTrades);
  for (const key of ["id", "timestamp", "symbol", "strategy", "direction", "entryPrice", "exitPrice", "quantity", "holdingTimeMs", "pnl", "fees", "rMultiple", "slippage", "mae", "mfe", "exitEfficiency", "ruleViolations"]) {
    assert.deepEqual(mapped[key], closedTrade[key]);
  }
  assert.equal(mapped.status, "FILLED");
  assert.equal(mapped.maximumProfit, null);
  assert.equal(mapped.maximumLoss, null);
  assert.deepEqual(mapped.executionTimeline, []);
});

test("malformed optional projections are dropped independently without crashing or hiding valid fields", () => {
  const base = makeSnapshot();
  const payload = {
    ...base,
    positions: [{ symbol: "KRW-ETH", quantity: -1, averagePrice: 200, markPrice: 210, unrealizedPnl: 15 }],
    closedTrades: [closedTrade],
    riskSummary: { evaluatedAt: NOW, consecutiveLosses: -1 },
    strategyStats: [{ strategyId: "bad", closedTrades: "many", winRate: 0.5, netPnl: 4, maxDrawdown: 0.1 }]
  };
  const parsed = parsePersonalPaperOperationsSnapshot(payload, NOW);
  assert.equal(parsed.positions, undefined);
  assert.deepEqual(parsed.closedTrades, [closedTrade]);
  assert.equal(parsed.riskSummary, undefined);
  assert.equal(parsed.strategyStats, undefined);
  assert.equal(parsed.health, "HEALTHY");
  assert.throws(() => parsePersonalPaperOperationsSnapshot({ ...base, productionMutationAllowed: true }, NOW));
});

test("risk age is a display-only time label and order truncation uses explicit flag before fallback", () => {
  assert.equal(formatRiskEvaluationAge(NOW - 59_000, NOW), "방금 전 기준");
  assert.equal(formatRiskEvaluationAge(NOW - 5 * 60_000, NOW), "5분 전 기준");
  assert.equal(formatRiskEvaluationAge(NOW + 1, NOW), "알 수 없음");
  assert.equal(formatRiskEvaluationAge(undefined, NOW), "알 수 없음");
  assert.equal(shouldWarnAboutOrderHistoryTruncation(Array(20).fill({}), true), true);
  assert.equal(shouldWarnAboutOrderHistoryTruncation(Array(750).fill({}), undefined), true);
  assert.equal(shouldWarnAboutOrderHistoryTruncation(Array(749).fill({}), undefined), false);
  assert.equal(shouldWarnAboutOrderHistoryTruncation(Array(750).fill({}), false), false);
});

test("screen wiring is display-only and distinguishes absent from empty server data", () => {
  const root = path.join(__dirname, "..");
  const app = fs.readFileSync(path.join(root, "apps/mobile/App.tsx"), "utf8");
  const portfolio = fs.readFileSync(path.join(root, "apps/mobile/src/portfolioView.tsx"), "utf8");
  const orders = fs.readFileSync(path.join(root, "apps/mobile/src/orderHistoryView.tsx"), "utf8");
  assert.match(app, /positions=\{snapshot\?\.positions\}/);
  assert.match(app, /riskSummary=\{snapshot\?\.riskSummary\}/);
  assert.match(app, /closedTrades=\{snapshot\?\.closedTrades\}/);
  assert.match(portfolio, /아직 서버가 값을 주지 않아요/);
  assert.match(portfolio, /서버가 열린 PAPER 포지션이 없다고 응답했습니다/);
  assert.match(portfolio, /위험 요약/);
  assert.match(orders, /closed-trades-unknown/);
  assert.match(orders, /closed-trades-empty/);
  assert.match(orders, /order-history-truncation-note/);
  assert.doesNotMatch(orders, /placeOrder|cancelOrder|submitPersonalPaperOrder|fetch\(/);
});
