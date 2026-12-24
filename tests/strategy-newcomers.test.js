"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  BollingerBreakoutStrategy,
  DonchianBreakoutStrategy,
  MacdMomentumStrategy,
  RegimeGatedStrategy,
  RsiMeanReversionStrategy,
  SmaCrossoverStrategy,
  StochasticOscillatorStrategy,
  StrategyEngine,
} = require("../dist/packages/core/src/strategyEngine.js");
const { VolatilityCompressionBreakoutStrategy } = require("../dist/packages/core/src/volatilityCompressionBreakoutStrategy.js");
const { StrategyRegistry } = require("../dist/apps/desktop/src/strategy/strategyRegistry.js");

const FACTORIES = {
  "sma-crossover": () => new SmaCrossoverStrategy(5, 20),
  "rsi-mean-reversion": () => new RsiMeanReversionStrategy(14, 30, 70),
  "bollinger-breakout": () => new BollingerBreakoutStrategy(20, 2),
  "macd-momentum": () => new MacdMomentumStrategy(12, 26, 9),
  "stochastic-oscillator": () => new StochasticOscillatorStrategy(14, 3, 20, 80),
  "donchian-breakout": () => new DonchianBreakoutStrategy(20),
  "volatility-compression-breakout": () => new VolatilityCompressionBreakoutStrategy(20, 0.7),
};

function drive(factory, prices, startTimestamp = 1_000) {
  const engine = new StrategyEngine(factory());
  engine.start();
  return prices.map((price, index) =>
    engine.onTick({ market: "KRW-BTC", price, timestamp: startTimestamp + index }, 0)
  );
}

function reasons(signals) {
  return signals.map((signal) => `${signal.type}:${signal.reason}`);
}

test("newcomers reject invalid construction parameters", () => {
  assert.throws(() => new RsiMeanReversionStrategy(1), /invalid RSI period/);
  assert.throws(() => new RsiMeanReversionStrategy(14, 70, 30), /invalid RSI thresholds/);
  assert.throws(() => new RsiMeanReversionStrategy(14, 0, 70), /invalid RSI thresholds/);
  assert.throws(() => new BollingerBreakoutStrategy(1), /invalid Bollinger period/);
  assert.throws(() => new BollingerBreakoutStrategy(20, 0), /invalid Bollinger multiplier/);
  assert.throws(() => new MacdMomentumStrategy(26, 12, 9), /invalid MACD periods/);
  assert.throws(() => new MacdMomentumStrategy(12, 26, 1), /invalid MACD period/);
  assert.throws(() => new StochasticOscillatorStrategy(1), /invalid Stochastic period/);
  assert.throws(() => new StochasticOscillatorStrategy(14, 3, 80, 20), /invalid Stochastic thresholds/);
  assert.equal(new RsiMeanReversionStrategy().id, "rsi-mean-reversion");
  assert.equal(new BollingerBreakoutStrategy().id, "bollinger-breakout");
  assert.equal(new MacdMomentumStrategy().id, "macd-momentum");
  assert.equal(new StochasticOscillatorStrategy().id, "stochastic-oscillator");
  assert.equal(new DonchianBreakoutStrategy(20).id, "donchian-breakout");
  assert.throws(() => new DonchianBreakoutStrategy(1), /invalid Donchian period/);
  assert.equal(new VolatilityCompressionBreakoutStrategy(20, 0.7).id, "volatility-compression-breakout");
  assert.throws(() => new VolatilityCompressionBreakoutStrategy(15, 0.7), /outside frozen V1 candidates/);
  assert.throws(() => new VolatilityCompressionBreakoutStrategy(20, 0.8), /outside frozen V1 candidates/);
  assert.throws(() => new RegimeGatedStrategy(null), /requires an inner strategy/);
});

