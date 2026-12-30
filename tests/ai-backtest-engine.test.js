const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNaturalLanguageStrategy, validateStrategy, StrategyRegistry } = require("../dist/packages/core/src/optimizer/aiStrategyEngine.js");
const { BACKTEST_EXECUTION_MODEL, runDslBacktest, InMemoryBacktestResultRepository, serializeBacktestReport, restoreBacktestReport } = require("../dist/packages/core/src/optimizer/aiBacktestEngine.js");

const dataset = { version: "paper-dataset-v1", checksum: "a".repeat(64) };
const source = "Buy when price above 100 on KRW-BTC in sideways, take profit 5%, stop loss 2%, risk 1%, position size 10%, max position 100000";
const strategy = () => {
  const parsed = parseNaturalLanguageStrategy(source, { strategyId: "price-breakout", version: "1.0.0", now: 1, datasetVersion: dataset.version, datasetChecksum: dataset.checksum });
  assert.equal(parsed.status, "DRAFT");
  const validation = validateStrategy(parsed.strategy);
  assert.equal(validation.status, "VALIDATED");
  return validation.strategy;
};
const registry = () => { const value = new StrategyRegistry(); const registered = value.register(strategy()); return { value, registered }; };
const candle = (timestamp, close, high = close, low = close) => ({ timestamp, open: close, high, low, close, volume: 1 });

test("executes registered DSL strategy without looking ahead", () => {
  const { value, registered } = registry();
  const candles = [candle(1_000, 90), candle(2_000, 99), candle(3_000, 101), candle(4_000, 107), candle(5_000, 100, 101, 99), candle(6_000, 96)];
  const report = runDslBacktest({ candles, dataset, strategy: registered, registry: value, config: { initialCash: 1_000, feeRate: 0.01, slippageBps: 10 } });
  assert.deepEqual(report.decisions.map((decision) => decision.action), ["HOLD", "HOLD", "ENTRY", "HOLD", "EXIT", "HOLD"]);
  assert.deepEqual(report.decisions.map((decision) => decision.dataThroughTimestamp), candles.map((item) => item.timestamp));
  assert.equal(report.decisions[2].signalTimestamp, 3_000);
  assert.equal(report.decisions[2].executionTimestamp, 4_000);
  assert.equal(report.fills[0].signalTimestamp, 3_000);
  assert.equal(report.fills[0].dataThroughTimestamp, 3_000);
  assert.equal(report.fills[0].timestamp, 4_000);
  assert.equal(report.fills[0].referencePrice, 107);
  assert.equal(report.decisions[4].executionTimestamp, 6_000);
  assert.equal(report.executionModel, BACKTEST_EXECUTION_MODEL);
  assert.equal(report.safety.lookAheadSafe, true);
  assert.equal(report.safety.liveMutationAllowed, false);
  assert.equal(report.trades.length, 1);
  assert.equal(report.metrics.tradeCount, 1);
  assert.ok(report.metrics.feesPaid > 0);
  assert.ok(report.metrics.slippageCost > 0);
  assert.equal(report.metrics.profitFactor, 0);
});

test("applies stop loss, risk sizing and deterministic metrics", () => {
  const { value, registered } = registry();
  const candles = [candle(1_000, 90), candle(2_000, 101), candle(3_000, 102, 110, 80), candle(4_000, 98, 100, 97), candle(5_000, 96)];
  const input = { candles, dataset, strategy: registered, registry: value, config: { initialCash: 1_000, feeRate: 0, slippageBps: 0 } };
  const first = runDslBacktest(input);
  const second = runDslBacktest(input);
  assert.deepEqual(second, first);
  assert.equal(first.decisions[2].action, "HOLD", "pre-fill OHLC cannot trigger an exit at the fill close");
  assert.equal(first.decisions[3].reason, "STOP_LOSS");
  assert.equal(first.decisions[3].executionTimestamp, 5_000);
  assert.equal(first.fills[1].timestamp, 5_000);
  assert.ok(first.trades[0].netPnl < 0);
  assert.equal(first.metrics.winRate, 0);
  assert.equal(first.metrics.maxDrawdown > 0, true);
  assert.equal(first.metrics.cagr !== null, true);
  assert.ok(first.fills[0].quantity * first.fills[0].price <= 500.0000001);
});

test("does not reopen on the same observation close that executes a queued exit", () => {
  const { value, registered } = registry();
  const candles = [candle(1_000, 90), candle(2_000, 99), candle(3_000, 101), candle(4_000, 107), candle(5_000, 105, 106, 80), candle(6_000, 108)];
  const report = runDslBacktest({ candles, dataset, strategy: registered, registry: value, config: { initialCash: 1_000, feeRate: 0, slippageBps: 0 } });
  assert.equal(report.decisions[4].action, "EXIT");
  assert.equal(report.decisions[4].executionTimestamp, 6_000);
  assert.equal(report.decisions[5].action, "HOLD");
  assert.equal(report.decisions[5].reason, "POSITION_CLOSED_AT_CLOSE");
  assert.equal(report.fills.filter((fill) => fill.side === "BUY").length, 1);
  assert.equal(report.trades.length, 1);
});

