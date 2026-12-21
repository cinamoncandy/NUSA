"use strict";

// Pure, research-only detectors. Rule values are mandatory caller input because
// no H-CRT/H-CANDLE numeric rules have been preregistered. This module is not
// imported by product, execution, risk, deployment, or release paths.

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const DETECTOR_VERSION = "PRICE_ACTION_DETECTORS_X2_V1";

const CANDLE_PATTERN_RULE_FIELDS = Object.freeze([
  "dojiBodyToRangeMax",
  "gravestoneLowerShadowToRangeMax",
  "gravestoneUpperShadowToRangeMin",
  "hammerBodyToRangeMax",
  "hammerLowerShadowToBodyMin",
  "hammerUpperShadowToBodyMax",
  "engulfingBodyExpansionMin",
  "starFirstBodyToRangeMin",
  "starMiddleBodyToRangeMax",
  "starConfirmationBodyFraction",
  "trendLookbackCandles",
  "trendMinimumReturnFraction"
]);

const CRT_RULE_FIELDS = Object.freeze([
  "swingConfirmationLagBars",
  "minimumHigherLowFraction",
  "fibonacciBandLowerFraction",
  "fibonacciBandUpperFraction"
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finiteInRange(value, minimum, maximum) {
  return Number.isFinite(value) && value >= minimum && value <= maximum;
}

function validateRuleSet(ruleSet, requiredFields, validators) {
  if (!isRecord(ruleSet)) {
    return { status: "UNCONFIGURED", missing: ["ruleVersion", ...requiredFields] };
  }

  const expected = new Set(["ruleVersion", ...requiredFields]);
  const missing = [...expected].filter((key) => !Object.hasOwn(ruleSet, key));
  if (missing.length > 0) return { status: "UNCONFIGURED", missing };

  const unexpected = Object.keys(ruleSet).filter((key) => !expected.has(key));
  if (unexpected.length > 0) return { status: "INVALID_RULE_CONFIG", reason: "UNEXPECTED_RULE_FIELDS", unexpected };
  if (typeof ruleSet.ruleVersion !== "string" || ruleSet.ruleVersion.trim().length === 0) {
    return { status: "INVALID_RULE_CONFIG", reason: "INVALID_RULE_VERSION" };
  }

  for (const field of requiredFields) {
    if (!validators[field](ruleSet[field])) {
      return { status: "INVALID_RULE_CONFIG", reason: "INVALID_RULE_VALUE", field };
    }
  }

  return { status: "READY", ruleVersion: ruleSet.ruleVersion };
}

function validatePatternRules(rules) {
  return validateRuleSet(rules, CANDLE_PATTERN_RULE_FIELDS, {
    dojiBodyToRangeMax: (value) => finiteInRange(value, 0, 1),
    gravestoneLowerShadowToRangeMax: (value) => finiteInRange(value, 0, 1),
    gravestoneUpperShadowToRangeMin: (value) => finiteInRange(value, 0, 1),
    hammerBodyToRangeMax: (value) => finiteInRange(value, 0, 1),
    hammerLowerShadowToBodyMin: (value) => Number.isFinite(value) && value > 0,
    hammerUpperShadowToBodyMax: (value) => Number.isFinite(value) && value >= 0,
    engulfingBodyExpansionMin: (value) => Number.isFinite(value) && value >= 1,
    starFirstBodyToRangeMin: (value) => finiteInRange(value, 0, 1),
    starMiddleBodyToRangeMax: (value) => finiteInRange(value, 0, 1),
    starConfirmationBodyFraction: (value) => finiteInRange(value, 0, 1),
    trendLookbackCandles: (value) => Number.isSafeInteger(value) && value >= 2,
    trendMinimumReturnFraction: (value) => finiteInRange(value, 0, 1)
  });
}

function validateCrtRules(rules) {
  const validation = validateRuleSet(rules, CRT_RULE_FIELDS, {
    swingConfirmationLagBars: (value) => Number.isSafeInteger(value) && value >= 1,
    minimumHigherLowFraction: (value) => finiteInRange(value, 0, 1),
    fibonacciBandLowerFraction: (value) => finiteInRange(value, 0, 1),
    fibonacciBandUpperFraction: (value) => finiteInRange(value, 0, 1)
  });
  if (validation.status !== "READY") return validation;
  if (rules.fibonacciBandLowerFraction > rules.fibonacciBandUpperFraction) {
    return { status: "INVALID_RULE_CONFIG", reason: "REVERSED_FIBONACCI_BAND" };
  }
  return validation;
}

function invalidInput(reason) {
  return { status: "INVALID_INPUT", reason };
}

function normalizeClosedCandles(candles, intervalMs, asOfMs) {
  if (!Array.isArray(candles)) return { error: "CANDLES_NOT_ARRAY" };

  const closed = [];
  for (const [inputIndex, candle] of candles.entries()) {
    if (!isRecord(candle) || !Number.isSafeInteger(candle.openTimeMs) || candle.openTimeMs < 0) {
      return { error: "INVALID_CANDLE_TIME", inputIndex };
    }
    const closeTimeMs = candle.openTimeMs + intervalMs;
    if (!Number.isSafeInteger(closeTimeMs) || candle.openTimeMs % intervalMs !== 0) {
      return { error: "INVALID_CANDLE_TIME", inputIndex };
    }

    // Filter by theoretical interval close before reading OHLC. A forming or
    // future candle cannot change a result at this cutoff, even if its prices
    // are later corrected or malformed.
    if (closeTimeMs > asOfMs) continue;

    const prices = [candle.open, candle.high, candle.low, candle.close];
    if (!prices.every((price) => Number.isFinite(price) && price > 0)) {
      return { error: "INVALID_OHLC", inputIndex };
    }
    if (candle.high < Math.max(candle.open, candle.close, candle.low)
      || candle.low > Math.min(candle.open, candle.close, candle.high)) {
      return { error: "INCONSISTENT_OHLC", inputIndex };
    }

    closed.push({
      openTimeMs: candle.openTimeMs,
      closeTimeMs,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      inputIndex
    });
  }

  closed.sort((left, right) => left.openTimeMs - right.openTimeMs);
  for (let index = 1; index < closed.length; index += 1) {
    if (closed[index].openTimeMs < closed[index - 1].closeTimeMs) {
      return { error: "DUPLICATE_OR_OVERLAPPING_CANDLES", inputIndex: closed[index].inputIndex };
    }
  }
  return { candles: closed };
}

function candleShape(candle) {
  const body = Math.abs(candle.close - candle.open);
  const range = candle.high - candle.low;
  return {
    body,
    range,
    upperShadow: candle.high - Math.max(candle.open, candle.close),
    lowerShadow: Math.min(candle.open, candle.close) - candle.low,
    isBullish: candle.close > candle.open,
    isBearish: candle.close < candle.open
  };
}

function isContiguous(candles, startIndex, endIndex, intervalMs) {
  for (let index = startIndex + 1; index <= endIndex; index += 1) {
    if (candles[index].openTimeMs !== candles[index - 1].closeTimeMs
      || candles[index - 1].closeTimeMs - candles[index - 1].openTimeMs !== intervalMs) return false;
  }
  return true;
}

function priorTrend(candles, beforeIndex, lookbackCandles, minimumReturnFraction, intervalMs) {
  const startIndex = beforeIndex - lookbackCandles;
  const endIndex = beforeIndex - 1;
  if (startIndex < 0 || endIndex < startIndex) return null;
  if (!isContiguous(candles, startIndex, endIndex, intervalMs)) return null;

  const firstClose = candles[startIndex].close;
  const lastClose = candles[endIndex].close;
  const change = lastClose / firstClose - 1;
  if (change > 0 && change >= minimumReturnFraction) return "UP";
  if (change < 0 && change <= -minimumReturnFraction) return "DOWN";
  return "FLAT_OR_UNCONFIRMED";
}

function makePatternObservation(pattern, polarity, candles, startIndex, endIndex, intervalMs) {
  const finalCandle = candles[endIndex];
  return {
    pattern,
    polarity,
    startTimeMs: candles[startIndex].openTimeMs,
    closeTimeMs: finalCandle.closeTimeMs,
    availableAtMs: finalCandle.closeTimeMs,
    entryNotBeforeMs: finalCandle.closeTimeMs,
    entryBoundary: "NEXT_BAR_OPEN_ONLY",
    executionModel: "UNSUPPORTED",
    intervalMs,
    researchOnly: true,
    tradeAuthority: "NONE"
  };
}

function detectCandlePatterns({ candles, asOfMs, rules } = {}) {
  const ruleCheck = validatePatternRules(rules);
  if (ruleCheck.status !== "READY") {
    return {
      status: ruleCheck.status,
      reason: ruleCheck.reason,
      missingRuleFields: ruleCheck.missing,
      unexpectedRuleFields: ruleCheck.unexpected,
      researchOnly: true,
      tradeAuthority: "NONE",
      observations: []
    };
  }
  if (!Number.isSafeInteger(asOfMs) || asOfMs < 0) return invalidInput("INVALID_AS_OF_TIME");

  const normalized = normalizeClosedCandles(candles, FIVE_MINUTES_MS, asOfMs);
  if (normalized.error) return invalidInput(normalized.error);
  const closed = normalized.candles;
  const observations = [];
  const trendAt = (index) => priorTrend(
    closed,
    index,
    rules.trendLookbackCandles,
    rules.trendMinimumReturnFraction,
    FIVE_MINUTES_MS
  );

  for (let index = 0; index < closed.length; index += 1) {
    const current = closed[index];
    const shape = candleShape(current);
    const trend = trendAt(index);

    if (shape.range > 0 && shape.body > 0
      && shape.body / shape.range <= rules.hammerBodyToRangeMax
      && shape.lowerShadow / shape.body >= rules.hammerLowerShadowToBodyMin
      && shape.upperShadow / shape.body <= rules.hammerUpperShadowToBodyMax) {
      if (trend === "DOWN") observations.push(makePatternObservation("HAMMER", "BULLISH", closed, index, index, FIVE_MINUTES_MS));
      if (trend === "UP") observations.push(makePatternObservation("HANGING_MAN", "BEARISH", closed, index, index, FIVE_MINUTES_MS));
    }

    if (shape.range > 0
      && shape.body / shape.range <= rules.dojiBodyToRangeMax
      && shape.lowerShadow / shape.range <= rules.gravestoneLowerShadowToRangeMax
      && shape.upperShadow / shape.range >= rules.gravestoneUpperShadowToRangeMin
      && trend === "UP") {
      observations.push(makePatternObservation("GRAVESTONE_DOJI", "BEARISH", closed, index, index, FIVE_MINUTES_MS));
    }

    if (index >= 1 && isContiguous(closed, index - 1, index, FIVE_MINUTES_MS)) {
      const previous = closed[index - 1];
      const previousShape = candleShape(previous);
      if (previousShape.body > 0 && shape.body > 0
        && previousShape.isBearish && shape.isBullish
        && current.open < previous.close && current.close > previous.open
        && shape.body / previousShape.body >= rules.engulfingBodyExpansionMin
        && trendAt(index - 1) === "DOWN") {
        observations.push(makePatternObservation("BULLISH_ENGULFING", "BULLISH", closed, index - 1, index, FIVE_MINUTES_MS));
      }
      if (previousShape.body > 0 && shape.body > 0
        && previousShape.isBullish && shape.isBearish
        && current.open > previous.close && current.close < previous.open
        && shape.body / previousShape.body >= rules.engulfingBodyExpansionMin
        && trendAt(index - 1) === "UP") {
        observations.push(makePatternObservation("BEARISH_ENGULFING", "BEARISH", closed, index - 1, index, FIVE_MINUTES_MS));
      }
    }

    if (index >= 2 && isContiguous(closed, index - 2, index, FIVE_MINUTES_MS)) {
      const first = closed[index - 2];
      const middle = closed[index - 1];
      const firstShape = candleShape(first);
      const middleShape = candleShape(middle);
      const previousTrend = trendAt(index - 2);
      const middleIsSmall = middleShape.range > 0
        && middleShape.body / middleShape.range <= rules.starMiddleBodyToRangeMax;

      if (firstShape.range > 0
        && firstShape.body / firstShape.range >= rules.starFirstBodyToRangeMin
        && firstShape.isBearish && middleIsSmall && shape.isBullish
        && current.close >= first.close + firstShape.body * rules.starConfirmationBodyFraction
        && previousTrend === "DOWN") {
        observations.push(makePatternObservation("MORNING_STAR", "BULLISH", closed, index - 2, index, FIVE_MINUTES_MS));
      }
      if (firstShape.range > 0
        && firstShape.body / firstShape.range >= rules.starFirstBodyToRangeMin
        && firstShape.isBullish && middleIsSmall && shape.isBearish
        && current.close <= first.close - firstShape.body * rules.starConfirmationBodyFraction
        && previousTrend === "UP") {
        observations.push(makePatternObservation("EVENING_STAR", "BEARISH", closed, index - 2, index, FIVE_MINUTES_MS));
      }
    }
  }

  observations.sort((left, right) => left.closeTimeMs - right.closeTimeMs
    || (left.pattern < right.pattern ? -1 : left.pattern > right.pattern ? 1 : 0));
  return {
    status: "READY",
    detectorVersion: DETECTOR_VERSION,
    ruleVersion: ruleCheck.ruleVersion,
    ruleProvenance: "CALLER_SUPPLIED_UNVERIFIED",
    appliedRules: { ...rules },
    asOfMs,
    timeBasis: "THEORETICAL_CANDLE_CLOSE_ONLY",
    strategyEligibility: "NOT_EVALUATED",
    researchOnly: true,
    tradeAuthority: "NONE",
    observations
  };
}

function findConfirmedSwingLows(candles, intervalMs, confirmationLagBars) {
  const swings = [];
  for (let pivotIndex = confirmationLagBars; pivotIndex + confirmationLagBars < candles.length; pivotIndex += 1) {
    const startIndex = pivotIndex - confirmationLagBars;
    const endIndex = pivotIndex + confirmationLagBars;
    if (!isContiguous(candles, startIndex, endIndex, intervalMs)) continue;

    const low = candles[pivotIndex].low;
    const left = candles.slice(startIndex, pivotIndex).map((candle) => candle.low);
    const right = candles.slice(pivotIndex + 1, endIndex + 1).map((candle) => candle.low);
    // Strictly lower than all left bars and no higher than any right bar makes
    // equal-low plateaus deterministic: the first tied low is retained.
    if (left.every((value) => low < value) && right.every((value) => low <= value)) {
      swings.push({
        openTimeMs: candles[pivotIndex].openTimeMs,
        confirmedAtMs: candles[endIndex].closeTimeMs,
        low
      });
    }
  }
  return swings;
}

function higherLowFilter(structureCandles, rules) {
  const swings = findConfirmedSwingLows(
    structureCandles,
    FIVE_MINUTES_MS,
    rules.swingConfirmationLagBars
  );
  if (swings.length < 2) {
    return { passed: false, reason: "INSUFFICIENT_CONFIRMED_SWING_LOWS", observedSwingCount: swings.length };
  }

  const previous = swings[swings.length - 2];
  const latest = swings[swings.length - 1];
  const requiredLow = previous.low * (1 + rules.minimumHigherLowFraction);
  return {
    passed: latest.low > requiredLow,
    reason: latest.low > requiredLow ? "HIGHER_LOW_CONFIRMED" : "HIGHER_LOW_FILTER_FAILED",
    previousLow: previous.low,
    latestLow: latest.low,
    minimumHigherLowFraction: rules.minimumHigherLowFraction,
    previousConfirmedAtMs: previous.confirmedAtMs,
    latestConfirmedAtMs: latest.confirmedAtMs
  };
}

function latestReferenceBefore(hourly, fiveMinuteOpenMs) {
  let selected = null;
  for (const candle of hourly) {
    if (candle.closeTimeMs <= fiveMinuteOpenMs) selected = candle;
    else break;
  }
  if (!selected || fiveMinuteOpenMs - selected.closeTimeMs >= ONE_HOUR_MS) return null;
  return selected;
}

function detectCrtRangeEvents({ hourlyCandles, fiveMinuteCandles, asOfMs, rules } = {}) {
  const ruleCheck = validateCrtRules(rules);
  if (ruleCheck.status !== "READY") {
    return {
      status: ruleCheck.status,
      reason: ruleCheck.reason,
      missingRuleFields: ruleCheck.missing,
      unexpectedRuleFields: ruleCheck.unexpected,
      researchOnly: true,
      tradeAuthority: "NONE",
      events: []
    };
  }
  if (!Number.isSafeInteger(asOfMs) || asOfMs < 0) return invalidInput("INVALID_AS_OF_TIME");

  const hourlyResult = normalizeClosedCandles(hourlyCandles, ONE_HOUR_MS, asOfMs);
  if (hourlyResult.error) return invalidInput(`HOURLY_${hourlyResult.error}`);
  const fiveMinuteResult = normalizeClosedCandles(fiveMinuteCandles, FIVE_MINUTES_MS, asOfMs);
  if (fiveMinuteResult.error) return invalidInput(`FIVE_MINUTE_${fiveMinuteResult.error}`);
  const hourly = hourlyResult.candles;
  const fiveMinute = fiveMinuteResult.candles;
  const events = [];

  for (let index = 0; index < fiveMinute.length; index += 1) {
    const candle = fiveMinute[index];
    const reference = latestReferenceBefore(hourly, candle.openTimeMs);
    if (!reference || reference.high <= reference.low) continue;

    const sweptLower = candle.low < reference.low;
    const sweptUpper = candle.high > reference.high;
    if (!sweptLower && !sweptUpper) continue;
    const closedInside = candle.close > reference.low && candle.close < reference.high;
    const ambiguous = sweptLower && sweptUpper;
    let eventType;
    if (ambiguous) eventType = "BOTH_BOUNDARIES_SWEPT_AMBIGUOUS";
    else if (sweptLower && closedInside) eventType = "LOWER_SWEEP_RETURN";
    else if (sweptLower) eventType = "LOWER_SWEEP_NO_RETURN";
    else if (sweptUpper && closedInside) eventType = "UPPER_SWEEP_RETURN_OBSERVATION";
    else eventType = "UPPER_SWEEP_NO_RETURN_OBSERVATION";

    const lowerReturn = eventType === "LOWER_SWEEP_RETURN";
    const structureCandles = fiveMinute.filter((past) => past.closeTimeMs <= candle.openTimeMs);
    const structure = lowerReturn ? higherLowFilter(structureCandles, rules) : null;
    const fibFraction = (candle.close - reference.low) / (reference.high - reference.low);
    const fibonacciPassed = lowerReturn
      && fibFraction >= rules.fibonacciBandLowerFraction
      && fibFraction <= rules.fibonacciBandUpperFraction;

    events.push({
      eventType,
      side: ambiguous ? "AMBIGUOUS" : sweptLower ? "LOWER_BOUNDARY" : "UPPER_BOUNDARY",
      signalOpenTimeMs: candle.openTimeMs,
      signalCloseTimeMs: candle.closeTimeMs,
      availableAtMs: candle.closeTimeMs,
      referenceOpenTimeMs: reference.openTimeMs,
      referenceCloseTimeMs: reference.closeTimeMs,
      referenceHigh: reference.high,
      referenceLow: reference.low,
      higherLowFilter: structure,
      fibonacciFilter: {
        passed: fibonacciPassed,
        reason: lowerReturn ? (fibonacciPassed ? "INSIDE_DECLARED_BAND" : "OUTSIDE_DECLARED_BAND") : "NOT_APPLICABLE",
        closeFractionOfReferenceRange: fibFraction,
        lowerFraction: rules.fibonacciBandLowerFraction,
        upperFraction: rules.fibonacciBandUpperFraction
      },
      filtersPassed: lowerReturn && structure.passed && fibonacciPassed,
      entryNotBeforeMs: candle.closeTimeMs,
      entryBoundary: "NEXT_BAR_OPEN_ONLY",
      executionModel: "UNSUPPORTED",
      researchOnly: true,
      tradeAuthority: "NONE"
    });
  }

  return {
    status: "READY",
    detectorVersion: DETECTOR_VERSION,
    ruleVersion: ruleCheck.ruleVersion,
    ruleProvenance: "CALLER_SUPPLIED_UNVERIFIED",
    appliedRules: { ...rules },
    asOfMs,
    timeBasis: "THEORETICAL_CANDLE_CLOSE_ONLY",
    shortSignalSupported: false,
    strategyEligibility: "NOT_EVALUATED",
    researchOnly: true,
    tradeAuthority: "NONE",
    events
  };
}

module.exports = {
  CANDLE_PATTERN_RULE_FIELDS,
  CRT_RULE_FIELDS,
  DETECTOR_VERSION,
  FIVE_MINUTES_MS,
  ONE_HOUR_MS,
  detectCandlePatterns,
  detectCrtRangeEvents
};