test("newcomers hold during warm-up with zero confidence", () => {
  for (const create of Object.values(FACTORIES)) {
    const signals = drive(create, [100, 101, 102]);
    assert.equal(signals[0].type, "HOLD");
    assert.equal(signals[0].reason, "warming-up");
    assert.equal(signals[0].confidence, 0);
  }
});

test("RSI buys recovery from oversold and sells rejection from overbought", () => {
  const decline = Array.from({ length: 15 }, (_, index) => 100 - index);
  const recovery = drive(FACTORIES["rsi-mean-reversion"], [...decline, 95, 97, 99]);
  assert.ok(
    reasons(recovery).includes("BUY:rsi-recovered-from-oversold"),
    `expected oversold recovery BUY, got ${reasons(recovery).join(",")}`
  );
  const rally = Array.from({ length: 15 }, (_, index) => 86 + index);
  const rejection = drive(FACTORIES["rsi-mean-reversion"], [...rally, 95, 93, 91]);
  assert.ok(
    reasons(rejection).includes("SELL:rsi-rejected-from-overbought"),
    `expected overbought rejection SELL, got ${reasons(rejection).join(",")}`
  );
});

test("Bollinger buys upper-band breakout and sells lower-band breakdown at exact ticks", () => {
  const flat = Array.from({ length: 20 }, () => 100);
  const breakout = drive(FACTORIES["bollinger-breakout"], [...flat, 103]);
  assert.deepEqual(
    [breakout.at(-1).type, breakout.at(-1).reason],
    ["BUY", "close-broke-above-upper-band"]
  );
  const reset = Array.from({ length: 20 }, () => 103);
  const breakdown = drive(FACTORIES["bollinger-breakout"], [...flat, 103, ...reset, 100]);
  assert.deepEqual(
    [breakdown.at(-1).type, breakdown.at(-1).reason],
    ["SELL", "close-broke-below-lower-band"]
  );
  for (const signal of [...breakout, ...breakdown]) {
    assert.ok(signal.confidence >= 0 && signal.confidence <= 1, `confidence out of bounds: ${signal.confidence}`);
  }
});

test("MACD buys sustained rallies and sells sustained declines", () => {
  const down = (count, from) => Array.from({ length: count }, (_, index) => from - index);
  const up = (count, from) => Array.from({ length: count }, (_, index) => from + index);
  const rallySignals = drive(FACTORIES["macd-momentum"], [...down(40, 140), ...up(30, 100)]);
  assert.ok(
    rallySignals.some((signal) => signal.type === "BUY" && signal.reason === "macd-crossed-above-signal"),
    `expected MACD BUY, got ${reasons(rallySignals).join(",")}`
  );
  const declineSignals = drive(FACTORIES["macd-momentum"], [...up(40, 100), ...down(30, 140)]);
  assert.ok(
    declineSignals.some((signal) => signal.type === "SELL" && signal.reason === "macd-crossed-below-signal"),
    `expected MACD SELL, got ${reasons(declineSignals).join(",")}`
  );
  for (const signal of [...rallySignals, ...declineSignals]) {
    assert.ok(signal.confidence >= 0 && signal.confidence <= 1, `confidence out of bounds: ${signal.confidence}`);
    assert.ok(Number.isSafeInteger(signal.timestamp));
  }
});

test("Stochastic buys oversold recovery and sells overbought rejection", () => {
  const decline = Array.from({ length: 16 }, (_, index) => 100 - index);
  const recovery = drive(FACTORIES["stochastic-oscillator"], [...decline, 90, 93, 96]);
  assert.ok(
    reasons(recovery).includes("BUY:stochastic-recovered-from-oversold"),
    `expected stochastic recovery BUY, got ${reasons(recovery).join(",")}`
  );
  const rally = Array.from({ length: 16 }, (_, index) => 84 + index);
  const rejection = drive(FACTORIES["stochastic-oscillator"], [...rally, 94, 91, 88]);
  assert.ok(
    reasons(rejection).includes("SELL:stochastic-rejected-from-overbought"),
    `expected stochastic rejection SELL, got ${reasons(rejection).join(",")}`
  );
});