test("fails closed for unregistered strategies and provenance or dataset errors", () => {
  const { value, registered } = registry();
  const candles = [candle(1_000, 90), candle(2_000, 101)];
  assert.throws(() => runDslBacktest({ candles, dataset: { ...dataset, version: "other" }, strategy: registered, registry: value }), /DATASET_PROVENANCE_MISMATCH/);
  const emptyRegistry = new StrategyRegistry();
  assert.throws(() => runDslBacktest({ candles, dataset, strategy: registered, registry: emptyRegistry }), /STRATEGY_NOT_REGISTERED/);
  assert.throws(() => runDslBacktest({ candles, dataset: { version: "v", checksum: "bad" }, strategy: registered, registry: value }), /SHA-256/);
  assert.throws(() => runDslBacktest({ candles: [candle(2_000, 100), candle(1_000, 101)], dataset, strategy: registered, registry: value }), /strictly increasing/);
});

test("persists and restores an integrity-checked report", () => {
  const { value, registered } = registry();
  const report = runDslBacktest({ candles: [candle(1_000, 90), candle(2_000, 101), candle(3_000, 107, 107, 100)], dataset, strategy: registered, registry: value, config: { initialCash: 1_000 } });
  const repository = new InMemoryBacktestResultRepository();
  repository.save(report);
  assert.deepEqual(repository.load(report.reportId), report);
  const serialized = serializeBacktestReport(report);
  assert.deepEqual(restoreBacktestReport(serialized), report);
  const tampered = serialized.replace("paper-dataset-v1", "paper-dataset-v2");
  assert.throws(() => restoreBacktestReport(tampered), /INTEGRITY_FAILURE/);
  assert.equal(report.schemaVersion, 2);
  assert.match(report.reportId, /NEXT_OBSERVATION_CLOSE_V1$/);
  assert.throws(() => serializeBacktestReport({ ...report, executionModel: "LEGACY_SAME_CLOSE" }), /EXECUTION_MODEL_UNSUPPORTED/);
  const legacy = { ...report, schemaVersion: 1 };
  assert.throws(() => restoreBacktestReport(JSON.stringify({ ...legacy, integrityDigest: "legacy" })), /INTEGRITY_FAILURE/);
});

test("terminal entry and exit signals remain unfilled and never fabricate a fill or closed trade", () => {
  const { value, registered } = registry();
  const terminalEntry = runDslBacktest({ candles: [candle(1_000, 90), candle(2_000, 101)], dataset, strategy: registered, registry: value, config: { initialCash: 1_000 } });
  assert.equal(terminalEntry.decisions.at(-1).outcome, "UNFILLED");
  assert.equal(terminalEntry.decisions.at(-1).unfilledReason, "NO_NEXT_OBSERVATION");
  assert.equal(terminalEntry.fills.length, 0);
  assert.equal(terminalEntry.trades.length, 0);

  const terminalExit = runDslBacktest({ candles: [candle(1_000, 90), candle(2_000, 101), candle(3_000, 102), candle(4_000, 98, 100, 97)], dataset, strategy: registered, registry: value, config: { initialCash: 1_000 } });
  assert.equal(terminalExit.decisions.at(-1).action, "EXIT");
  assert.equal(terminalExit.decisions.at(-1).outcome, "UNFILLED");
  assert.equal(terminalExit.decisions.at(-1).unfilledReason, "NO_NEXT_OBSERVATION");
  assert.equal(terminalExit.fills.length, 1, "the entry fills on the next close, but terminal exit does not");
  assert.equal(terminalExit.trades.length, 0);
});

