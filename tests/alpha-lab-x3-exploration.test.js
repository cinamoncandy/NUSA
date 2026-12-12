"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  CANDLE_RULES,
  COST_BPS_PER_SIDE,
  CRT_RULES,
  CUTOFF_EXCLUSIVE_UTC,
  HOLD_BARS,
  MARKETS,
  X3_EXPLORATION_PROTOCOL,
  netReturn,
  runX3Exploration
} = require("../scripts/alpha-lab/x3-exploration.js");

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const BASE = Date.parse("2026-11-04T00:00:00.000Z");

function bar(openTimeMs, open, high, low, close) {
  return { openTimeMs, open, high, low, close };
}

function marketBars({ signalMarket = false, bullishFuture = false } = {}) {
  const rows = [
    bar(BASE, 105, 106, 104, 105),
    bar(BASE + FIVE_MINUTES_MS, 104, 105, 103, 104),
    bar(BASE + 2 * FIVE_MINUTES_MS, 102, 103, 99, 102),
    bar(BASE + 3 * FIVE_MINUTES_MS, 102, 104, 101, 103),
    bar(BASE + 4 * FIVE_MINUTES_MS, 102, 103, 102, 102.5),
    bar(BASE + 5 * FIVE_MINUTES_MS, 102, 104, 100, 103),
    bar(BASE + 6 * FIVE_MINUTES_MS, 104, 106, 101, 105),
    bar(BASE + 7 * FIVE_MINUTES_MS, 105, 106, 102, 105),
    bar(BASE + 8 * FIVE_MINUTES_MS, 105, 105.2, 104.2, 104.5),
    bar(BASE + 9 * FIVE_MINUTES_MS, 104.5, 105, 104, 104),
    bar(BASE + 10 * FIVE_MINUTES_MS, 103, 107, signalMarket ? 99.5 : 100.1, 106)
  ];

  for (let index = 11; index <= 19; index += 1) {
    const open = 106 - (index - 10) * 0.5;
    rows.push(bar(BASE + index * FIVE_MINUTES_MS, open, open + 0.1, open - 0.5, open - 0.4));
  }

  const hammerOpen = rows.at(-1).close;
  if (signalMarket) {
    rows.push(bar(BASE + 20 * FIVE_MINUTES_MS, hammerOpen, hammerOpen + 0.12, hammerOpen - 0.4, hammerOpen + 0.1));
  } else {
    rows.push(bar(BASE + 20 * FIVE_MINUTES_MS, hammerOpen, hammerOpen + 0.05, hammerOpen - 0.05, hammerOpen + 0.02));
  }
  for (let index = 21; index <= 32; index += 1) {
    const prior = rows.at(-1).close;
    const step = bullishFuture ? 0.5 : 0.02;
    rows.push(bar(BASE + index * FIVE_MINUTES_MS, prior, prior + step + 0.05, prior - 0.05, prior + step));
  }
  return rows;
}

function inputs(options = {}) {
  const barsByMarket = {};
  const hourlyByMarket = {};
  for (const market of MARKETS) {
    const isSignalMarket = market === "KRW-BTC";
    barsByMarket[market] = marketBars({
      signalMarket: isSignalMarket,
      bullishFuture: isSignalMarket
    });
    hourlyByMarket[market] = [bar(BASE - ONE_HOUR_MS, 105, 110, 100, 105)];
  }
  if (options.futureMalformed) {
    for (const market of MARKETS) {
      barsByMarket[market].push(bar(Date.parse(CUTOFF_EXCLUSIVE_UTC) - FIVE_MINUTES_MS, -1, -1, -1, -1));
      barsByMarket[market].push(bar(Date.parse(CUTOFF_EXCLUSIVE_UTC), -1, -1, -1, -1));
      hourlyByMarket[market].push(bar(Date.parse(CUTOFF_EXCLUSIVE_UTC) - ONE_HOUR_MS, -1, -1, -1, -1));
      hourlyByMarket[market].push(bar(Date.parse(CUTOFF_EXCLUSIVE_UTC), -1, -1, -1, -1));
    }
  }
  return { barsByMarket, hourlyByMarket };
}

test("X3 exploratory rules and look budget are frozen before any price-data run", () => {
  assert.equal(X3_EXPLORATION_PROTOCOL.status, "EXPLORATORY_ONLY_NOT_PREREGISTERED");
  assert.equal(X3_EXPLORATION_PROTOCOL.declaredLookCount, 10);
  assert.equal(
    X3_EXPLORATION_PROTOCOL.timestampSemantics,
    "THEORETICAL_CANDLE_CLOSE_ONLY; FEED_RECEIPT_AND_DECISION_LATENCY_UNMODELED"
  );
  assert.deepEqual(MARKETS, ["KRW-BTC", "KRW-ETH", "KRW-NEAR", "KRW-SOL", "KRW-XRP"]);
  assert.equal(HOLD_BARS, 12);
  assert.equal(COST_BPS_PER_SIDE, 15);
  assert.equal(CRT_RULES.swingConfirmationLagBars, 2);
  assert.equal(CRT_RULES.minimumHigherLowFraction, 0);
  assert.equal(CRT_RULES.fibonacciBandLowerFraction, 0.5);
  assert.equal(CRT_RULES.fibonacciBandUpperFraction, 0.618);
  assert.equal(CANDLE_RULES.trendLookbackCandles, 12);
  assert.equal(CANDLE_RULES.trendMinimumReturnFraction, 0.005);
  assert.equal(Object.isFrozen(CANDLE_RULES), true);
  assert.equal(Object.isFrozen(CRT_RULES), true);
});

