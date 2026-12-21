"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  FIVE_MINUTES_MS,
  ONE_HOUR_MS,
  detectCandlePatterns,
  detectCrtRangeEvents
} = require("../scripts/alpha-lab/price-action-detectors.js");

// Synthetic test-only rule values. They are not registered trading rules and
// must not be copied into a production/default configuration.
const TEST_PATTERN_RULES = Object.freeze({
  ruleVersion: "SYNTHETIC_TEST_ONLY_V1",
  dojiBodyToRangeMax: 0.12,
  gravestoneLowerShadowToRangeMax: 0.12,
  gravestoneUpperShadowToRangeMin: 0.72,
  hammerBodyToRangeMax: 0.3,
  hammerLowerShadowToBodyMin: 2,
  hammerUpperShadowToBodyMax: 0.35,
  engulfingBodyExpansionMin: 1.1,
  starFirstBodyToRangeMin: 0.68,
  starMiddleBodyToRangeMax: 0.22,
  starConfirmationBodyFraction: 0.5,
  trendLookbackCandles: 3,
  trendMinimumReturnFraction: 0.01
});

const TEST_CRT_RULES = Object.freeze({
  ruleVersion: "SYNTHETIC_TEST_ONLY_V1",
  swingConfirmationLagBars: 1,
  minimumHigherLowFraction: 0.01,
  fibonacciBandLowerFraction: 0.3,
  fibonacciBandUpperFraction: 0.5
});

function bar(openTimeMs, open, high, low, close) {
  return { openTimeMs, open, high, low, close };
}

function trendBars(direction) {
  if (direction === "DOWN") {
    return [
      bar(0, 105, 105.2, 103.8, 104),
      bar(FIVE_MINUTES_MS, 103, 103.2, 101.8, 102),
      bar(2 * FIVE_MINUTES_MS, 101, 101.2, 99.8, 100)
    ];
  }
  return [
    bar(0, 99, 100.2, 98.8, 100),
    bar(FIVE_MINUTES_MS, 101, 102.2, 100.8, 102),
    bar(2 * FIVE_MINUTES_MS, 103, 104.2, 102.8, 104)
  ];
}

function detectPattern(pattern, trend, patternCandles, asOfMs) {
  return detectCandlePatterns({
    candles: [...trendBars(trend), ...patternCandles],
    asOfMs,
    rules: TEST_PATTERN_RULES
  });
}

function hasPattern(result, pattern) {
  return result.status === "READY" && result.observations.some((observation) => observation.pattern === pattern);
}

