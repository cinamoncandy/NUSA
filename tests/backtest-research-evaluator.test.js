const test = require("node:test");
const assert = require("node:assert/strict");

const { BacktestResearchEvaluator, BacktestEvaluatorError, buildDonchianResearchStrategy, buildRsiResearchStrategy, buildSmaResearchStrategy, hasOneToOneExecutableFillEvidence } = require("../dist/apps/cloud/src/backtestResearchEvaluator.js");
const { ResearchRuntimeCoordinator } = require("../dist/apps/cloud/src/researchRuntimeCoordinator.js");

const M = 60_000;
const BASE = { initialCash: 1_000_000, feeRate: 0.0005, slippageBps: 5 };
// A rising series, then a drop, then a rise again: enough for an SMA crossover to trade.
const closes = [...Array.from({ length: 30 }, (_, i) => 100 - i * 0.5), ...Array.from({ length: 40 }, (_, i) => 85 + i * 1.2), ...Array.from({ length: 20 }, (_, i) => 133 - i * 2), ...Array.from({ length: 40 }, (_, i) => 93 + i * 1.5)];
const rows = closes.map((close, i) => ({ closeTimeMs: (1000 + i) * M, open: close, high: close + 1, low: close - 1, close }));
const source = (data = rows) => ({ read: (market, interval, from, to) => data.filter((r) => r.closeTimeMs >= from && r.closeTimeMs <= to) });
const strategy = (fast = 3, slow = 8, id = "research-sma", version = "1.0.0") => buildSmaResearchStrategy({ strategyId: id, version, market: "KRW-BTC", fastPeriod: fast, slowPeriod: slow, takeProfitPercent: 5, stopLossPercent: 3, positionPercent: 50, maxPositionNotional: 500_000 });
const evaluator = (over = {}) => new BacktestResearchEvaluator({ strategyId: "research-sma", strategyVersion: "1.0.0", authority: "ZERO_AUTHORITY", evaluatorVersion: "eval-v1", strategy: strategy(), candles: source(), intervalMs: M, backtest: BASE, ...over });
const contextFor = (data = rows, over = {}) => ({
  input: { researchRunId: "r", evaluationId: "e", strategyId: "s", strategyVersion: "v", marketDataTimestamp: data.at(-1).closeTimeMs, evaluationTimestamp: data.at(-1).closeTimeMs + 1, modelVersion: "m", fillModelVersion: "f", feeModelVersion: "fee", slippageModelVersion: "sl", strategyState: "RESEARCHING", staleWindowMs: 10 * M, marketData: data.map((r) => ({ market: "KRW-BTC", price: r.close, observedAt: r.closeTimeMs })), startingCash: 1, startingPositionQuantity: 0, ...over },
  canonicalInputHash: "h".repeat(64), fillModelVersion: "f", feeModelVersion: "fee", slippageModelVersion: "sl",
});
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof BacktestEvaluatorError, String(e)); return e.code; } return "NO_ERROR"; };

test("accepts only fills correlated to a later supplied observation", () => {
  const result = evaluator().evaluate(contextFor());
  assert.equal(result.metrics.executionQuality, 1);
  assert.equal(result.metrics.closedTradeCount, 2);
  assert.ok(result.metrics.netReturn > 0);
  assert.ok(result.metrics.feesPaid > 0);
  assert.ok(result.metrics.slippageCost > 0);
});

test("rejects duplicate filled decisions that reuse one fill and leave another fill unmatched", () => {
  const decision = (signalTimestamp, executionTimestamp) => ({
    action: "ENTRY", outcome: "FILLED", timestamp: signalTimestamp, signalTimestamp,
    dataThroughTimestamp: signalTimestamp, executionTimestamp,
  });
  const fill = (signalTimestamp, timestamp) => ({
    side: "BUY", signalTimestamp, dataThroughTimestamp: signalTimestamp, timestamp,
  });
  assert.equal(hasOneToOneExecutableFillEvidence({
    decisions: [decision(100, 200), decision(100, 200)],
    fills: [fill(100, 200), fill(300, 400)],
  }, new Set([100, 200, 300, 400])), false);
});