test("Donchian buys channel breakout and sells breakdown at exact ticks", () => {
  const flat = Array.from({ length: 21 }, () => 100);
  const breakout = drive(FACTORIES["donchian-breakout"], [...flat, 105]);
  assert.deepEqual(
    [breakout.at(-1).type, breakout.at(-1).reason],
    ["BUY", "close-broke-above-donchian-channel"]
  );
  const reset = Array.from({ length: 21 }, () => 105);
  const breakdown = drive(FACTORIES["donchian-breakout"], [...flat, 105, ...reset, 100]);
  assert.deepEqual(
    [breakdown.at(-1).type, breakdown.at(-1).reason],
    ["SELL", "close-broke-below-donchian-channel"]
  );
});

test("volatility compression breakout uses prior completed closes and only the frozen V1 grid", () => {
  const volatile = Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110);
  const compressed = Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1);
  const prefix = [...volatile, ...compressed, 100];
  const buy = drive(() => new VolatilityCompressionBreakoutStrategy(10, 0.7), [...prefix, 105]);
  assert.deepEqual([buy.at(-1).type, buy.at(-1).reason], ["BUY", "compressed-volatility-broke-above-channel"]);

  const warming = new VolatilityCompressionBreakoutStrategy(10, 0.7).onTick(
    { market: "KRW-BTC", price: 105, timestamp: 20_000 },
    { market: "KRW-BTC", prices: prefix.slice(2), positionQuantity: 0 },
  );
  assert.equal(warming.reason, "warming-up", "one fewer prior close must not compress warm-up");
  const zeroVolatility = drive(() => new VolatilityCompressionBreakoutStrategy(10, 0.7), [...Array.from({ length: 31 }, () => 100), 105]);
  assert.equal(zeroVolatility.at(-1).reason, "volatility-baseline-unavailable");

  const engine = new StrategyEngine(new VolatilityCompressionBreakoutStrategy(10, 0.7));
  engine.start();
  prefix.forEach((price, index) => engine.onTick({ market: "KRW-BTC", price, timestamp: 10_000 + index }, 0));
  assert.equal(engine.onTick({ market: "KRW-BTC", price: 1, timestamp: 10_001 }, 0).reason, "stale-or-out-of-order-tick");
  const breakoutTick = { market: "KRW-BTC", price: 105, timestamp: 20_000 };
  const first = engine.onTick(breakoutTick, 0);
  assert.equal(first.type, "BUY");
  assert.deepEqual(engine.onTick(breakoutTick, 0), first, "duplicate tick is idempotent");
  assert.equal(engine.onTick({ market: "KRW-BTC", price: 106, timestamp: 20_001 }, 0).type, "HOLD", "same-direction extension does not repeat the signal");
});

test("volatility compression matches PAPER on the first eligible completed-close breakout", () => {
  const strategy = new VolatilityCompressionBreakoutStrategy(10, 0.7);
  const volatile = Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110);
  const compressed = Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1);
  const prices = [...volatile, ...compressed, 105];
  let signal;
  prices.forEach((price, index) => {
    signal = strategy.onTick(
      { market: "KRW-BTC", price, timestamp: index * 60_000 },
      { market: "KRW-BTC", prices: prices.slice(0, index), positionQuantity: 0 },
    );
  });
  assert.equal(signal.type, "BUY", "first completed close with a full prior window must not be dropped as baseline-only");
});

