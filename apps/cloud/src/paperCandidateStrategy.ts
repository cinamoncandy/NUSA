import type { PaperCandidateStrategySpec } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import type { PaperCandidateStrategyDecision } from "./cioDecisionEngine";
import type { IntelligenceObservation } from "./marketIntelligenceFusion";
import { automaticPaperConfidenceAllowsAction } from "./automaticPaperExecutionPolicy";

const SMA_FAMILY = "sma-crossover";
const RSI_FAMILY = "rsi-mean-reversion";
const DONCHIAN_FAMILY = "donchian-breakout";
const SURGE_PULLBACK_FAMILY = "surge-pullback-buy";

export type SurgePullbackPositionContext =
  | Readonly<{ status: "FLAT" }>
  | Readonly<{ status: "OPEN"; fillPrice: number; fillAt: number; pullbackCloses: readonly (readonly [number, number])[] }>;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

function finitePositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseSmaParameters(spec: PaperCandidateStrategySpec): { shortPeriod: number; longPeriod: number } {
  const parameters = spec.parameters;
  const shortPeriod = parameters.shortPeriod;
  const longPeriod = parameters.longPeriod;
  if (!finitePositiveInteger(shortPeriod) || !finitePositiveInteger(longPeriod) || shortPeriod >= longPeriod || longPeriod > 500) {
    throw new Error("PAPER SMA candidate parameters are invalid");
  }
  return { shortPeriod, longPeriod };
}

function parseDonchianParameters(spec: PaperCandidateStrategySpec): { channelPeriod: number } {
  const channelPeriod = spec.parameters.channelPeriod;
  if (!finitePositiveInteger(channelPeriod) || channelPeriod < 2 || channelPeriod > 500) {
    throw new Error("PAPER Donchian candidate parameters are invalid");
  }
  return { channelPeriod };
}

function parseRsiParameters(spec: PaperCandidateStrategySpec): { period: number; oversold: number; overbought: number } {
  const parameters = spec.parameters;
  const period = parameters.period;
  const oversold = parameters.oversold;
  const overbought = parameters.overbought;
  if (
    !finitePositiveInteger(period) || period < 2 || period > 500
    || typeof oversold !== "number" || !Number.isFinite(oversold)
    || typeof overbought !== "number" || !Number.isFinite(overbought)
    || !(oversold > 0 && oversold < overbought && overbought < 100)
  ) {
    throw new Error("PAPER RSI candidate parameters are invalid");
  }
  return { period, oversold, overbought };
}

function canonicalPrices(
  observations: readonly IntelligenceObservation[],
  now: number,
  market?: string,
): readonly (readonly [number, number])[] {
  const points = observations
    .filter((item) => market == null || item.market?.trim().toUpperCase() === market.trim().toUpperCase())
    .filter((item) => item.source === "CHART" && item.price !== undefined && Number.isFinite(item.price) && item.price > 0 && item.observedAt <= now)
    .sort((left, right) => left.observedAt - right.observedAt || left.id.localeCompare(right.id));
  const unique = new Map<number, number>();
  for (const point of points) unique.set(point.observedAt, point.price!);
  return Object.freeze([...unique.entries()].sort(([left], [right]) => left - right));
}

