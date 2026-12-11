"use strict";

// Frozen, non-confirmatory X3 exploration protocol. This is not an X4
// preregistration, a strategy default, or an execution contract.
const crypto = require("node:crypto");
const { readFileSync } = require("node:fs");
const {
  FIVE_MINUTES_MS,
  ONE_HOUR_MS,
  detectCandlePatterns,
  detectCrtRangeEvents
} = require("./price-action-detectors.js");

const RULE_VERSION = "X3_EXPLORATION_2026-12-10_V1";
const CUTOFF_EXCLUSIVE_UTC = "2026-11-05T00:00:00.000Z";
const CUTOFF_EXCLUSIVE_MS = Date.parse(CUTOFF_EXCLUSIVE_UTC);
const MARKETS = Object.freeze(["KRW-BTC", "KRW-ETH", "KRW-NEAR", "KRW-SOL", "KRW-XRP"]);
const HOLD_BARS = 12;
const COST_BPS_PER_SIDE = 15;
const SIDE_COST = COST_BPS_PER_SIDE / 10_000;
const CANDLE_SIGNAL_PATTERNS = Object.freeze(["HAMMER", "BULLISH_ENGULFING", "MORNING_STAR"]);

// These caller-supplied values are frozen only for exploratory history. The
// detector module itself retains no defaults and this file grants no eligibility.
const CRT_RULES = Object.freeze({
  ruleVersion: RULE_VERSION,
  swingConfirmationLagBars: 2,
  minimumHigherLowFraction: 0,
  fibonacciBandLowerFraction: 0.5,
  fibonacciBandUpperFraction: 0.618
});

const CANDLE_RULES = Object.freeze({
  ruleVersion: RULE_VERSION,
  dojiBodyToRangeMax: 0.1,
  gravestoneLowerShadowToRangeMax: 0.1,
  gravestoneUpperShadowToRangeMin: 0.6,
  hammerBodyToRangeMax: 0.3,
  hammerLowerShadowToBodyMin: 2,
  hammerUpperShadowToBodyMax: 0.5,
  engulfingBodyExpansionMin: 1,
  starFirstBodyToRangeMin: 0.6,
  starMiddleBodyToRangeMax: 0.3,
  starConfirmationBodyFraction: 0.5,
  trendLookbackCandles: 12,
  trendMinimumReturnFraction: 0.005
});