test("volatility compression drops a finite-price history with non-finite derived returns", () => {
  const strategy = new VolatilityCompressionBreakoutStrategy(10, 0.7);
  const history = [1e-308, 1e308, ...Array(29).fill(100)];
  for (const [index, price] of history.entries()) {
    strategy.onTick(
      { market: "KRW-BTC", price, timestamp: index + 1 },
      { market: "KRW-BTC", prices: history.slice(0, index), positionQuantity: 0 },
    );
  }
  const invalidDerived = strategy.onTick(
    { market: "KRW-BTC", price: 101, timestamp: history.length + 1 },
    { market: "KRW-BTC", prices: history, positionQuantity: 0 },
  );
  assert.equal(invalidDerived.type, "HOLD");
  assert.equal(invalidDerived.reason, "invalid-derived-return-history");
  const afterReset = strategy.onTick(
    { market: "KRW-BTC", price: 102, timestamp: history.length + 2 },
    { market: "KRW-BTC", prices: [...history, 101], positionQuantity: 0 },
  );
  assert.equal(afterReset.reason, "warming-up", "invalid derived history must not remain in the V1 window");
  const volatile = Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110);
  const compressed = Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1);
  let recovered;
  [...volatile, ...compressed, 100, 105].forEach((price, index) => {
    recovered = strategy.onTick(
      { market: "KRW-BTC", price, timestamp: history.length + 100 + index },
      { market: "KRW-BTC", prices: [], positionQuantity: 0 },
    );
  });
  assert.equal(recovered.type, "BUY", "a full reset must allow a clean subsequent series to reach an actionable signal");
});

test("volatility compression downside break is spot liquidation only", () => {
  const volatile = Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 110 : 90);
  const compressed = Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 99.9);
  const prefix = [...volatile, ...compressed, 100];
  const noPosition = new StrategyEngine(new VolatilityCompressionBreakoutStrategy(10, 0.7));
  noPosition.start();
  prefix.forEach((price, index) => noPosition.onTick({ market: "KRW-BTC", price, timestamp: 30_000 + index }, 0));
  assert.equal(noPosition.onTick({ market: "KRW-BTC", price: 95, timestamp: 31_000 }, 0).type, "HOLD");

  const heldSpot = new StrategyEngine(new VolatilityCompressionBreakoutStrategy(10, 0.7));
  heldSpot.start();
  prefix.forEach((price, index) => heldSpot.onTick({ market: "KRW-BTC", price, timestamp: 40_000 + index }, 0));
  assert.equal(heldSpot.onTick({ market: "KRW-BTC", price: 95, timestamp: 41_000 }, 1).type, "SELL");
});