test("trailing stop uses only prior completed highs, prioritizes stop exits, and fills next close", () => {
  const draft = {
    strategyId: "trailing-paper", name: "Trailing Paper", version: "1.0.0", status: "DRAFT",
    dsl: { entry: { type: "PRICE_THRESHOLD", price: 100 }, exits: [{ type: "TAKE_PROFIT", percent: 100 }, { type: "STOP_LOSS", percent: 10 }, { type: "TRAILING_STOP", percent: 5 }], risk: { positionSize: { mode: "PERCENT_OF_EQUITY", value: 50 }, maxRiskPercent: 50, maxPositionNotional: 1_000_000 }, scope: { symbols: ["KRW-BTC"], regimes: ["ANY"] } },
    evidence: { sourceText: "paper trailing regression", generationReasons: ["test"], datasetVersion: dataset.version, datasetChecksum: dataset.checksum }, createdAt: 1, paperOnly: true, productionMutationAllowed: false, executionAllowed: false
  };
  const validated = validateStrategy(draft);
  assert.equal(validated.status, "VALIDATED", validated.errors.join(","));
  const value = new StrategyRegistry();
  const registered = value.register(validated.strategy);
  const candles = [
    candle(1_000, 90), candle(2_000, 101), candle(3_000, 105, 200, 1),
    candle(4_000, 110, 120, 105), candle(5_000, 150, 200, 115), candle(6_000, 180, 220, 180), candle(7_000, 175)
  ];
  const report = runDslBacktest({ candles, dataset, strategy: registered, registry: value, config: { initialCash: 1_000, feeRate: 0.001, slippageBps: 10 } });
  assert.equal(report.decisions[2].reason, "POSITION_OPENED_AT_CLOSE", "entry candle high/low cannot cause an exit");
  assert.equal(report.decisions[4].reason, "NO_RULE_TRIGGERED", "current candle high must not raise the trailing threshold tested against its low");
  assert.equal(report.decisions[5].action, "EXIT");
  assert.equal(report.decisions[5].reason, "TRAILING_STOP", "prior high-water trailing stop outranks take profit, while fixed stop is not touched");
  assert.equal(report.decisions[5].triggerPrice, 190);
  assert.equal(report.fills.at(-1).timestamp, 7_000);
  assert.equal(report.fills.at(-1).signalTimestamp, 6_000);
  assert.equal(report.fills.at(-1).dataThroughTimestamp, 6_000);
  assert.ok(report.metrics.feesPaid > 0);
  assert.ok(report.metrics.slippageCost > 0);
  assert.equal(report.safety.liveMutationAllowed, false);
});

test("terminal trailing exit is reported unfilled without a fabricated fill", () => {
  const draft = {
    strategyId: "trailing-terminal", name: "Trailing Terminal", version: "1.0.0", status: "DRAFT",
    dsl: { entry: { type: "PRICE_THRESHOLD", price: 100 }, exits: [{ type: "TAKE_PROFIT", percent: 100 }, { type: "STOP_LOSS", percent: 50 }, { type: "TRAILING_STOP", percent: 5 }], risk: { positionSize: { mode: "PERCENT_OF_EQUITY", value: 10 }, maxRiskPercent: 10, maxPositionNotional: 1_000_000 }, scope: { symbols: ["KRW-BTC"], regimes: ["ANY"] } },
    evidence: { sourceText: "paper terminal trailing regression", generationReasons: ["test"], datasetVersion: dataset.version, datasetChecksum: dataset.checksum }, createdAt: 1, paperOnly: true, productionMutationAllowed: false, executionAllowed: false
  };
  const validated = validateStrategy(draft);
  assert.equal(validated.status, "VALIDATED");
  const value = new StrategyRegistry();
  const registered = value.register(validated.strategy);
  const report = runDslBacktest({ candles: [candle(1_000, 90), candle(2_000, 101), candle(3_000, 110, 120), candle(4_000, 110, 120, 110), candle(5_000, 110, 120, 100)], dataset, strategy: registered, registry: value, config: { initialCash: 1_000, feeRate: 0, slippageBps: 0 } });
  assert.equal(report.decisions.at(-1).reason, "TRAILING_STOP");
  assert.equal(report.decisions.at(-1).outcome, "UNFILLED");
  assert.equal(report.decisions.at(-1).unfilledReason, "NO_NEXT_OBSERVATION");
  assert.equal(report.trades.length, 0);
  assert.equal(report.fills.filter((fill) => fill.side === "SELL").length, 0);
});

test("time exit triggers at its deadline and executes at the next observation close", () => {
  const draft = {
    strategyId: "timeout-paper", name: "Timeout Paper", version: "1.0.0", status: "DRAFT",
    dsl: { entry: { type: "PRICE_THRESHOLD", price: 100 }, exits: [{ type: "TAKE_PROFIT", percent: 100 }, { type: "STOP_LOSS", percent: 50 }, { type: "TIMEOUT", minutes: 1 }], risk: { positionSize: { mode: "PERCENT_OF_EQUITY", value: 10 }, maxRiskPercent: 10, maxPositionNotional: 1_000_000 }, scope: { symbols: ["KRW-BTC"], regimes: ["ANY"] } },
    evidence: { sourceText: "paper timeout regression", generationReasons: ["test"], datasetVersion: dataset.version, datasetChecksum: dataset.checksum }, createdAt: 1, paperOnly: true, productionMutationAllowed: false, executionAllowed: false
  };
  const validated = validateStrategy(draft);
  assert.equal(validated.status, "VALIDATED", validated.errors.join(","));
  const value = new StrategyRegistry();
  const registered = value.register(validated.strategy);
  const candles = [candle(1_000, 90), candle(2_000, 101), candle(3_000, 102), candle(62_999, 103), candle(63_000, 104), candle(64_000, 105)];
  const report = runDslBacktest({ candles, dataset, strategy: registered, registry: value, config: { initialCash: 1_000, feeRate: 0, slippageBps: 0 } });
  assert.equal(report.decisions[3].reason, "NO_RULE_TRIGGERED", "one millisecond before the timeout must not trigger it");
  assert.equal(report.decisions[4].action, "EXIT");
  assert.equal(report.decisions[4].reason, "TIMEOUT");
  assert.equal(report.decisions[4].triggerPrice, 104);
  assert.equal(report.decisions[4].signalTimestamp, 63_000);
  assert.equal(report.fills.at(-1).timestamp, 64_000);
  assert.equal(report.fills.at(-1).dataThroughTimestamp, 63_000);
  assert.equal(report.trades[0].holdingTimeMs, 61_000);
});