test("the research comparison coordinator receives valid delayed-fill evaluation evidence", () => {
  const challenger = evaluator();
  const champion = {
    strategyId: "champion",
    strategyVersion: "1.0.0",
    authority: "PAPER_ONLY",
    evaluatorVersion: "champion-eval-v1",
    evaluate: (context) => ({ strategyId: "champion", strategyVersion: "1.0.0", authority: "PAPER_ONLY", evaluatorVersion: "champion-eval-v1", canonicalInputHash: context.canonicalInputHash, metrics: { netReturn: 0.01, costAdjustedReturn: 0.01, maximumDrawdown: 0.01, sharpeRatio: 1, executionQuality: 1 }, signal: "HOLD" }),
  };
  const coordinator = new ResearchRuntimeCoordinator({ champion, challenger });
  const last = rows.at(-1).closeTimeMs;
  const result = coordinator.evaluate({
    researchRunId: "run-synthetic",
    evaluationId: "evaluation-synthetic",
    strategyId: "research-sma",
    strategyVersion: "1.0.0",
    marketDataTimestamp: last,
    evaluationTimestamp: last + 1,
    modelVersion: "synthetic-model",
    fillModelVersion: "fill-v1",
    feeModelVersion: "fee-v1",
    slippageModelVersion: "slippage-v1",
    strategyState: "RESEARCHING",
    staleWindowMs: rows.length * M + 1,
    marketData: rows.map((row) => ({ market: "KRW-BTC", price: row.close, observedAt: row.closeTimeMs })),
    startingCash: BASE.initialCash,
    startingPositionQuantity: 0,
  });
  assert.notEqual(result.reason, "EVALUATOR_NON_EXECUTABLE_FILL_TIMING");
  assert.ok(result.challenger);
  assert.equal(result.challenger.metrics.executionQuality, 1);
  assert.equal(result.promotionAllowed, false);
});

test("same input deterministically produces the same delayed-fill evaluation", () => {
  const a = evaluator().evaluate(contextFor());
  const b = evaluator().evaluate(contextFor());
  assert.deepEqual(a, b);
});

test("explicit costs reduce rankable delayed-fill returns", () => {
  const cheap = evaluator({ backtest: { ...BASE, feeRate: 0, slippageBps: 0 } }).evaluate(contextFor());
  const costly = evaluator({ backtest: { ...BASE, feeRate: 0.002, slippageBps: 50 } }).evaluate(contextFor());
  assert.ok(cheap.metrics.costAdjustedReturn > costly.metrics.costAdjustedReturn);
});

test("no-trade cash return is not reported as candidate performance", () => {
  const flatRows = rows.map((row) => ({ ...row, open: 100, high: 101, low: 99, close: 100 }));
  const flatContext = contextFor(flatRows);
  assert.equal(code(() => evaluator({ candles: source(flatRows) }).evaluate(flatContext)), "NO_TRADES_NOT_ESTIMABLE");
});

test("a signal on the final candle cannot be reported as filled without a later observation", () => {
  const finalSignalRows = [100, 101, 100, 100, 100, 110].map((close, i) => ({
    closeTimeMs: (1000 + i) * M,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
  }));
  const donchian = buildDonchianResearchStrategy({ strategyId: "terminal", version: "1.0.0", market: "KRW-BTC", period: 3, takeProfitPercent: 5, stopLossPercent: 3, timeoutMinutes: 12, positionPercent: 50, maxPositionNotional: 500_000 });
  assert.equal(code(() => evaluator({ strategy: donchian, candles: source(finalSignalRows) }).evaluate(contextFor(finalSignalRows))), "NO_FILLS");
});

test("refuses unless the stored candles match the input point for point", () => {
  const missing = rows.filter((r) => r.closeTimeMs !== 1010 * M);
  assert.equal(code(() => evaluator({ candles: source(missing) }).evaluate(contextFor())), "CANDLE_COUNT_MISMATCH");
  const altered = rows.map((r) => (r.closeTimeMs === 1010 * M ? { ...r, close: r.close + 0.5 } : r));
  assert.equal(code(() => evaluator({ candles: source(altered) }).evaluate(contextFor())), "CANDLE_MISMATCH");
  const empty = contextFor(); empty.input.marketData = [];
  assert.equal(code(() => evaluator().evaluate(empty)), "NO_DATA");
  const mixed = contextFor(); mixed.input.marketData[3] = { ...mixed.input.marketData[3], market: "KRW-ETH" };
  assert.equal(code(() => evaluator().evaluate(mixed)), "MIXED_MARKETS");
});

