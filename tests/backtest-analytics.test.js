const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeEquityCurve, calculateExposure, calculatePerformanceMetrics, matchTrades } = require("../dist/apps/desktop/src/strategy/backtestAnalytics.js");
const { runBacktest } = require("../dist/apps/desktop/src/strategy/backtestEngine.js");

const order = (id, side, quantity, price, fee, time) => ({ id, market: "KRW-BTC", side, quantity, price, fee, filledAt: new Date(time).toISOString() });

test("trade matcher calculates a single closed trade with fees and holding time", () => {
  const matched = matchTrades([order("buy", "BUY", 1, 100, 1, 1_000), order("sell", "SELL", 1, 120, 1, 4_000)]);
  assert.deepEqual(matched.trades, [{ entryLotId: "buy", entryTime: 1_000, exitTime: 4_000, entryPrice: 100, exitPrice: 120, quantity: 1, fees: 2, grossPnL: 20, netPnL: 18, holdingDuration: 3_000, risk: { status: "UNAVAILABLE", reason: "RISK_LAYER_NOT_CONFIGURED" } }]);
  assert.deepEqual(matched.openPosition, { status: "FLAT", quantity: 0 });
});

test("trade matcher records net R only from an explicit initial risk observation", () => {
  const riskObservations = new Map([["buy", { status: "PROVIDED", amount: 10 }]]);
  const matched = matchTrades([order("buy", "BUY", 1, 100, 1, 1_000), order("sell", "SELL", 1, 120, 1, 4_000)], riskObservations);
  assert.deepEqual(matched.trades[0].risk, { status: "AVAILABLE", initialRiskAmount: 10, allocatedRiskAmount: 10, netRMultiple: 1.8 });
  assert.equal(matched.trades[0].netPnL / matched.trades[0].risk.allocatedRiskAmount, matched.trades[0].risk.netRMultiple);
});

test("missing and invalid initial risk never infer R from realized PnL", () => {
  const trades = [order("buy", "BUY", 1, 100, 0, 1_000), order("sell", "SELL", 1, 80, 0, 2_000)];
  assert.deepEqual(matchTrades(trades).trades[0].risk, { status: "UNAVAILABLE", reason: "RISK_LAYER_NOT_CONFIGURED" });
  for (const amount of [undefined, null]) {
    assert.deepEqual(matchTrades(trades, new Map([["buy", { status: "PROVIDED", amount }]])).trades[0].risk, { status: "UNAVAILABLE", reason: "RISK_AMOUNT_NOT_PROVIDED" });
  }
  for (const amount of [0, -1, NaN, Infinity, "20"]) {
    assert.deepEqual(matchTrades(trades, new Map([["buy", { status: "PROVIDED", amount }]])).trades[0].risk, { status: "UNAVAILABLE", reason: "RISK_AMOUNT_INVALID" });
  }
});

test("matched trade risk is copied and frozen without freezing caller-owned observations", () => {
  const observation = { status: "UNAVAILABLE", reason: "RISK_LAYER_FAILED" };
  const matched = matchTrades(
    [order("buy", "BUY", 1, 100, 0, 1_000), order("sell", "SELL", 1, 110, 0, 2_000)],
    new Map([["buy", observation]])
  );
  const reportedRisk = matched.trades[0].risk;
  assert.notEqual(reportedRisk, observation);
  assert.equal(Object.isFrozen(reportedRisk), true);
  assert.equal(Object.isFrozen(observation), false);

  observation.reason = "RISK_AMOUNT_INVALID";
  assert.equal(reportedRisk.reason, "RISK_LAYER_FAILED");
  reportedRisk.reason = "NET_PNL_INVALID";
  assert.equal(reportedRisk.reason, "RISK_LAYER_FAILED");

  const available = matchTrades(
    [order("buy", "BUY", 1, 100, 0, 1_000), order("sell", "SELL", 1, 110, 0, 2_000)],
    new Map([["buy", { status: "PROVIDED", amount: 10 }]])
  );
  assert.equal(Object.isFrozen(available.trades[0].risk), true);
});

test("partial exits allocate the entry risk proportionally across matched quantities", () => {
  const trades = matchTrades([
    order("buy", "BUY", 2, 100, 0, 1_000),
    order("sell-first", "SELL", 1, 110, 0, 2_000),
    order("sell-second", "SELL", 1, 90, 0, 3_000)
  ], new Map([["buy", { status: "PROVIDED", amount: 20 }]])).trades;
  assert.deepEqual(trades.map((trade) => trade.risk), [
    { status: "AVAILABLE", initialRiskAmount: 20, allocatedRiskAmount: 10, netRMultiple: 1 },
    { status: "AVAILABLE", initialRiskAmount: 20, allocatedRiskAmount: 10, netRMultiple: -1 }
  ]);
  assert.deepEqual(trades.map((trade) => trade.entryLotId), ["buy", "buy"], "partial exits retain their original BUY entry-lot identity");
});