function rsi(closes: readonly number[], period: number): number | undefined {
  if (closes.length < period + 1) return undefined;
  let gain = 0;
  let loss = 0;
  for (let index = 1; index <= period; index += 1) {
    const change = closes[index]! - closes[index - 1]!;
    if (change > 0) gain += change;
    else loss -= change;
  }
  gain /= period;
  loss /= period;
  for (let index = period + 1; index < closes.length; index += 1) {
    const change = closes[index]! - closes[index - 1]!;
    gain = (gain * (period - 1) + Math.max(0, change)) / period;
    loss = (loss * (period - 1) + Math.max(0, -change)) / period;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

function evaluateSma(
  spec: PaperCandidateStrategySpec,
  prices: readonly (readonly [number, number])[],
  now: number,
): PaperCandidateStrategyDecision {
  const { shortPeriod, longPeriod } = parseSmaParameters(spec);
  if (prices.length < longPeriod) {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: prices.at(-1)?.[0] ?? now, reason: `INSUFFICIENT_SMA_OBSERVATIONS:${prices.length}/${longPeriod}` });
  }
  const recent = prices.slice(-longPeriod);
  const short = recent.slice(-shortPeriod).reduce((sum, [, price]) => sum + price, 0) / shortPeriod;
  const long = recent.reduce((sum, [, price]) => sum + price, 0) / longPeriod;
  const score = round4(clamp((short - long) / Math.max(long, Number.EPSILON) * 100, -1, 1));
  const confidence = round4(clamp(prices.length / (longPeriod * 2), 0, 1));
  const observedAt = recent.at(-1)![0];
  const action = !automaticPaperConfidenceAllowsAction(confidence) ? "WAIT" : score > 0 ? "BUY" : score < 0 ? "SELL" : "HOLD";
  return Object.freeze({ action, score, confidence, observedAt, reason: `SMA_CROSSOVER:${shortPeriod}/${longPeriod}:short=${round4(short)}:long=${round4(long)}` });
}

function donchianPosition(closes: readonly number[], channelPeriod: number): { position: -1 | 0 | 1; highest: number; lowest: number } | undefined {
  if (closes.length < channelPeriod + 1) return undefined;
  const current = closes.at(-1)!;
  const channel = closes.slice(-(channelPeriod + 1), -1);
  const highest = Math.max(...channel);
  const lowest = Math.min(...channel);
  const position: -1 | 0 | 1 = current > highest ? 1 : current < lowest ? -1 : 0;
  return { position, highest, lowest };
}

function evaluateDonchian(
  spec: PaperCandidateStrategySpec,
  prices: readonly (readonly [number, number])[],
  now: number,
): PaperCandidateStrategyDecision {
  const { channelPeriod } = parseDonchianParameters(spec);
  const closes = prices.map(([, price]) => price);
  const current = donchianPosition(closes, channelPeriod);
  if (current === undefined) {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: prices.at(-1)?.[0] ?? now, reason: `INSUFFICIENT_DONCHIAN_OBSERVATIONS:${prices.length}/${channelPeriod + 1}` });
  }
  const observedAt = prices.at(-1)?.[0] ?? now;
  const prior = donchianPosition(closes.slice(0, -1), channelPeriod);
  if (prior === undefined) {
    return Object.freeze({ action: "HOLD", score: 0, confidence: 0, observedAt, reason: `DONCHIAN_BREAKOUT:${channelPeriod}:baseline=${current.position}:high=${round4(current.highest)}:low=${round4(current.lowest)}` });
  }
  const range = current.highest - current.lowest;
  const latest = closes.at(-1)!;
  const confidence = round4(range > 0 ? clamp(Math.abs(latest - (current.highest + current.lowest) / 2) / range, 0, 1) : 0);
  let action: PaperCandidateStrategyDecision["action"] = "HOLD";
  if (prior.position <= 0 && current.position === 1) action = "BUY";
  else if (prior.position >= 0 && current.position === -1) action = "SELL";
  if ((action === "BUY" || action === "SELL") && !automaticPaperConfidenceAllowsAction(confidence)) action = "WAIT";
  const score = action === "BUY" ? confidence : action === "SELL" ? -confidence : 0;
  return Object.freeze({
    action, score, confidence, observedAt,
    reason: `DONCHIAN_BREAKOUT:${channelPeriod}:prior=${prior.position}:current=${current.position}:high=${round4(current.highest)}:low=${round4(current.lowest)}`,
  });
}