test("cost, interval and cash must be explicit (no defaults)", () => {
  for (const backtest of [undefined, {}, { ...BASE, initialCash: 0 }, { ...BASE, feeRate: -1 }, { ...BASE, feeRate: 0.06 }, { ...BASE, slippageBps: 600 }, { initialCash: 1, feeRate: 0.001 }]) {
    assert.equal(code(() => evaluator({ backtest })), "INVALID_CONFIG");
  }
  assert.equal(code(() => evaluator({ intervalMs: 5 })), "INVALID_CONFIG");
});

test("the strategy builder validates and enforces the paper-only boundary", () => {
  const s = strategy();
  assert.equal(s.paperOnly, true);
  assert.equal(s.executionAllowed, false);
  assert.equal(s.productionMutationAllowed, false);
  assert.equal(s.status, "VALIDATED");
  assert.throws(() => buildSmaResearchStrategy({ strategyId: "x", version: "1.0.0", market: "KRW-BTC", fastPeriod: 8, slowPeriod: 3, takeProfitPercent: 5, stopLossPercent: 3, positionPercent: 50, maxPositionNotional: 1 }), BacktestEvaluatorError);
  assert.throws(() => buildSmaResearchStrategy({ strategyId: "x", version: "bad", market: "KRW-BTC", fastPeriod: 3, slowPeriod: 8, takeProfitPercent: 5, stopLossPercent: 3, positionPercent: 50, maxPositionNotional: 1 }), BacktestEvaluatorError);
});

test("the RSI mean-reversion family uses the delayed-fill contract", () => {
  const rsi = buildRsiResearchStrategy({ strategyId: "research-rsi", version: "1.0.0", market: "KRW-BTC", period: 7, threshold: 30, takeProfitPercent: 3, stopLossPercent: 2, timeoutMinutes: 48, positionPercent: 50, maxPositionNotional: 500_000 });
  assert.equal(rsi.dsl.entry.type, "RSI_THRESHOLD");
  assert.deepEqual(rsi.dsl.exits.map((e) => e.type), ["TAKE_PROFIT", "STOP_LOSS", "TIMEOUT"]);
  assert.equal(rsi.paperOnly, true);
  assert.equal(rsi.executionAllowed, false);
  assert.notEqual(code(() => evaluator({ strategyId: "research-rsi", strategy: rsi }).evaluate(contextFor())), "NON_EXECUTABLE_FILL_TIMING");
  assert.equal(code(() => buildRsiResearchStrategy({ strategyId: "x", version: "1", market: "KRW-BTC", period: 7, threshold: 120, takeProfitPercent: 3, stopLossPercent: 2, timeoutMinutes: 48, positionPercent: 50, maxPositionNotional: 1 })), "STRATEGY_INVALID", "an impossible threshold is rejected");
});

test("the Donchian breakout family uses the delayed-fill contract", () => {
  const donchian = buildDonchianResearchStrategy({ strategyId: "research-donchian", version: "1.0.0", market: "KRW-BTC", period: 10, takeProfitPercent: 3, stopLossPercent: 2, timeoutMinutes: 12, positionPercent: 50, maxPositionNotional: 500_000 });
  assert.equal(donchian.dsl.entry.type, "DONCHIAN_BREAKOUT");
  assert.deepEqual(donchian.dsl.exits.map((e) => e.type), ["TAKE_PROFIT", "STOP_LOSS", "TIMEOUT"]);
  assert.equal(donchian.paperOnly, true);
  assert.equal(donchian.executionAllowed, false);
  assert.notEqual(code(() => evaluator({ strategyId: "research-donchian", strategy: donchian }).evaluate(contextFor())), "NON_EXECUTABLE_FILL_TIMING");
  assert.equal(code(() => buildDonchianResearchStrategy({ strategyId: "x", version: "1", market: "KRW-BTC", period: 1, takeProfitPercent: 3, stopLossPercent: 2, timeoutMinutes: 12, positionPercent: 50, maxPositionNotional: 1 })), "STRATEGY_INVALID", "a one-bar channel is rejected");
});