const donchian = (period) => {
  const draft = { strategyId: `donchian-${period}`, name: `Donchian ${period}`, version: "1.0.0", status: "VALIDATED", dsl: { entry: { type: "DONCHIAN_BREAKOUT", period }, exits: [{ type: "TAKE_PROFIT", percent: 50 }, { type: "STOP_LOSS", percent: 50 }], risk: { positionSize: { mode: "PERCENT_OF_EQUITY", value: 50 }, maxRiskPercent: 50, maxPositionNotional: 1_000_000 }, scope: { symbols: ["KRW-BTC"], regimes: ["ANY"] } }, evidence: { sourceText: "donchian test", generationReasons: ["test"], datasetVersion: dataset.version, datasetChecksum: dataset.checksum }, createdAt: 1, paperOnly: true, productionMutationAllowed: false, executionAllowed: false };
  const validated = validateStrategy(draft);
  assert.equal(validated.status, "VALIDATED", validated.errors.join(","));
  return validated.strategy;
};
const runDonchian = (period, candles) => {
  const value = new StrategyRegistry();
  const registered = value.register(donchian(period));
  return runDslBacktest({ candles, dataset, strategy: registered, registry: value, config: { initialCash: 1_000, feeRate: 0.0005, slippageBps: 5 } });
};

test("a Donchian breakout enters only when the close beats the previous N highs, never the current bar's own high", () => {
  // Highs 100,101,102; bar 3 closes at 103 > max(previous 3 highs = 102): entry. Bar 4 closes at 102.5, below its own previous highs.
  const candles = [candle(1_000, 99, 100), candle(2_000, 100, 101), candle(3_000, 101, 102), candle(4_000, 103, 105), candle(5_000, 102.5, 104)];
  const report = runDonchian(3, candles);
  assert.deepEqual(report.decisions.map((d) => d.action).slice(0, 4), ["HOLD", "HOLD", "HOLD", "ENTRY"]);
  assert.equal(report.safety.lookAheadSafe, true);
  // A bar whose own high is the new extreme but whose close is not above the previous highs does not enter.
  const spike = [candle(1_000, 99, 100), candle(2_000, 100, 101), candle(3_000, 101, 102), candle(4_000, 101.5, 110)];
  assert.ok(runDonchian(3, spike).decisions.every((d) => d.action === "HOLD"), "a long wick above the channel is not a breakout; only the close counts");
});

test("a Donchian breakout needs a full lookback before it can fire, and the period is validated", () => {
  const short = [candle(1_000, 99, 100), candle(2_000, 120, 130)];
  assert.ok(runDonchian(3, short).decisions.every((d) => d.action === "HOLD"), "fewer than `period` previous bars means no signal");
  for (const period of [1, 0, 2.5, 501, -3, Number.NaN]) {
    const bad = { strategyId: "bad", name: "bad", version: "1.0.0", status: "VALIDATED", dsl: { entry: { type: "DONCHIAN_BREAKOUT", period }, exits: [{ type: "TAKE_PROFIT", percent: 5 }, { type: "STOP_LOSS", percent: 2 }], risk: { positionSize: { mode: "PERCENT_OF_EQUITY", value: 10 }, maxRiskPercent: 2, maxPositionNotional: 1000 }, scope: { symbols: ["KRW-BTC"], regimes: ["ANY"] } }, evidence: { sourceText: "x", generationReasons: ["x"] }, createdAt: 1, paperOnly: true, productionMutationAllowed: false, executionAllowed: false };
    const result = validateStrategy(bad);
    assert.notEqual(result.status, "VALIDATED", `period ${period} must be rejected`);
    assert.ok(result.errors.includes("DONCHIAN_RULE_INVALID"), `period ${period}`);
  }
});