const patternCases = [
  {
    pattern: "HAMMER",
    positiveTrend: "DOWN",
    wrongTrend: "UP",
    positive: [bar(3 * FIVE_MINUTES_MS, 100.4, 100.75, 99.3, 100.7)],
    nearMiss: [bar(3 * FIVE_MINUTES_MS, 100.4, 100.75, 100.15, 100.7)]
  },
  {
    pattern: "HANGING_MAN",
    positiveTrend: "UP",
    wrongTrend: "DOWN",
    positive: [bar(3 * FIVE_MINUTES_MS, 104.4, 104.75, 103.3, 104.7)],
    nearMiss: [bar(3 * FIVE_MINUTES_MS, 104.4, 104.75, 104.15, 104.7)]
  },
  {
    pattern: "GRAVESTONE_DOJI",
    positiveTrend: "UP",
    wrongTrend: "DOWN",
    positive: [bar(3 * FIVE_MINUTES_MS, 105, 106.5, 104.98, 105)],
    nearMiss: [bar(3 * FIVE_MINUTES_MS, 105, 105.55, 104.65, 105)]
  },
  {
    pattern: "BULLISH_ENGULFING",
    positiveTrend: "DOWN",
    wrongTrend: "UP",
    positive: [
      bar(3 * FIVE_MINUTES_MS, 100, 100.2, 98.8, 99),
      bar(4 * FIVE_MINUTES_MS, 98.8, 100.4, 98.7, 100.3)
    ],
    nearMiss: [
      bar(3 * FIVE_MINUTES_MS, 100, 100.2, 98.8, 99),
      bar(4 * FIVE_MINUTES_MS, 98.8, 100.1, 98.7, 99.9)
    ]
  },
  {
    pattern: "BEARISH_ENGULFING",
    positiveTrend: "UP",
    wrongTrend: "DOWN",
    positive: [
      bar(3 * FIVE_MINUTES_MS, 99, 100.2, 98.8, 100),
      bar(4 * FIVE_MINUTES_MS, 100.2, 100.3, 98.6, 98.7)
    ],
    nearMiss: [
      bar(3 * FIVE_MINUTES_MS, 99, 100.2, 98.8, 100),
      bar(4 * FIVE_MINUTES_MS, 100.1, 100.3, 98.6, 99.1)
    ]
  },
  {
    pattern: "MORNING_STAR",
    positiveTrend: "DOWN",
    wrongTrend: "UP",
    positive: [
      bar(3 * FIVE_MINUTES_MS, 100, 100.2, 97.8, 98),
      bar(4 * FIVE_MINUTES_MS, 97.9, 98.4, 97.5, 98),
      bar(5 * FIVE_MINUTES_MS, 98, 99.3, 97.9, 99.2)
    ],
    nearMiss: [
      bar(3 * FIVE_MINUTES_MS, 100, 100.2, 97.8, 98),
      bar(4 * FIVE_MINUTES_MS, 97.9, 98.4, 97.5, 98),
      bar(5 * FIVE_MINUTES_MS, 98, 99.1, 97.9, 98.9)
    ]
  },
  {
    pattern: "EVENING_STAR",
    positiveTrend: "UP",
    wrongTrend: "DOWN",
    positive: [
      bar(3 * FIVE_MINUTES_MS, 98, 100.2, 97.8, 100),
      bar(4 * FIVE_MINUTES_MS, 100.1, 100.5, 99.7, 100.2),
      bar(5 * FIVE_MINUTES_MS, 100, 100.1, 98.7, 98.8)
    ],
    nearMiss: [
      bar(3 * FIVE_MINUTES_MS, 98, 100.2, 97.8, 100),
      bar(4 * FIVE_MINUTES_MS, 100.1, 100.5, 99.7, 100.2),
      bar(5 * FIVE_MINUTES_MS, 100, 100.1, 99.1, 99.1)
    ]
  }
];

for (const scenario of patternCases) {
  test(`${scenario.pattern}: synthetic positive, near-miss, and negative cases`, () => {
    const positiveBars = [...trendBars(scenario.positiveTrend), ...scenario.positive];
    const closeTime = positiveBars.at(-1).openTimeMs + FIVE_MINUTES_MS;
    const positiveResult = detectPattern(scenario.pattern, scenario.positiveTrend, scenario.positive, closeTime);
    assert.equal(hasPattern(positiveResult, scenario.pattern), true);
    const observation = positiveResult.observations.find((item) => item.pattern === scenario.pattern);
    assert.equal(observation.availableAtMs, closeTime);
    assert.equal(observation.entryNotBeforeMs, closeTime);
    assert.equal(observation.executionModel, "UNSUPPORTED");
    assert.equal(positiveResult.ruleProvenance, "CALLER_SUPPLIED_UNVERIFIED");

    const nearMissBars = [...trendBars(scenario.positiveTrend), ...scenario.nearMiss];
    const nearMissAsOf = nearMissBars.at(-1).openTimeMs + FIVE_MINUTES_MS;
    assert.equal(hasPattern(detectPattern(scenario.pattern, scenario.positiveTrend, scenario.nearMiss, nearMissAsOf), scenario.pattern), false);

    const negativeBars = [...trendBars(scenario.wrongTrend), ...scenario.positive];
    const negativeAsOf = negativeBars.at(-1).openTimeMs + FIVE_MINUTES_MS;
    assert.equal(hasPattern(detectPattern(scenario.pattern, scenario.wrongTrend, scenario.positive, negativeAsOf), scenario.pattern), false);
  });
}