test("volatility compression rejects null and out-of-order ticks and keeps the shared PAPER confidence gate", () => {
  const strategy = new VolatilityCompressionBreakoutStrategy(10, 0.7);
  assert.deepEqual(
    [strategy.onTick(null, { market: "KRW-BTC", prices: [], positionQuantity: 0 }).type,
      strategy.onTick(null, { market: "KRW-BTC", prices: [], positionQuantity: 0 }).reason],
    ["HOLD", "invalid-market-input"],
  );
  strategy.onTick({ market: "KRW-BTC", price: 100, timestamp: 20_000 }, { market: "KRW-BTC", prices: [], positionQuantity: 0 });
  assert.equal(strategy.onTick({ market: "KRW-BTC", price: 101, timestamp: 19_999 }, { market: "KRW-BTC", prices: [], positionQuantity: 0 }).reason, "stale-or-out-of-order-tick");
  assert.equal(strategy.onTick({ market: "KRW-BTC", price: 101, timestamp: 20_001 }, { market: "KRW-BTC", prices: [100], positionQuantity: 0, previousTickTimestamp: 20_000, previousTickPrice: 100, previousTickMarket: "KRW-BTC" }).reason, "warming-up");
  const untrustedHistory = Array.from({ length: 40 }, (_, index) => index % 2 === 0 ? 90 : 110);
  assert.equal(new VolatilityCompressionBreakoutStrategy(10, 0.7).onTick(
    { market: "KRW-BTC", price: 200, timestamp: 30_000 },
    { market: "KRW-BTC", prices: untrustedHistory, positionQuantity: 0 },
  ).reason, "warming-up", "context prices without timestamps cannot bypass ordered local warm-up");

  const aligned = new VolatilityCompressionBreakoutStrategy(10, 0.7);
  aligned.onTick({ market: "KRW-BTC", price: 100, timestamp: 40_000 }, { market: "KRW-BTC", prices: [], positionQuantity: 0 });
  assert.equal(aligned.onTick(
    { market: "KRW-BTC", price: 101, timestamp: 40_002 },
    { market: "KRW-BTC", prices: [100], positionQuantity: 0 },
  ).reason, "warming-up", "timestamp-free context cannot bypass V1 warm-up");
  assert.equal(aligned.onTick(
    { market: "KRW-ETH", price: 101, timestamp: 40_003 },
    { market: "KRW-ETH", prices: [100, 101], positionQuantity: 0 },
  ).reason, "market-history-mismatch", "one strategy instance cannot mix market histories");
  const restarted = new VolatilityCompressionBreakoutStrategy(10, 0.7);
  assert.equal(restarted.onTick(
    { market: "KRW-BTC", price: 101, timestamp: 39_999 },
    { market: "KRW-BTC", prices: [100], positionQuantity: 0 },
  ).reason, "warming-up", "after restart V1 starts a new local series and ignores timestamp-free engine history");

  const volatile = Array.from({ length: 21 }, (_, index) => index % 2 === 0 ? 90 : 110);
  const compressed = Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? 100 : 100.1);
  const lowConfidence = drive(() => new VolatilityCompressionBreakoutStrategy(10, 0.7), [...volatile, ...compressed, 100, 100.11]).at(-1);
  assert.deepEqual([lowConfidence.type, lowConfidence.reason], ["HOLD", "confidence-below-paper-action-gate"]);
});

test("regime gate suppresses entries in forbidden regimes but never exits", () => {
  const alwaysBuy = {
    id: "stub-always-buy",
    name: "Stub Always Buy",
    onTick: (tick) => ({ type: "BUY", reason: "stub", confidence: 1, timestamp: tick.timestamp }),
    reset: () => {},
  };
  const gated = new RegimeGatedStrategy(alwaysBuy);
  assert.equal(gated.id, "stub-always-buy+regime-gate");
  assert.equal(gated.name, "Stub Always Buy + Regime Gate");
  const decline = Array.from({ length: 30 }, (_, index) => 100 - index);
  const gatedSignals = drive(() => gated, decline);
  assert.ok(gatedSignals.length > 0);
  // Classifier warm-up passes through; once the regime resolves, entries stop.
  assert.ok(gatedSignals.slice(0, 5).every((signal) => signal.type === "BUY"));
  for (const signal of gatedSignals.slice(-5)) {
    assert.equal(signal.type, "HOLD");
    assert.match(signal.reason, /^regime-gated:(STRONG_DOWNTREND|HIGH_VOLATILITY)$/);
    assert.equal(signal.confidence, 0);
  }
  const alwaysSell = {
    id: "stub-always-sell",
    name: "Stub Always Sell",
    onTick: (tick) => ({ type: "SELL", reason: "stub", confidence: 1, timestamp: tick.timestamp }),
    reset: () => {},
  };
  const sellSignals = drive(() => new RegimeGatedStrategy(alwaysSell), decline);
  assert.ok(sellSignals.every((signal) => signal.type === "SELL"), "gate must never suppress exits");
});