test("same-time same-price BUY lots remain distinct when exits are matched FIFO", () => {
  const trades = matchTrades([
    order("buy-a", "BUY", 1, 100, 0, 1_000),
    order("buy-b", "BUY", 1, 100, 0, 1_000),
    order("sell-a", "SELL", 1, 110, 0, 2_000),
    order("sell-b", "SELL", 1, 90, 0, 3_000)
  ]).trades;
  assert.deepEqual(trades.map((trade) => trade.entryLotId), ["buy-a", "buy-b"]);
});

test("trade matcher uses FIFO lots for multiple partial exits", () => {
  const matched = matchTrades([
    order("buy-1", "BUY", 1, 100, 1, 1_000),
    order("buy-2", "BUY", 1, 110, 1, 2_000),
    order("sell", "SELL", 1.5, 130, 1.5, 3_000)
  ]);
  assert.equal(matched.trades.length, 2);
  assert.deepEqual(matched.trades.map((trade) => trade.quantity), [1, 0.5]);
  assert.deepEqual(matched.trades.map((trade) => trade.entryPrice), [100, 110]);
  assert.equal(matched.openPosition.status, "OPEN_POSITION");
  assert.equal(matched.openPosition.quantity, 0.5);
  assert.equal(matched.openPosition.averageEntryPrice, 110);
});

test("performance metrics keep gross price PnL separate from net fee-aware outcomes", () => {
  const trades = [
    { entryTime: 1, exitTime: 2, entryPrice: 10, exitPrice: 13, quantity: 1, fees: 1, grossPnL: 3, netPnL: 2, holdingDuration: 1 },
    { entryTime: 3, exitTime: 5, entryPrice: 10, exitPrice: 8, quantity: 1, fees: 1, grossPnL: -2, netPnL: -3, holdingDuration: 2 }
  ];
  const metrics = calculatePerformanceMetrics(trades, 0.5);
  assert.deepEqual(metrics, { profitFactor: 2 / 3, expectancy: -0.5, averageWin: 2, averageLoss: 3, winRate: 0.5, lossRate: 0.5, payoffRatio: 2 / 3, averageHoldingTime: 1.5, exposure: 0.5, trades: 2, grossProfit: 3, grossLoss: 2, netWinningProfit: 2, netLosingLoss: 3, netProfit: -1 });
  const empty = calculatePerformanceMetrics([], 0);
  assert.equal(empty.trades, 0); assert.equal(empty.expectancy, undefined); assert.equal(empty.profitFactor, undefined);
});

test("equity analytics calculate drawdown, recovery, ulcer index, and export", () => {
  const analytics = analyzeEquityCurve([{ timestamp: 0, equity: 100 }, { timestamp: 10, equity: 80 }, { timestamp: 20, equity: 90 }, { timestamp: 30, equity: 110 }], 10);
  assert.equal(analytics.maximumDrawdown, 0.2);
  assert.equal(analytics.longestDrawdown, 20);
  assert.equal(analytics.recoveryFactor, 0.5);
  assert.ok(analytics.ulcerIndex > 0);
  assert.equal(analytics.equityCurveCsv, "timestamp,equity\n0,100\n10,80\n20,90\n30,110");
  assert.equal(calculateExposure([order("buy", "BUY", 1, 1, 0, 10), order("sell", "SELL", 1, 1, 0, 30)], 0, 40), 0.5);
});

class OpenBuyStrategy {
  constructor() { this.id = "open-buy"; this.name = "Open Buy"; this.index = 0; }
  onTick(tick) { this.index += 1; return { type: this.index === 1 ? "BUY" : "HOLD", reason: "test", confidence: 0, timestamp: tick.timestamp }; }
  reset() { this.index = 0; }
}