test("candle-pattern rules fail closed when missing, incomplete, or malformed", () => {
  const candles = [...trendBars("DOWN"), bar(3 * FIVE_MINUTES_MS, 100, 101, 99, 100.5)];
  const asOfMs = candles.at(-1).openTimeMs + FIVE_MINUTES_MS;
  const unconfigured = detectCandlePatterns({ candles, asOfMs });
  assert.equal(unconfigured.status, "UNCONFIGURED");
  assert.deepEqual(unconfigured.observations, []);

  const incomplete = detectCandlePatterns({ candles, asOfMs, rules: { ruleVersion: "TEST_ONLY" } });
  assert.equal(incomplete.status, "UNCONFIGURED");
  assert.ok(incomplete.missingRuleFields.length > 0);

  const invalid = detectCandlePatterns({
    candles,
    asOfMs,
    rules: { ...TEST_PATTERN_RULES, hammerLowerShadowToBodyMin: 0 }
  });
  assert.equal(invalid.status, "INVALID_RULE_CONFIG");
  assert.deepEqual(invalid.observations, []);
});

test("candle patterns are prefix invariant and ignore shuffled or malformed future bars", () => {
  const prefix = [...trendBars("DOWN"), ...patternCases.find((item) => item.pattern === "HAMMER").positive];
  const asOfMs = prefix.at(-1).openTimeMs + FIVE_MINUTES_MS;
  const expected = detectCandlePatterns({ candles: prefix, asOfMs, rules: TEST_PATTERN_RULES });
  const future = [
    bar(asOfMs, 100, 101, 99, 100),
    { openTimeMs: asOfMs + FIVE_MINUTES_MS, open: 10, high: -1, low: 0, close: -2 },
    bar(asOfMs + 2 * FIVE_MINUTES_MS, 500, 800, 100, 700)
  ].reverse();
  const extended = detectCandlePatterns({ candles: [...prefix, ...future], asOfMs, rules: TEST_PATTERN_RULES });
  assert.deepEqual(extended, expected);
  assert.equal(detectCandlePatterns({ candles: prefix, asOfMs: asOfMs - 1, rules: TEST_PATTERN_RULES }).observations.length, 0);
});

test("invalid closed candles and overlapping bars do not produce observations", () => {
  const asOfMs = 4 * FIVE_MINUTES_MS;
  const invalidOhlc = detectCandlePatterns({
    candles: [bar(0, 100, 99, 98, 100)],
    asOfMs,
    rules: TEST_PATTERN_RULES
  });
  assert.equal(invalidOhlc.status, "INVALID_INPUT");
  assert.equal(invalidOhlc.reason, "INCONSISTENT_OHLC");

  const overlapping = detectCandlePatterns({
    candles: [
      bar(0, 100, 101, 99, 100),
      bar(0, 100, 101, 99, 100)
    ],
    asOfMs,
    rules: TEST_PATTERN_RULES
  });
  assert.equal(overlapping.status, "INVALID_INPUT");
  assert.equal(overlapping.reason, "DUPLICATE_OR_OVERLAPPING_CANDLES");
});

test("5m and 1h candles must begin on their declared interval boundary", () => {
  const fiveMinuteMisaligned = detectCandlePatterns({
    candles: [bar(1, 100, 101, 99, 100)],
    asOfMs: FIVE_MINUTES_MS + 1,
    rules: TEST_PATTERN_RULES
  });
  assert.equal(fiveMinuteMisaligned.status, "INVALID_INPUT");
  assert.equal(fiveMinuteMisaligned.reason, "INVALID_CANDLE_TIME");

  const hourlyMisaligned = detectCrtRangeEvents({
    hourlyCandles: [bar(1, 105, 110, 100, 105)],
    fiveMinuteCandles: crtFiveMinuteBars(),
    asOfMs: 2 * ONE_HOUR_MS,
    rules: TEST_CRT_RULES
  });
  assert.equal(hourlyMisaligned.status, "INVALID_INPUT");
  assert.equal(hourlyMisaligned.reason, "HOURLY_INVALID_CANDLE_TIME");

  const fiveMinuteCrtMisaligned = detectCrtRangeEvents({
    hourlyCandles: [bar(0, 105, 110, 100, 105)],
    fiveMinuteCandles: [bar(ONE_HOUR_MS + 1, 102, 104, 101, 103)],
    asOfMs: 2 * ONE_HOUR_MS,
    rules: TEST_CRT_RULES
  });
  assert.equal(fiveMinuteCrtMisaligned.status, "INVALID_INPUT");
  assert.equal(fiveMinuteCrtMisaligned.reason, "FIVE_MINUTE_INVALID_CANDLE_TIME");
});