function evaluateRsi(
  spec: PaperCandidateStrategySpec,
  prices: readonly (readonly [number, number])[],
  now: number,
): PaperCandidateStrategyDecision {
  const { period, oversold, overbought } = parseRsiParameters(spec);
  const closes = prices.map(([, price]) => price);
  const current = rsi(closes, period);
  if (current === undefined) {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: prices.at(-1)?.[0] ?? now, reason: `INSUFFICIENT_RSI_OBSERVATIONS:${prices.length}/${period + 1}` });
  }
  const prior = rsi(closes.slice(0, -1), period);
  const observedAt = prices.at(-1)?.[0] ?? now;
  if (prior === undefined) {
    return Object.freeze({ action: "HOLD", score: 0, confidence: 0, observedAt, reason: `RSI_MEAN_REVERSION:${period}:${round4(oversold)}/${round4(overbought)}:baseline=${round4(current)}` });
  }
  const confidence = round4(clamp(Math.abs(current - 50) / 50, 0, 1));
  let action: PaperCandidateStrategyDecision["action"] = "HOLD";
  if (prior <= oversold && current > oversold) action = "BUY";
  else if (prior >= overbought && current < overbought) action = "SELL";
  if ((action === "BUY" || action === "SELL") && !automaticPaperConfidenceAllowsAction(confidence)) action = "WAIT";
  const score = action === "BUY" ? confidence : action === "SELL" ? -confidence : 0;
  return Object.freeze({
    action, score, confidence, observedAt,
    reason: `RSI_MEAN_REVERSION:${period}:${round4(oversold)}/${round4(overbought)}:prior=${round4(prior)}:current=${round4(current)}`,
  });
}

function parseSurgePullbackParameters(spec: PaperCandidateStrategySpec): {
  surgeBars: number; minSurgeRate: number; minRetraceRate: number; maxRetraceRate: number; maxSpreadBps: number; maxSlippageBps: number;
} {
  const { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate, maxSpreadBps, maxSlippageBps } = spec.parameters;
  const expectedNames = ["maxRetraceRate", "maxSlippageBps", "maxSpreadBps", "minRetraceRate", "minSurgeRate", "surgeBars"];
  const actualNames = Object.keys(spec.parameters).sort();
  if (actualNames.length !== expectedNames.length || actualNames.some((name, index) => name !== expectedNames[index])) {
    throw new Error("PAPER surge-pullback candidate parameter names are invalid");
  }
  if (!finitePositiveInteger(surgeBars) || surgeBars < 2 || surgeBars > 30
      || typeof minSurgeRate !== "number" || !Number.isFinite(minSurgeRate) || minSurgeRate <= 0 || minSurgeRate >= 1
      || typeof minRetraceRate !== "number" || !Number.isFinite(minRetraceRate) || minRetraceRate <= 0 || minRetraceRate >= 1
      || typeof maxRetraceRate !== "number" || !Number.isFinite(maxRetraceRate) || maxRetraceRate <= minRetraceRate || maxRetraceRate >= 1
      || typeof maxSpreadBps !== "number" || !Number.isFinite(maxSpreadBps) || maxSpreadBps <= 0 || maxSpreadBps > 100
      || typeof maxSlippageBps !== "number" || !Number.isFinite(maxSlippageBps) || maxSlippageBps <= 0 || maxSlippageBps > 100) {
    throw new Error("PAPER surge-pullback candidate parameters are invalid");
  }
  return { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate, maxSpreadBps, maxSlippageBps };
}

/**
 * Experimental PAPER-only hypothesis: a completed impulse, a bounded supported pullback,
 * then two rising closes. The exact bars and thresholds are carried by the immutable candidate
 * binding; no signal is emitted from an impulse alone. Execution price and liquidity are still
 * decided by the existing PAPER order-book path.
 */