test("backtest reports open positions without forced liquidation and preserves cost-aware benchmark comparison", () => {
  const points = [{ timestamp: 1_000, close: 100 }, { timestamp: 2_000, close: 110 }];
  const base = runBacktest(points, () => new OpenBuyStrategy(), { initialCash: 1_000, feeRate: 0, orderQuantity: 1 });
  const costly = runBacktest(points, () => new OpenBuyStrategy(), { initialCash: 1_000, feeRate: 0, orderQuantity: 1, executionCosts: { spreadBps: 20, slippageBps: 30 } });
  assert.equal(base.openPosition.status, "OPEN_POSITION");
  assert.equal(base.trades.length, 0);
  assert.equal(base.performance.trades, 0);
  assert.equal(base.benchmark.outperformance, base.metrics.outperformance);
  assert.equal(base.benchmark.outperformance, base.metrics.excessReturn);
  assert.ok(costly.metrics.finalEquity < base.metrics.finalEquity);
  assert.ok(costly.benchmark.buyAndHoldReturn < base.benchmark.buyAndHoldReturn);
  assert.deepEqual(runBacktest(points, () => new OpenBuyStrategy(), { initialCash: 1_000, feeRate: 0, orderQuantity: 1 }), base);
});

class RoundTripStrategy {
  constructor() { this.id = "round-trip"; this.name = "Round Trip"; this.index = 0; }
  onTick(tick) {
    this.index += 1;
    return { type: this.index === 1 ? "BUY" : this.index === 2 ? "SELL" : "HOLD", reason: "test", confidence: 1, timestamp: tick.timestamp };
  }
  reset() { this.index = 0; }
}

test("backtest calls the research risk resolver only for a successful BUY and records per-trade net R", () => {
  const points = [{ timestamp: 1_000, close: 100 }, { timestamp: 2_000, close: 100 }, { timestamp: 3_000, close: 110 }];
  const resolverCalls = [];
  const result = runBacktest(points, () => new RoundTripStrategy(), {
    initialCash: 1_000, feeRate: 0, orderQuantity: 1,
    initialRiskAmountResolver(context) { resolverCalls.push(context); return 10; }
  });
  assert.equal(resolverCalls.length, 1);
  assert.equal(resolverCalls[0].order.side, "BUY");
  assert.equal(resolverCalls[0].signal.type, "BUY");
  assert.equal(resolverCalls[0].executionTimestamp, 2_000);
  assert.deepEqual(result.trades[0].risk, { status: "AVAILABLE", initialRiskAmount: 10, allocatedRiskAmount: 10, netRMultiple: 1 });
  assert.equal(result.metrics.finalEquity, 1_010);
});

test("risk resolver receives frozen copies of the fill and signal context", () => {
  const points = [{ timestamp: 1_000, close: 100 }, { timestamp: 2_000, close: 100 }, { timestamp: 3_000, close: 110 }];
  let resolverContext;
  const result = runBacktest(points, () => new RoundTripStrategy(), {
    initialCash: 1_000, feeRate: 0, orderQuantity: 1,
    initialRiskAmountResolver(context) {
      resolverContext = context;
      assert.equal(Object.isFrozen(context), true);
      assert.equal(Object.isFrozen(context.order), true);
      assert.equal(Object.isFrozen(context.signal), true);
      assert.equal(Reflect.set(context.order, "quantity", 99), false);
      assert.equal(Reflect.set(context.signal, "confidence", 99), false);
      return 10;
    }
  });
  assert.equal(resolverContext.order.quantity, 1);
  assert.equal(resolverContext.signal.confidence, 1);
  assert.equal(result.finalPaperState.orders[0].quantity, 1);
  assert.equal(result.trades[0].risk.netRMultiple, 1);
});

test("risk resolver failure or invalid output leaves fills unchanged and R unavailable", () => {
  const points = [{ timestamp: 1_000, close: 100 }, { timestamp: 2_000, close: 100 }, { timestamp: 3_000, close: 110 }];
  const baseline = runBacktest(points, () => new RoundTripStrategy(), { initialCash: 1_000, feeRate: 0, orderQuantity: 1 });
  const failed = runBacktest(points, () => new RoundTripStrategy(), { initialCash: 1_000, feeRate: 0, orderQuantity: 1, initialRiskAmountResolver() { throw new Error("synthetic risk provider failure"); } });
  const invalid = runBacktest(points, () => new RoundTripStrategy(), { initialCash: 1_000, feeRate: 0, orderQuantity: 1, initialRiskAmountResolver() { return 0; } });
  assert.deepEqual(failed.finalPaperState.orders, baseline.finalPaperState.orders);
  assert.deepEqual(invalid.finalPaperState.orders, baseline.finalPaperState.orders);
  assert.deepEqual(failed.trades[0].risk, { status: "UNAVAILABLE", reason: "RISK_LAYER_FAILED" });
  assert.deepEqual(invalid.trades[0].risk, { status: "UNAVAILABLE", reason: "RISK_AMOUNT_INVALID" });
});