test("15bp per-side costs are applied once on buy and once on exit", () => {
  assert.equal(netReturn(100, 100), (100 * (1 - 0.0015)) / (100 * (1 + 0.0015)) - 1);
});

test("exploration is deterministic, uses the frozen look count, and stays non-promotable", () => {
  const dataset = inputs();
  const first = runX3Exploration(dataset);
  const second = runX3Exploration(dataset);
  assert.deepEqual(first, second);
  assert.equal(first.protocol.cutoffExclusiveUtc, "2026-11-05T00:00:00.000Z");
  assert.equal(first.protocol.declaredLookCount, 10);
  assert.equal(first.status, "EXPLORATION_ONLY");
  assert.equal(first.promotionEligible, false);
  assert.equal(first.tradeAuthority, "NONE");
  assert.equal(first.claims.statisticalSignificance, "NOT_TESTED");
  assert.equal(first.claims.profitability, "NOT_ESTABLISHED");
  assert.equal(first.claims.pointInTimeIntegrity, "CALLER_TIMESTAMP_ONLY; FEED_RECEIPT_TIME_NOT_VERIFIED");
  assert.match(first.sourceCode.x3EvaluatorSha256, /^[a-f0-9]{64}$/);
  assert.equal(first.byHypothesis.H_CRT.byMarket["KRW-BTC"].evaluatedSignalCount, 1);
  assert.equal(first.byHypothesis.H_CANDLE.byMarket["KRW-BTC"].evaluatedSignalCount, 1);
  assert.ok(Number.isFinite(first.byHypothesis.H_CANDLE.byMarket["KRW-BTC"].meanGrossExcess));
  assert.ok(first.byHypothesis.H_CANDLE.byMarket["KRW-BTC"].meanNetExcess > 0);
  assert.ok(Number.isFinite(first.byHypothesis.H_CANDLE.byMarket["KRW-BTC"].meanBenchmarkGrossReturn));
  assert.equal(first.byHypothesis.H_CANDLE.byMarket["KRW-ETH"].candidateSignalCount, 0);
});

test("malformed OHLC beyond the exclusive cutoff is ignored without entering hashes", () => {
  const normal = runX3Exploration(inputs());
  const withFuture = runX3Exploration(inputs({ futureMalformed: true }));
  assert.deepEqual(withFuture.dataHashes, normal.dataHashes);
  assert.deepEqual(withFuture.byHypothesis, normal.byHypothesis);
});

test("missing market data is rejected rather than silently shrinking the benchmark", () => {
  const dataset = inputs();
  delete dataset.barsByMarket["KRW-XRP"];
  assert.throws(() => runX3Exploration(dataset), /exactly the five frozen X1 markets/);
});

test("duplicate or unsorted input bars fail closed", () => {
  const dataset = inputs();
  dataset.barsByMarket["KRW-BTC"].splice(2, 0, { ...dataset.barsByMarket["KRW-BTC"][1] });
  assert.throws(() => runX3Exploration(dataset), /duplicate, overlapping, or unsorted timestamps/);
});

test("a missing benchmark bar excludes the whole signal and benchmark pair", () => {
  const dataset = inputs();
  dataset.barsByMarket["KRW-ETH"] = dataset.barsByMarket["KRW-ETH"].filter(
    (candle) => candle.openTimeMs !== BASE + 27 * FIVE_MINUTES_MS
  );
  const result = runX3Exploration(dataset);
  const btc = result.byHypothesis.H_CANDLE.byMarket["KRW-BTC"];
  assert.equal(btc.evaluatedSignalCount, 0);
  assert.equal(btc.benchmarkMissingWindowCount, 1);
});

test("an incomplete 12-bar signal horizon is excluded without filling missing candles", () => {
  const dataset = inputs();
  dataset.barsByMarket["KRW-BTC"] = dataset.barsByMarket["KRW-BTC"].filter(
    (candle) => candle.openTimeMs !== BASE + 16 * FIVE_MINUTES_MS
  );
  const result = runX3Exploration(dataset);
  assert.equal(result.byHypothesis.H_CRT.byMarket["KRW-BTC"].evaluatedSignalCount, 0);
  assert.equal(result.byHypothesis.H_CRT.byMarket["KRW-BTC"].incompleteHoldWindowCount, 1);
});

test("a missing first post-signal bar excludes CRT instead of delaying its entry", () => {
  const dataset = inputs();
  dataset.barsByMarket["KRW-BTC"] = dataset.barsByMarket["KRW-BTC"].filter(
    (candle) => candle.openTimeMs !== BASE + 11 * FIVE_MINUTES_MS
  );
  const result = runX3Exploration(dataset);
  const btc = result.byHypothesis.H_CRT.byMarket["KRW-BTC"];
  assert.equal(btc.evaluatedSignalCount, 0);
  assert.equal(btc.incompleteHoldWindowCount, 1);
});

test("a missing first post-signal bar excludes candle patterns instead of delaying entry", () => {
  const dataset = inputs();
  for (const market of MARKETS) {
    const prior = dataset.barsByMarket[market].at(-1).close;
    dataset.barsByMarket[market].push(
      bar(BASE + 33 * FIVE_MINUTES_MS, prior, prior + 0.05, prior - 0.05, prior + 0.02)
    );
  }
  dataset.barsByMarket["KRW-BTC"] = dataset.barsByMarket["KRW-BTC"].filter(
    (candle) => candle.openTimeMs !== BASE + 21 * FIVE_MINUTES_MS
  );
  const result = runX3Exploration(dataset);
  const btc = result.byHypothesis.H_CANDLE.byMarket["KRW-BTC"];
  assert.equal(btc.evaluatedSignalCount, 0);
  assert.equal(btc.incompleteHoldWindowCount, 1);
});

