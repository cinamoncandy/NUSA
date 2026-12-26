import type { PaperCandidateStrategySpec } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import type { PaperCandidateStrategyDecision } from "./cioDecisionEngine";
import type { IntelligenceObservation } from "./marketIntelligenceFusion";
import { automaticPaperConfidenceAllowsAction } from "./automaticPaperExecutionPolicy";
import {
  evaluateSurgePullbackExit as evaluateCoreSurgePullbackExit,
  SURGE_PULLBACK_FAMILY_ID,
  validateCompletedPaperMinuteCloses,
  type CompletedPaperMinuteClose,
  type SurgePullbackPositionContext,
  type SurgePullbackEntryEvidenceV1,
  type SurgePullbackSignalEvidenceDraftV1,
} from "./paperSurgePullbackContract";

const SMA_FAMILY = "sma-crossover";
const RSI_FAMILY = "rsi-mean-reversion";
const DONCHIAN_FAMILY = "donchian-breakout";
const SURGE_PULLBACK_FAMILY = SURGE_PULLBACK_FAMILY_ID;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

export interface PaperCandidateStrategyDecisionWithSurgePullback extends PaperCandidateStrategyDecision {
  readonly surgePullbackSignalEvidence?: SurgePullbackSignalEvidenceDraftV1;
  readonly surgePullbackEntryEvidence?: SurgePullbackEntryEvidenceV1;
}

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

function parseSurgePullbackParameters(spec: PaperCandidateStrategySpec): {
  surgeBars: number; minSurgeRate: number; minRetraceRate: number; maxRetraceRate: number; maxSpreadBps: number; maxSlippageBps: number;
} {
  const { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate, maxSpreadBps, maxSlippageBps } = spec.parameters;
  if (!finitePositiveInteger(surgeBars) || surgeBars < 2 || surgeBars > 30 ||
      typeof minSurgeRate !== "number" || !Number.isFinite(minSurgeRate) || minSurgeRate <= 0 || minSurgeRate >= 1 ||
      typeof minRetraceRate !== "number" || !Number.isFinite(minRetraceRate) || minRetraceRate <= 0 || minRetraceRate >= 1 ||
      typeof maxRetraceRate !== "number" || !Number.isFinite(maxRetraceRate) || maxRetraceRate <= minRetraceRate || maxRetraceRate >= 1 ||
      typeof maxSpreadBps !== "number" || !Number.isFinite(maxSpreadBps) || maxSpreadBps <= 0 || maxSpreadBps > 100 ||
      typeof maxSlippageBps !== "number" || !Number.isFinite(maxSlippageBps) || maxSlippageBps <= 0 || maxSlippageBps > 100) {
    throw new Error("PAPER surge-pullback candidate parameters are invalid");
  }
  return { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate, maxSpreadBps, maxSlippageBps };
}