test("regime gate passes signals when the regime is unknown or allowed", () => {
  const alwaysBuy = {
    id: "stub-always-buy",
    name: "Stub Always Buy",
    onTick: (tick) => ({ type: "BUY", reason: "stub", confidence: 1, timestamp: tick.timestamp }),
    reset: () => {},
  };
  const short = drive(() => new RegimeGatedStrategy(alwaysBuy), [100, 101, 102]);
  assert.ok(short.every((signal) => signal.type === "BUY"), "unknown regime must pass through");
  const custom = new RegimeGatedStrategy(alwaysBuy, ["SIDEWAYS"]);
  const sideways = Array.from({ length: 30 }, (_, index) => 100 + ((index % 2 === 0) ? 0.05 : -0.05));
  const { classifyPriceRegime } = require("../dist/packages/core/src/regimePolicy.js");
  assert.equal(
    classifyPriceRegime(sideways, 2_000),
    "SIDEWAYS",
    "fixture must produce SIDEWAYS or the gate assertion below is vacuous"
  );
  const customSignals = drive(() => custom, sideways);
  assert.equal(customSignals.at(-1).type, "HOLD");
  assert.equal(customSignals.at(-1).reason, "regime-gated:SIDEWAYS");
});

test("regime gate delegates reset to the inner strategy", () => {
  let resets = 0;
  const inner = {
    id: "stub",
    name: "stub",
    onTick: (tick) => ({ type: "HOLD", reason: "stub", confidence: 0, timestamp: tick.timestamp }),
    reset: () => { resets += 1; },
  };
  new RegimeGatedStrategy(inner).reset();
  assert.equal(resets, 1);
});

test("newcomers re-establish baseline after reset", () => {
  const series = Array.from({ length: 45 }, (_, index) => 100 + Math.sin(index) * 5 + index * 0.2);
  for (const [id, create] of Object.entries(FACTORIES)) {
    if (id === "sma-crossover") continue;
    const strategy = create();
    const engine = new StrategyEngine(strategy);
    engine.start();
    series.forEach((price, index) => engine.onTick({ market: "KRW-BTC", price, timestamp: 1_000 + index }, 0));
    strategy.reset();
    const next = engine.onTick({ market: "KRW-BTC", price: series.at(-1), timestamp: 2_000 }, 0);
    assert.equal(next.reason, id === "volatility-compression-breakout" ? "warming-up" : "baseline-established", `${id} did not re-establish its safe baseline after reset`);
  }
});

test("newcomers register as PAPER strategies with zero execution authority", () => {
  const registry = new StrategyRegistry();
  const descriptors = {
    "rsi-mean-reversion": { name: "RSI Mean Reversion", requiredHistory: 15 },
    "bollinger-breakout": { name: "Bollinger Breakout", requiredHistory: 20 },
    "macd-momentum": { name: "MACD Momentum", requiredHistory: 35 },
    "stochastic-oscillator": { name: "Stochastic Oscillator", requiredHistory: 16 },
    "donchian-breakout": { name: "Donchian Breakout", requiredHistory: 21 },
  };
  for (const [id, meta] of Object.entries(descriptors)) {
    registry.register({
      descriptor: {
        id,
        name: meta.name,
        version: "1.0.0",
        markets: ["KRW-BTC"],
        timeframes: ["1m"],
        riskProfile: "BALANCED",
        requiredHistory: meta.requiredHistory,
        lifecycle: "PAPER",
      },
      create: FACTORIES[id],
    });
  }
  assert.equal(registry.size(), 5);
  for (const id of Object.keys(descriptors)) {
    const descriptor = registry.require(id, "1.0.0").descriptor;
    assert.equal(descriptor.executionAuthority, "NONE");
    assert.equal(descriptor.lifecycle, "PAPER");
    assert.equal(registry.create(id, "1.0.0").id, id);
  }
});

test("all strategies are trailing-only: future candles never rewrite past signals", () => {
  const prices = Array.from({ length: 60 }, (_, index) => 100 + Math.sin(index * 0.7) * 8 + index * 0.1);
  for (const [id, create] of Object.entries(FACTORIES)) {
    const prefix = drive(create, prices.slice(0, 40), 1_000);
    const extended = drive(create, prices, 1_000);
    assert.deepEqual(
      extended.slice(0, 40),
      prefix,
      `${id} rewrote past signals after seeing future candles (lookahead bias)`
    );
  }
});