function crtFiveMinuteBars({ secondSwingLow = 100, finalLow = 99.5, finalClose = 104, finalHigh = 105 } = {}) {
  const firstBarOpen = ONE_HOUR_MS;
  return [
    bar(firstBarOpen, 102, 104, 101, 103),
    bar(firstBarOpen + FIVE_MINUTES_MS, 101, 103, 99, 102),
    bar(firstBarOpen + 2 * FIVE_MINUTES_MS, 101, 103, 100, 102),
    bar(firstBarOpen + 3 * FIVE_MINUTES_MS, 102, 104, 101, 103),
    bar(firstBarOpen + 4 * FIVE_MINUTES_MS, 101, 103, secondSwingLow, 102),
    bar(firstBarOpen + 5 * FIVE_MINUTES_MS, 102, 104, 101, 103),
    bar(firstBarOpen + 6 * FIVE_MINUTES_MS, 104, 106, 102, 105),
    bar(firstBarOpen + 7 * FIVE_MINUTES_MS, 103, finalHigh, finalLow, finalClose)
  ];
}

function runCrt({ fiveMinuteCandles = crtFiveMinuteBars(), hourlyCandles, asOfMs, rules = TEST_CRT_RULES } = {}) {
  return detectCrtRangeEvents({
    hourlyCandles: hourlyCandles ?? [bar(0, 105, 110, 100, 105)],
    fiveMinuteCandles,
    asOfMs: asOfMs ?? 2 * ONE_HOUR_MS,
    rules
  });
}

test("CRT lower sweep and return use a closed prior hour, confirmed higher lows, and a declared Fib band", () => {
  const result = runCrt();
  assert.equal(result.status, "READY");
  const event = result.events.find((item) => item.signalOpenTimeMs === ONE_HOUR_MS + 7 * FIVE_MINUTES_MS);
  assert.ok(event);
  assert.equal(event.eventType, "LOWER_SWEEP_RETURN");
  assert.equal(event.referenceCloseTimeMs, ONE_HOUR_MS);
  assert.equal(event.higherLowFilter.passed, true);
  assert.equal(event.fibonacciFilter.passed, true);
  assert.equal(event.filtersPassed, true);
  assert.equal(event.entryNotBeforeMs, event.signalCloseTimeMs);
  assert.equal(event.entryBoundary, "NEXT_BAR_OPEN_ONLY");
  assert.equal(event.executionModel, "UNSUPPORTED");
  assert.equal("entryPrice" in event, false);
  assert.equal(event.tradeAuthority, "NONE");
});

test("CRT cannot use a 1h candle until the full 5m signal bar starts after its close", () => {
  const formingHour = bar(ONE_HOUR_MS, 105, 111, 98, 105);
  const beforeClose = runCrt({
    hourlyCandles: [bar(0, 105, 110, 100, 105)],
    fiveMinuteCandles: [bar(ONE_HOUR_MS - FIVE_MINUTES_MS, 102, 111, 99, 104)],
    asOfMs: ONE_HOUR_MS
  });
  assert.deepEqual(beforeClose.events, []);

  const afterClose = runCrt({
    hourlyCandles: [bar(0, 105, 110, 100, 105), formingHour],
    fiveMinuteCandles: [bar(ONE_HOUR_MS, 102, 105, 99, 104)],
    asOfMs: ONE_HOUR_MS + FIVE_MINUTES_MS
  });
  const event = afterClose.events[0];
  assert.ok(event);
  assert.equal(event.referenceCloseTimeMs, ONE_HOUR_MS);
  assert.equal(event.referenceOpenTimeMs, 0);
});