function evaluateSurgePullback(
  spec: PaperCandidateStrategySpec,
  prices: readonly (readonly [number, number])[],
  now: number,
): PaperCandidateStrategyDecision {
  const { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate } = parseSurgePullbackParameters(spec);
  const closes = prices.map(([, price]) => price);
  const observedAt = prices.at(-1)?.[0] ?? now;
  let gappedSignalWindow = false;
  // Candidate v1 freezes a 2..5 completed-bar pullback and two completed rising confirmation bars.
  for (let pullbackBars = 2; pullbackBars <= 5; pullbackBars += 1) {
    const peakIndex = closes.length - pullbackBars - 3;
    if (peakIndex < surgeBars) continue;
    const baseStart = peakIndex - surgeBars;
    const signalWindow = prices.slice(baseStart);
    if (signalWindow.some(([closedAt], index) => index > 0 &&
        Math.floor(closedAt / 60_000) - Math.floor(signalWindow[index - 1]![0] / 60_000) !== 1)) {
      gappedSignalWindow = true;
      continue;
    }
    const base = Math.min(...closes.slice(baseStart, peakIndex));
    const peak = closes[peakIndex]!;
    const pullback = closes.slice(peakIndex + 1, peakIndex + 1 + pullbackBars);
    const pullbackCloses = prices.slice(peakIndex + 1, peakIndex + 1 + pullbackBars);
    const rebound = closes.slice(-2);
    if (base <= 0 || peak <= base || rebound.length !== 2) continue;
    const surgeRate = peak / base - 1;
    if (surgeRate < minSurgeRate) continue;
    const pullbackLow = Math.min(...pullback);
    const retraceRate = (peak - pullbackLow) / (peak - base);
    if (retraceRate < minRetraceRate || retraceRate > maxRetraceRate) continue;
    if (rebound[0]! <= pullback.at(-1)! || rebound[1]! <= rebound[0]!) continue;
    const impulseConfidence = clamp((surgeRate - minSurgeRate) / Math.max(minSurgeRate, Number.EPSILON), 0, 1);
    const score = round4(Math.min(1, impulseConfidence + (1 - retraceRate) * 0.25));
    const confidence = score;
    const action = automaticPaperConfidenceAllowsAction(confidence) ? "BUY" : "WAIT";
    return Object.freeze({
      action, score, confidence, observedAt,
      reason: `SURGE_PULLBACK_BUY:${surgeBars}:${round4(surgeRate)}:${round4(retraceRate)}:confirmed=2`,
      ...(action === "BUY" ? {
        surgePullbackEntryEvidence: Object.freeze({
          pullbackCloses: Object.freeze(pullbackCloses.map(([closedAt, close]) => Object.freeze([closedAt, close] as const))),
        }),
      } : {}),
    });
  }
  if (gappedSignalWindow) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason: "SURGE_PULLBACK_MINUTE_CLOSES_GAPPED" });
  return Object.freeze({ action: "HOLD", score: 0, confidence: 0, observedAt, reason: "SURGE_PULLBACK_NOT_CONFIRMED" });
}

/**
 * Synthetic exit evaluation over completed 1-minute closes and actual filled-position context.
 * fillPrice is the canonical position average entry price; fillAt is its first entry fill time.
 */