const X3_EXPLORATION_PROTOCOL = Object.freeze({
  status: "EXPLORATORY_ONLY_NOT_PREREGISTERED",
  ruleVersion: RULE_VERSION,
  cutoffExclusiveUtc: CUTOFF_EXCLUSIVE_UTC,
  markets: MARKETS,
  declaredLookCount: MARKETS.length * 2,
  lookDefinition: "ONE_HYPOTHESIS_PER_MARKET; H-CANDLE IS A SINGLE UNION OF THREE BULLISH PATTERNS; NO PER-PATTERN OR PER-MARKET SELECTION",
  holdingBars: HOLD_BARS,
  holdingInterval: "5m",
  entry: "OPEN_OF_FIRST_5M_BAR_AFTER_SIGNAL_BAR_CLOSE",
  exit: "CLOSE_OF_THE_12TH_CONTIGUOUS_5M_BAR_FROM_ENTRY",
  timestampSemantics: "THEORETICAL_CANDLE_CLOSE_ONLY; FEED_RECEIPT_AND_DECISION_LATENCY_UNMODELED",
  costBpsPerSide: COST_BPS_PER_SIDE,
  costModel: "FIXED_ADVERSE_PRICE_COST_ON_ENTRY_AND_EXIT; NO QUEUE_OR_MARKET_IMPACT_MODEL",
  benchmark: "SAME_TIMESTAMP_FIVE_MARKET_EQUAL_WEIGHT_BASKET_WITH_IDENTICAL_12_BAR_HOLD_AND_COST",
  benchmarkMissingData: "EXCLUDE_SIGNAL_AND_BENCHMARK_PAIR; NEVER_IMPUTE",
  overlappingSignals: "ONE_ACTIVE_12_BAR_OBSERVATION_PER_MARKET_AND_HYPOTHESIS; SKIP_SIGNALS_DURING_HOLD",
  lookCount: "TEN_FIXED_HYPOTHESIS-MARKET_LOOKS; ALL_SUBGROUP_OUTPUTS_DESCRIPTIVE_ONLY",
  inference: "NO_P_VALUES; NO_PASS_FAIL; NO_PROMOTION; NO_CONFIRMATORY_CLAIM",
  ruleSets: Object.freeze({ H_CRT: CRT_RULES, H_CANDLE: CANDLE_RULES }),
  candleSignalUnion: CANDLE_SIGNAL_PATTERNS
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertExactMarketSet(value, label) {
  if (!isRecord(value)) throw new TypeError(`${label} must be a market-to-candles object`);
  const keys = Object.keys(value).sort();
  const expected = [...MARKETS].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} must contain exactly the five frozen X1 markets`);
  }
}

function normalizeBeforeCutoff(candles, intervalMs, label) {
  if (!Array.isArray(candles) || candles.length === 0) throw new Error(`${label} has no candles`);
  const normalized = [];
  let previousInputOpenTimeMs = null;
  let previousCloseTimeMs = null;
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index];
    if (!isRecord(candle) || !Number.isSafeInteger(candle.openTimeMs) || candle.openTimeMs < 0) {
      throw new Error(`${label}[${index}] has an invalid timestamp`);
    }
    if (previousInputOpenTimeMs !== null && candle.openTimeMs <= previousInputOpenTimeMs) {
      throw new Error(`${label} contains duplicate, overlapping, or unsorted timestamps`);
    }
    previousInputOpenTimeMs = candle.openTimeMs;
    const closeTimeMs = candle.openTimeMs + intervalMs;
    if (!Number.isSafeInteger(closeTimeMs)) throw new Error(`${label}[${index}] has an invalid close time`);
    // Do not read OHLC values for a candle outside the permitted interval.
    if (closeTimeMs >= CUTOFF_EXCLUSIVE_MS) continue;
    if (previousCloseTimeMs !== null && candle.openTimeMs < previousCloseTimeMs) {
      throw new Error(`${label} contains duplicate, overlapping, or unsorted candles`);
    }
    const { open, high, low, close } = candle;
    if (![open, high, low, close].every((price) => Number.isFinite(price) && price > 0)) {
      throw new Error(`${label}[${index}] has invalid OHLC values`);
    }
    if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
      throw new Error(`${label}[${index}] has inconsistent OHLC values`);
    }
    normalized.push({ openTimeMs: candle.openTimeMs, open, high, low, close });
    previousCloseTimeMs = closeTimeMs;
  }
  if (normalized.length === 0) throw new Error(`${label} has no candles before the protected cutoff`);
  return normalized;
}

function sha256(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function netReturn(entryPrice, exitPrice) {
  return (exitPrice * (1 - SIDE_COST)) / (entryPrice * (1 + SIDE_COST)) - 1;
}

function mean(values) {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function summarize(samples, counts) {
  return {
    candidateSignalCount: counts.candidateSignalCount,
    evaluatedSignalCount: samples.length,
    overlapSkippedCount: counts.overlapSkippedCount,
    incompleteHoldWindowCount: counts.incompleteHoldWindowCount,
    benchmarkMissingWindowCount: counts.benchmarkMissingWindowCount,
    meanGrossReturn: mean(samples.map((sample) => sample.grossReturn)),
    meanNetReturn: mean(samples.map((sample) => sample.netReturn)),
    meanBenchmarkGrossReturn: mean(samples.map((sample) => sample.benchmarkGrossReturn)),
    meanBenchmarkNetReturn: mean(samples.map((sample) => sample.benchmarkNetReturn)),
    meanGrossExcess: mean(samples.map((sample) => sample.grossExcess)),
    meanNetExcess: mean(samples.map((sample) => sample.netExcess))
  };
}

function buildCandidateSignals(hypothesis, fiveMinuteCandles, hourlyCandles, market) {
  if (hypothesis === "H_CANDLE") {
    const result = detectCandlePatterns({
      candles: fiveMinuteCandles,
      asOfMs: CUTOFF_EXCLUSIVE_MS - 1,
      rules: CANDLE_RULES
    });
    if (result.status !== "READY") throw new Error(`${market} H-CANDLE detector ${result.status}`);
    const uniqueCloseTimes = new Map();
    for (const observation of result.observations) {
      if (!CANDLE_SIGNAL_PATTERNS.includes(observation.pattern)) continue;
      uniqueCloseTimes.set(observation.closeTimeMs, observation.pattern);
    }
    return [...uniqueCloseTimes.keys()].sort((left, right) => left - right)
      .map((closeTimeMs) => ({ closeTimeMs }));
  }

  const result = detectCrtRangeEvents({
    hourlyCandles,
    fiveMinuteCandles,
    asOfMs: CUTOFF_EXCLUSIVE_MS - 1,
    rules: CRT_RULES
  });
  if (result.status !== "READY") throw new Error(`${market} H-CRT detector ${result.status}`);
  return result.events
    .filter((event) => event.eventType === "LOWER_SWEEP_RETURN" && event.filtersPassed)
    .map((event) => ({ closeTimeMs: event.signalCloseTimeMs }))
    .sort((left, right) => left.closeTimeMs - right.closeTimeMs);
}

function evaluateMarketHypothesis({ hypothesis, market, barsByMarket, hourlyByMarket }) {
  const candles = barsByMarket[market];
  const events = buildCandidateSignals(hypothesis, candles, hourlyByMarket[market], market);
  const indicesByClose = new Map(candles.map((candle, index) => [candle.openTimeMs + FIVE_MINUTES_MS, index]));
  const counts = {
    candidateSignalCount: events.length,
    overlapSkippedCount: 0,
    incompleteHoldWindowCount: 0,
    benchmarkMissingWindowCount: 0
  };
  const samples = [];
  let earliestAvailableEntryIndex = 0;

  for (const event of events) {
    const signalIndex = indicesByClose.get(event.closeTimeMs);
    if (signalIndex === undefined) throw new Error(`${market} signal is not aligned to a closed 5m candle`);
    const entryIndex = signalIndex + 1;
    if (entryIndex < 0 || entryIndex >= candles.length) {
      counts.incompleteHoldWindowCount += 1;
      continue;
    }
    const signal = candles[signalIndex];
    const entry = candles[entryIndex];
    if (entry.openTimeMs !== signal.openTimeMs + FIVE_MINUTES_MS) {
      counts.incompleteHoldWindowCount += 1;
      continue;
    }
    const exitIndex = entryIndex + HOLD_BARS - 1;
    if (entryIndex < earliestAvailableEntryIndex) {
      counts.overlapSkippedCount += 1;
      continue;
    }
    if (exitIndex >= candles.length) {
      counts.incompleteHoldWindowCount += 1;
      continue;
    }
    const exit = candles[exitIndex];
    if (exit.openTimeMs + FIVE_MINUTES_MS >= CUTOFF_EXCLUSIVE_MS
      || exit.openTimeMs - entry.openTimeMs !== (HOLD_BARS - 1) * FIVE_MINUTES_MS) {
      counts.incompleteHoldWindowCount += 1;
      continue;
    }
    let contiguous = true;
    for (let index = entryIndex + 1; index <= exitIndex; index += 1) {
      if (candles[index].openTimeMs !== candles[index - 1].openTimeMs + FIVE_MINUTES_MS) {
        contiguous = false;
        break;
      }
    }
    if (!contiguous) {
      counts.incompleteHoldWindowCount += 1;
      continue;
    }

    const benchmarkReturns = [];
    let benchmarkComplete = true;
    for (const benchmarkMarket of MARKETS) {
      const benchmarkCandles = barsByMarket[benchmarkMarket];
      const benchmarkEntryIndex = benchmarkCandles.findIndex((candle) => candle.openTimeMs === entry.openTimeMs);
      const benchmarkExitIndex = benchmarkCandles.findIndex((candle) => candle.openTimeMs === exit.openTimeMs);
      if (benchmarkEntryIndex < 0 || benchmarkExitIndex < 0) {
        benchmarkComplete = false;
        break;
      }
      const benchmarkEntry = benchmarkCandles[benchmarkEntryIndex];
      const benchmarkExit = benchmarkCandles[benchmarkExitIndex];
      if (benchmarkExit.openTimeMs + FIVE_MINUTES_MS >= CUTOFF_EXCLUSIVE_MS
        || benchmarkExitIndex - benchmarkEntryIndex !== HOLD_BARS - 1) {
        benchmarkComplete = false;
        break;
      }
      for (let index = benchmarkEntryIndex + 1; index <= benchmarkExitIndex; index += 1) {
        if (benchmarkCandles[index].openTimeMs !== benchmarkCandles[index - 1].openTimeMs + FIVE_MINUTES_MS) {
          benchmarkComplete = false;
          break;
        }
      }
      if (!benchmarkComplete) break;
      benchmarkReturns.push({
        gross: benchmarkExit.close / benchmarkEntry.open - 1,
        net: netReturn(benchmarkEntry.open, benchmarkExit.close)
      });
    }
    if (!benchmarkComplete || benchmarkReturns.length !== MARKETS.length) {
      counts.benchmarkMissingWindowCount += 1;
      continue;
    }

    const gross = exit.close / entry.open - 1;
    const net = netReturn(entry.open, exit.close);
    const benchmarkGross = mean(benchmarkReturns.map((sample) => sample.gross));
    const benchmarkNet = mean(benchmarkReturns.map((sample) => sample.net));
    samples.push({
      grossReturn: gross,
      netReturn: net,
      benchmarkGrossReturn: benchmarkGross,
      benchmarkNetReturn: benchmarkNet,
      grossExcess: gross - benchmarkGross,
      netExcess: net - benchmarkNet
    });
    earliestAvailableEntryIndex = exitIndex + 1;
  }
  return { samples, counts };
}

function runX3Exploration({ barsByMarket, hourlyByMarket, sourceLabel = "CALLER_SUPPLIED_UNVERIFIED" } = {}) {
  assertExactMarketSet(barsByMarket, "barsByMarket");
  assertExactMarketSet(hourlyByMarket, "hourlyByMarket");
  if (typeof sourceLabel !== "string" || sourceLabel.trim().length === 0) {
    throw new TypeError("sourceLabel must be a non-empty string");
  }

  const safeBars = {};
  const safeHourly = {};
  const dataHashes = {};
  for (const market of MARKETS) {
    safeBars[market] = normalizeBeforeCutoff(barsByMarket[market], FIVE_MINUTES_MS, `${market} 5m`);
    safeHourly[market] = normalizeBeforeCutoff(hourlyByMarket[market], ONE_HOUR_MS, `${market} 1h`);
    dataHashes[market] = {
      fiveMinuteSha256: sha256(safeBars[market]),
      hourlySha256: sha256(safeHourly[market])
    };
  }

  const byHypothesis = {};
  for (const hypothesis of ["H_CRT", "H_CANDLE"]) {
    const byMarket = {};
    const allSamples = [];
    const aggregateCounts = {
      candidateSignalCount: 0,
      overlapSkippedCount: 0,
      incompleteHoldWindowCount: 0,
      benchmarkMissingWindowCount: 0
    };
    for (const market of MARKETS) {
      const result = evaluateMarketHypothesis({
        hypothesis,
        market,
        barsByMarket: safeBars,
        hourlyByMarket: safeHourly
      });
      byMarket[market] = summarize(result.samples, result.counts);
      allSamples.push(...result.samples);
      for (const key of Object.keys(aggregateCounts)) aggregateCounts[key] += result.counts[key];
    }
    byHypothesis[hypothesis] = {
      pooledBySignal: summarize(allSamples, aggregateCounts),
      byMarket
    };
  }

  return {
    schemaVersion: 1,
    studyId: "ALPHA_LAB_X3_H_CRT_H_CANDLE_EXPLORATION",
    status: "EXPLORATION_ONLY",
    promotionEligible: false,
    tradeAuthority: "NONE",
    evidenceScope: "CALLER_SUPPLIED_CANDLES_UNVERIFIED; INPUT_SHA256_IS_REPRODUCIBILITY_ONLY_NOT_SOURCE_AUTHENTICATION",
    sourceLabel,
    protocol: X3_EXPLORATION_PROTOCOL,
    sourceCode: {
      x3EvaluatorSha256: crypto.createHash("sha256").update(readFileSync(__filename)).digest("hex"),
      x2DetectorVersion: "PRICE_ACTION_DETECTORS_X2_V1",
      x2ParentHead: "6f996cd4563539815a13a003b7573ef7c2515995"
    },
    dataHashes,
    byHypothesis,
    claims: {
      statisticalSignificance: "NOT_TESTED",
      profitability: "NOT_ESTABLISHED",
      executionRealism: "NOT_ESTABLISHED",
      pointInTimeIntegrity: "CALLER_TIMESTAMP_ONLY; FEED_RECEIPT_TIME_NOT_VERIFIED",
      liveTradingAuthority: "NONE"
    }
  };
}

module.exports = {
  CANDLE_RULES,
  CANDLE_SIGNAL_PATTERNS,
  COST_BPS_PER_SIDE,
  CRT_RULES,
  CUTOFF_EXCLUSIVE_UTC,
  HOLD_BARS,
  MARKETS,
  X3_EXPLORATION_PROTOCOL,
  netReturn,
  runX3Exploration
};