test("CRT upper and ambiguous sweeps are observations only and never short candidates", () => {
  const upper = runCrt({
    fiveMinuteCandles: crtFiveMinuteBars({ finalLow: 102, finalHigh: 111 }),
    asOfMs: 2 * ONE_HOUR_MS
  });
  const upperEvent = upper.events.find((item) => item.eventType === "UPPER_SWEEP_RETURN_OBSERVATION");
  assert.ok(upperEvent);
  assert.equal(upper.shortSignalSupported, false);
  assert.equal(upperEvent.side, "UPPER_BOUNDARY");
  assert.equal(upperEvent.filtersPassed, false);

  const ambiguous = runCrt({
    fiveMinuteCandles: crtFiveMinuteBars({ finalLow: 99, finalHigh: 111 }),
    asOfMs: 2 * ONE_HOUR_MS
  });
  const ambiguousEvent = ambiguous.events.find((item) => item.eventType === "BOTH_BOUNDARIES_SWEPT_AMBIGUOUS");
  assert.ok(ambiguousEvent);
  assert.equal(ambiguousEvent.side, "AMBIGUOUS");
  assert.equal(ambiguousEvent.filtersPassed, false);
});

test("CRT missing higher-low structure, failed Fib band, and no-return sweeps cannot pass filters", () => {
  const lowerLow = runCrt({ fiveMinuteCandles: crtFiveMinuteBars({ secondSwingLow: 98 }) });
  const lowerLowEvent = lowerLow.events.find((item) => item.signalOpenTimeMs === ONE_HOUR_MS + 7 * FIVE_MINUTES_MS);
  assert.ok(lowerLowEvent);
  assert.equal(lowerLowEvent.higherLowFilter.passed, false);
  assert.equal(lowerLowEvent.filtersPassed, false);

  const outsideFib = runCrt({ fiveMinuteCandles: crtFiveMinuteBars({ finalClose: 109, finalHigh: 109.5 }) });
  const outsideFibEvent = outsideFib.events.find((item) => item.signalOpenTimeMs === ONE_HOUR_MS + 7 * FIVE_MINUTES_MS);
  assert.ok(outsideFibEvent);
  assert.equal(outsideFibEvent.fibonacciFilter.passed, false);
  assert.equal(outsideFibEvent.filtersPassed, false);

  const noReturn = runCrt({ fiveMinuteCandles: crtFiveMinuteBars({ finalLow: 98.5, finalClose: 99 }) });
  const noReturnEvent = noReturn.events.find((item) => item.signalOpenTimeMs === ONE_HOUR_MS + 7 * FIVE_MINUTES_MS);
  assert.ok(noReturnEvent);
  assert.equal(noReturnEvent.eventType, "LOWER_SWEEP_NO_RETURN");
  assert.equal(noReturnEvent.filtersPassed, false);
});

test("CRT rules fail closed when missing, incomplete, or malformed", () => {
  const base = {
    hourlyCandles: [bar(0, 105, 110, 100, 105)],
    fiveMinuteCandles: crtFiveMinuteBars(),
    asOfMs: 2 * ONE_HOUR_MS
  };
  assert.equal(detectCrtRangeEvents(base).status, "UNCONFIGURED");
  assert.equal(detectCrtRangeEvents({ ...base, rules: { ruleVersion: "TEST_ONLY" } }).status, "UNCONFIGURED");
  assert.equal(detectCrtRangeEvents({
    ...base,
    rules: { ...TEST_CRT_RULES, fibonacciBandLowerFraction: 0.8, fibonacciBandUpperFraction: 0.2 }
  }).status, "INVALID_RULE_CONFIG");
});

test("CRT is prefix invariant when future bars are reordered and prices are changed", () => {
  const hourlyCandles = [bar(0, 105, 110, 100, 105)];
  const prefixFiveMinuteCandles = crtFiveMinuteBars();
  const asOfMs = prefixFiveMinuteCandles.at(-1).openTimeMs + FIVE_MINUTES_MS;
  const expected = detectCrtRangeEvents({
    hourlyCandles,
    fiveMinuteCandles: prefixFiveMinuteCandles,
    asOfMs,
    rules: TEST_CRT_RULES
  });
  const futureHour = bar(ONE_HOUR_MS, 105, 110, 100, 105);
  const futureFiveMinuteCandles = [
    bar(asOfMs, 104, 200, 50, 150),
    bar(asOfMs + FIVE_MINUTES_MS, 10, 12, 8, 11)
  ].reverse();
  const extended = detectCrtRangeEvents({
    hourlyCandles: [...hourlyCandles, futureHour],
    fiveMinuteCandles: [...prefixFiveMinuteCandles, ...futureFiveMinuteCandles],
    asOfMs,
    rules: TEST_CRT_RULES
  });
  assert.deepEqual(extended, expected);
});