function evaluateSurgePullbackExit(
  minuteCloses: readonly (readonly [number, number])[],
  now: number,
  position: Extract<SurgePullbackPositionContext, { status: "OPEN" }>,
): PaperCandidateStrategyDecision {
  const observedAt = minuteCloses.at(-1)?.[0] ?? now;
  const wait = (reason: string): PaperCandidateStrategyDecision => Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason });
  if (!Number.isSafeInteger(now) || now < 0 ||
      !Number.isSafeInteger(position.fillAt) || position.fillAt <= 0 || position.fillAt > now ||
      !Number.isFinite(position.fillPrice) || position.fillPrice <= 0 ||
      !Array.isArray(position.pullbackCloses) || position.pullbackCloses.length < 2 || position.pullbackCloses.length > 5) {
    return wait("SURGE_PULLBACK_POSITION_CONTEXT_INVALID");
  }
  let previousAt = 0;
  for (const point of position.pullbackCloses) {
    if (!Array.isArray(point) || point.length !== 2 || !Number.isSafeInteger(point[0]) || point[0] <= previousAt ||
        point[0] >= position.fillAt || !Number.isFinite(point[1]) || point[1] <= 0) return wait("SURGE_PULLBACK_POSITION_CONTEXT_INVALID");
    previousAt = point[0];
  }
  previousAt = 0;
  for (const point of minuteCloses) {
    if (!Array.isArray(point) || point.length !== 2 || !Number.isSafeInteger(point[0]) || point[0] <= previousAt || point[0] > now ||
        !Number.isFinite(point[1]) || point[1] <= 0) return wait("SURGE_PULLBACK_MINUTE_CLOSES_INVALID");
    previousAt = point[0];
  }
  const support = Math.min(...position.pullbackCloses.map(([, close]) => close));
  const riskUnit = position.fillPrice - support;
  if (!Number.isFinite(riskUnit) || riskUnit <= 0) return wait("SURGE_PULLBACK_POSITION_R_INVALID");
  const afterFill = minuteCloses.filter(([closedAt]) => closedAt > position.fillAt);
  if (afterFill.length === 0) return wait("SURGE_PULLBACK_EXIT_INSUFFICIENT_POST_FILL_CLOSES");
  const fillMinute = Math.floor(position.fillAt / 60_000);
  const firstPostFillMinute = Math.floor(afterFill[0]![0] / 60_000);
  if (firstPostFillMinute > fillMinute + 1) return wait("SURGE_PULLBACK_MINUTE_CLOSES_GAPPED");
  for (let index = 1; index < afterFill.length; index += 1) {
    if (Math.floor(afterFill[index]![0] / 60_000) - Math.floor(afterFill[index - 1]![0] / 60_000) !== 1) {
      return wait("SURGE_PULLBACK_MINUTE_CLOSES_GAPPED");
    }
  }
  const target = position.fillPrice + 2 * riskUnit;
  for (let index = 0; index < afterFill.length; index += 1) {
    const [closedAt, close] = afterFill[index]!;
    const exit = close <= support ? "STOP" : close >= target ? "TARGET" : index + 1 >= 12 ? "TIME" : undefined;
    if (exit !== undefined) return Object.freeze({
      action: "SELL", score: 1, confidence: 1, observedAt: closedAt,
      reason: `SURGE_PULLBACK_EXIT:${exit}:fillAt=${position.fillAt}:support=${round4(support)}:target=${round4(target)}:completedBars=${index + 1}`,
    });
  }
  return Object.freeze({ action: "HOLD", score: 0, confidence: 0, observedAt, reason: "SURGE_PULLBACK_EXIT_NOT_TRIGGERED" });
}

/**
 * Evaluates exact immutable Research candidate semantics over already accepted public ticker
 * observations. It is deterministic and read-only: generic CIO scoring is never a fallback.
 */
export function evaluatePaperCandidateStrategy(
  spec: PaperCandidateStrategySpec,
  observations: readonly IntelligenceObservation[],
  now: number,
  market?: string,
  /** Completed minute closes; when supplied they replace the per-ticker series (see paperMinuteBars.ts). */
  minuteCloses?: readonly (readonly [number, number])[],
  /** Required explicit flat/open state for the surge-pullback family. */
  positionContext?: SurgePullbackPositionContext,
): PaperCandidateStrategyDecision {
  const prices = minuteCloses ?? canonicalPrices(observations, now, market);
  if (spec.familyId === SMA_FAMILY) return evaluateSma(spec, prices, now);
  if (spec.familyId === RSI_FAMILY) return evaluateRsi(spec, prices, now);
  if (spec.familyId === DONCHIAN_FAMILY) return evaluateDonchian(spec, prices, now);
  if (spec.familyId === SURGE_PULLBACK_FAMILY) {
    if (positionContext?.status === "FLAT") {
      if (minuteCloses == null) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: prices.at(-1)?.[0] ?? now, reason: "SURGE_PULLBACK_MINUTE_CLOSES_REQUIRED" });
      return evaluateSurgePullback(spec, minuteCloses, now);
    }
    if (positionContext?.status === "OPEN") {
      if (minuteCloses == null) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: prices.at(-1)?.[0] ?? now, reason: "SURGE_PULLBACK_MINUTE_CLOSES_REQUIRED" });
      return evaluateSurgePullbackExit(minuteCloses, now, positionContext);
    }
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: prices.at(-1)?.[0] ?? now, reason: "SURGE_PULLBACK_POSITION_CONTEXT_REQUIRED" });
  }
  throw new Error(`unsupported PAPER candidate strategy family: ${spec.familyId}`);
}