function evaluateSurgePullback(
  spec: PaperCandidateStrategySpec,
  marketInput: string | undefined,
  bars: readonly CompletedPaperMinuteClose[],
  now: number,
): PaperCandidateStrategyDecisionWithSurgePullback {
  const { surgeBars, minSurgeRate, minRetraceRate, maxRetraceRate } = parseSurgePullbackParameters(spec);
  const checked = validateCompletedPaperMinuteCloses(bars, now);
  const observedAt = checked.valid ? checked.bars.at(-1)?.closeAvailableAt ?? now : now;
  if (!checked.valid) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason: checked.reason });
  if (checked.bars.length < surgeBars + 5) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason: "OFT_COMPLETED_MINUTE_HISTORY_INSUFFICIENT" });
  const closes = checked.bars.map((bar) => bar.close);
  // The pattern must be contiguous from its base through both confirmation closes. A missing
  // minute is not synthesized or counted as a completed bar.
  for (let pullbackBars = 2; pullbackBars <= 5; pullbackBars += 1) {
    const peakIndex = closes.length - pullbackBars - 3;
    if (peakIndex < surgeBars) continue;
    const startIndex = peakIndex - surgeBars;
    const relevant = checked.bars.slice(startIndex, closes.length);
    if (relevant.length !== surgeBars + 1 + pullbackBars + 2 || relevant.some((bar, index) => index > 0 && bar.minuteStartAt !== relevant[index - 1]!.minuteStartAt + 60_000)) continue;
    const base = Math.min(...closes.slice(startIndex, peakIndex));
    const peak = closes[peakIndex]!;
    const pullbackValues = closes.slice(peakIndex + 1, peakIndex + 1 + pullbackBars);
    const rebound = closes.slice(-2);
    if (base <= 0 || peak <= base || rebound.length !== 2) continue;
    const surgeRate = peak / base - 1;
    if (surgeRate < minSurgeRate) continue;
    const support = Math.min(...pullbackValues);
    const retraceRate = (peak - support) / (peak - base);
    if (retraceRate < minRetraceRate || retraceRate > maxRetraceRate || rebound[0]! <= pullbackValues.at(-1)! || rebound[1]! <= rebound[0]!) continue;
    const impulseConfidence = clamp((surgeRate - minSurgeRate) / Math.max(minSurgeRate, Number.EPSILON), 0, 1);
    const score = round4(Math.min(1, impulseConfidence + (1 - retraceRate) * 0.25));
    const confidence = score;
    const signalAt = checked.bars.at(-1)!.closeAvailableAt;
    const signalEvidence: SurgePullbackSignalEvidenceDraftV1 = Object.freeze({
      schemaVersion: 1,
      market: (marketInput ?? "").trim().toUpperCase(),
      candidateId: spec.candidateId,
      strategySpecificationHash: spec.specificationHash,
      signalAt,
      confirmationMinuteStartAts: Object.freeze([checked.bars.at(-2)!.minuteStartAt, checked.bars.at(-1)!.minuteStartAt]) as unknown as readonly [number, number],
      pullbackCloses: Object.freeze(checked.bars.slice(peakIndex + 1, peakIndex + 1 + pullbackBars).map((bar) => Object.freeze({ minuteStartAt: bar.minuteStartAt, close: bar.close }))),
      support,
      costModelVersion: spec.costModelVersion,
    });
    const action = automaticPaperConfidenceAllowsAction(confidence) ? "BUY" : "WAIT";
    return Object.freeze({ action, score, confidence, observedAt: signalAt,
      reason: `SURGE_PULLBACK_BUY:${surgeBars}:${round4(surgeRate)}:${round4(retraceRate)}:confirmed=2`,
      ...(action === "BUY" ? { surgePullbackSignalEvidence: signalEvidence } : {}) });
  }
  return Object.freeze({ action: "HOLD", score: 0, confidence: 0, observedAt, reason: "SURGE_PULLBACK_NOT_CONFIRMED" });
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
  /** Strict bucketed OHLC-derived close contract. Required by OFT; tuples/ticks are not a fallback. */
  completedMinuteBars?: readonly CompletedPaperMinuteClose[],
  positionContext?: SurgePullbackPositionContext,
  exitCostModel?: Readonly<{ version: string; feeRate: number; spreadBps: number; slippageBps: number; evidenceSha256: string }>,
  retainedFromMinuteStartAt?: number,
): PaperCandidateStrategyDecisionWithSurgePullback {
  if (positionContext?.status === "OPEN" && positionContext.entryBinding.candidateStrategy?.familyId !== SURGE_PULLBACK_FAMILY) {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now, reason: "POSITION_CONTEXT_UNVERIFIABLE:ENTRY_STRATEGY_SPEC_MISSING" });
  }
  const activeSpec = positionContext?.status === "OPEN" ? positionContext.entryBinding.candidateStrategy : spec;
  if (activeSpec?.familyId === SURGE_PULLBACK_FAMILY) {
    parseSurgePullbackParameters(activeSpec);
    if (completedMinuteBars == null) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now, reason: "OFT_COMPLETED_MINUTE_BARS_REQUIRED" });
    if (positionContext == null || positionContext.status === "UNKNOWN") return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now, reason: positionContext?.status === "UNKNOWN" ? `POSITION_CONTEXT_UNVERIFIABLE:${positionContext.reason}` : "OFT_POSITION_CONTEXT_REQUIRED" });
    if (positionContext.status === "FLAT") return evaluateSurgePullback(activeSpec, market, completedMinuteBars, now);
    if (positionContext.market !== market?.trim().toUpperCase() || positionContext.candidateId !== activeSpec.candidateId ||
        positionContext.strategySpecificationHash !== activeSpec.specificationHash ||
        positionContext.bindingFingerprintSha256 !== positionContext.entryBinding.bindingFingerprintSha256 ||
        positionContext.entryEvidence.bindingFingerprintSha256 !== positionContext.entryBinding.bindingFingerprintSha256) {
      return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: now, reason: "POSITION_CONTEXT_UNVERIFIABLE:CANDIDATE_CONTEXT_MISMATCH" });
    }
    const result = evaluateCoreSurgePullbackExit({
      position: positionContext,
      bars: completedMinuteBars,
      now,
      retainedFromMinuteStartAt: retainedFromMinuteStartAt ?? positionContext.entryEvidence.pullbackCloses[0]!.minuteStartAt,
      costModel: exitCostModel?.version === positionContext.entryEvidence.costModelVersion ? exitCostModel : undefined,
    });
    return Object.freeze({
      action: result.action,
      score: result.action === "SELL" ? 1 : 0,
      confidence: result.action === "SELL" ? 1 : 0,
      observedAt: result.observedAt,
      reason: result.action === "SELL" ? `SURGE_PULLBACK_EXIT:${result.reason}` : result.reason,
      surgePullbackEntryEvidence: positionContext.entryEvidence,
    });
  }
  const prices = minuteCloses ?? canonicalPrices(observations, now, market);
  if (spec.familyId === SMA_FAMILY) return evaluateSma(spec, prices, now);
  if (spec.familyId === RSI_FAMILY) return evaluateRsi(spec, prices, now);
  if (spec.familyId === DONCHIAN_FAMILY) return evaluateDonchian(spec, prices, now);
  throw new Error(`unsupported PAPER candidate strategy family: ${spec.familyId}`);
}
