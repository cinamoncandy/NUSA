import type { PaperCandidateStrategySpec } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import { hasValidPaperCandidateExecutionBindingFingerprint, normalizePaperCandidateStrategy } from "../../../packages/contracts/src/paperCandidateExecutionBinding";
import {
  VOLATILITY_COMPRESSION_BREAKOUT_CANDIDATES,
  VOLATILITY_COMPRESSION_LONG_RETURN_LOOKBACK,
  VOLATILITY_COMPRESSION_SHORT_RETURN_LOOKBACK,
} from "../../../packages/core/src/volatilityCompressionBreakoutStrategy";
import { validatePaperCandidateExecutionBinding, type PaperCandidateExecutionBinding, type PaperCandidateStrategyDecision } from "./cioDecisionEngine";
import type { IntelligenceObservation } from "./marketIntelligenceFusion";
import { automaticPaperConfidenceAllowsAction } from "./automaticPaperExecutionPolicy";
import { evaluatePaperCandidateStrategy } from "./paperCandidateStrategy";

const FAMILY = "volatility-compression-breakout";
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

function validatedChartPrices(observations: readonly IntelligenceObservation[], now: number, market?: string): readonly (readonly [number, number])[] | undefined {
  if (!Array.isArray(observations) || typeof market !== "string" || !/^KRW-[A-Z0-9-]+$/.test(market.trim().toUpperCase())) return undefined;
  const selectedMarket = market.trim().toUpperCase();
  const prices: (readonly [number, number])[] = [];
  for (const item of observations) {
    if (item == null || typeof item !== "object" || item.source !== "CHART") continue;
    if (typeof item.id !== "string" || !item.id.trim() || typeof item.market !== "string" ||
        !/^KRW-[A-Z0-9-]+$/.test(item.market.trim().toUpperCase()) || item.market.trim().toUpperCase() !== selectedMarket ||
        !Number.isSafeInteger(item.observedAt) || item.observedAt < 0 || item.observedAt > now ||
        !Number.isSafeInteger(item.expiresAt) || item.expiresAt < now || item.expiresAt < item.observedAt ||
        !Number.isFinite(item.price) || item.price! <= 0 || typeof item.summary !== "string" || !item.summary.trim()) return undefined;
    const previous = prices.at(-1);
    if (previous && item.observedAt <= previous[0]) return undefined;
    prices.push(Object.freeze([item.observedAt, item.price!] as const));
  }
  return Object.freeze(prices);
}

function completedBarsMatchObservations(
  bars: readonly (readonly [number, number])[],
  chartPrices: readonly (readonly [number, number])[],
): boolean {
  if (bars.length !== chartPrices.length) return false;
  return bars.every(([at, price], index) => chartPrices[index]?.[0] === at && chartPrices[index]?.[1] === price);
}

function parseParameters(spec: PaperCandidateStrategySpec): { breakoutLookback: number; compressionRatio: number } {
  const normalized = normalizePaperCandidateStrategy(spec, spec.candidateId);
  const candidate = VOLATILITY_COMPRESSION_BREAKOUT_CANDIDATES.find((entry) =>
    entry.breakoutLookback === normalized.parameters.breakoutLookback && entry.compressionRatio === normalized.parameters.compressionRatio);
  if (!candidate || normalized.candidateId !== `vcb-${candidate.breakoutLookback}-${candidate.compressionRatio.toFixed(2)}` ||
      normalized.lineageId !== `${FAMILY}-v1` || normalized.familyId !== FAMILY) {
    throw new Error("PAPER volatility compression candidate does not match frozen V1 identity");
  }
  return candidate;
}

function populationStd(values: readonly number[]): number {
  if (values.length === 0 || !values.every(Number.isFinite)) return Number.NaN;
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  if (!Number.isFinite(mean)) return Number.NaN;
  const squaredDeviations = values.map((value) => (value - mean) ** 2);
  if (!squaredDeviations.every(Number.isFinite)) return Number.NaN;
  const variance = squaredDeviations.reduce((total, value) => total + value, 0) / values.length;
  if (!Number.isFinite(variance)) return Number.NaN;
  return Math.sqrt(variance);
}

function positionAt(closesIncludingCurrent: readonly number[], breakoutLookback: number, compressionRatio: number) {
  const priorCloses = closesIncludingCurrent.slice(0, -1);
  if (priorCloses.length < Math.max(breakoutLookback, VOLATILITY_COMPRESSION_LONG_RETURN_LOOKBACK + 1)) return undefined;
  const volatilityCloses = priorCloses.slice(-(VOLATILITY_COMPRESSION_LONG_RETURN_LOOKBACK + 1));
  const returns = volatilityCloses.slice(1).map((close, index) => close / volatilityCloses[index]! - 1);
  if (!returns.every(Number.isFinite)) {
    return { position: 0 as const, compressed: false, available: false, invalid: true, volRatio: Number.NaN, highest: 0, lowest: 0 };
  }
  const longVol = populationStd(returns);
  const shortVol = populationStd(returns.slice(-VOLATILITY_COMPRESSION_SHORT_RETURN_LOOKBACK));
  const channel = priorCloses.slice(-breakoutLookback);
  const highest = Math.max(...channel);
  const lowest = Math.min(...channel);
  if (!Number.isFinite(longVol) || !Number.isFinite(shortVol)) {
    return { position: 0 as const, compressed: false, available: false, invalid: true, volRatio: Number.NaN, highest, lowest };
  }
  if (longVol <= 0) {
    return { position: 0 as const, compressed: false, available: false, volRatio: Number.POSITIVE_INFINITY, highest, lowest };
  }
  const volRatio = shortVol / longVol;
  if (!Number.isFinite(volRatio) || !Number.isFinite(highest - lowest)) {
    return { position: 0 as const, compressed: false, available: false, invalid: true, volRatio: Number.NaN, highest, lowest };
  }
  const compressed = Number.isFinite(volRatio) && volRatio <= compressionRatio;
  const current = closesIncludingCurrent.at(-1)!;
  const rawPosition = current > highest ? 1 : current < lowest ? -1 : 0;
  return { position: compressed ? rawPosition : 0, compressed, available: true, volRatio, highest, lowest } as const;
}

function evaluateV1(
  spec: PaperCandidateStrategySpec,
  prices: readonly (readonly [number, number])[],
  now: number,
): PaperCandidateStrategyDecision {
  const { breakoutLookback, compressionRatio } = parseParameters(spec);
  const closes = prices.map(([, price]) => price);
  const current = positionAt(closes, breakoutLookback, compressionRatio);
  const observedAt = prices.at(-1)?.[0] ?? now;
  if (!current) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason: `INSUFFICIENT_VOLATILITY_COMPRESSION_OBSERVATIONS:${prices.length}/${Math.max(breakoutLookback, 31) + 1}` });
  if ("invalid" in current && current.invalid) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason: "INVALID_DERIVED_VCB_HISTORY" });
  if (!current.available) return Object.freeze({ action: "HOLD", score: 0, confidence: 0, observedAt, reason: `VOLATILITY_COMPRESSION_BREAKOUT:${breakoutLookback}/${compressionRatio.toFixed(2)}:volatility-baseline-unavailable` });
  const prior = positionAt(closes.slice(0, -1), breakoutLookback, compressionRatio);
  if (prior != null && "invalid" in prior && prior.invalid) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt, reason: "INVALID_DERIVED_VCB_HISTORY" });
  const priorPosition = prior?.position ?? 0;
  let action: PaperCandidateStrategyDecision["action"] = "HOLD";
  if (priorPosition <= 0 && current.position === 1) action = "BUY";
  else if (priorPosition >= 0 && current.position === -1) action = "SELL";
  const range = current.highest - current.lowest;
  const latest = closes.at(-1)!;
  const boundary = current.position === 1 ? current.highest : current.position === -1 ? current.lowest : latest;
  const breakoutStrength = range > 0 ? clamp(Math.abs(latest - boundary) / range, 0, 1) : 0;
  const compressionStrength = clamp((compressionRatio - current.volRatio) / compressionRatio, 0, 1);
  const confidence = action === "HOLD" ? 0 : round4(clamp(breakoutStrength * 0.7 + compressionStrength * 0.3, 0, 1));
  if ((action === "BUY" || action === "SELL") && !automaticPaperConfidenceAllowsAction(confidence)) action = "WAIT";
  return Object.freeze({
    action,
    score: action === "BUY" ? confidence : action === "SELL" ? -confidence : 0,
    confidence,
    observedAt,
    reason: `VOLATILITY_COMPRESSION_BREAKOUT:${breakoutLookback}/${compressionRatio.toFixed(2)}:prior=${priorPosition}:current=${current.position}:ratio=${round4(current.volRatio)}`,
  });
}

/** Extend the existing immutable candidate evaluator while keeping existing candidate implementations unchanged. */
export function evaluatePaperCandidateStrategyWithV1(
  spec: PaperCandidateStrategySpec,
  _observations: readonly IntelligenceObservation[],
  now: number,
  market?: string,
  minuteCloses?: readonly (readonly [number, number])[],
  binding?: PaperCandidateExecutionBinding,
  minuteClosesMarket?: string,
): PaperCandidateStrategyDecision {
  if (spec == null || typeof spec !== "object") return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "INVALID_PAPER_CANDIDATE_SPEC" });
  if (typeof spec?.candidateId === "string" && spec.candidateId.startsWith("vcb-") && spec.familyId !== FAMILY) {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: Number.isSafeInteger(now) && now >= 0 ? now : 0, reason: "VCB_CANDIDATE_FAMILY_MISMATCH" });
  }
  if (spec.familyId !== FAMILY) return evaluatePaperCandidateStrategy(spec, _observations, now, market, minuteCloses);
  if (!Number.isSafeInteger(now) || now < 0) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "INVALID_PAPER_CANDIDATE_TIME" });
  if (binding == null) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "VCB_IMMUTABLE_BINDING_REQUIRED" });
  if (!hasValidPaperCandidateExecutionBindingFingerprint(binding)) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "VCB_IMMUTABLE_BINDING_INVALID" });
  let boundStrategy: PaperCandidateStrategySpec | undefined;
  try { boundStrategy = validatePaperCandidateExecutionBinding(binding, now).candidateStrategy; }
  catch { return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "VCB_IMMUTABLE_BINDING_INVALID" }); }
  if (boundStrategy == null || JSON.stringify(boundStrategy) !== JSON.stringify(normalizePaperCandidateStrategy(spec, spec.candidateId))) {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "VCB_IMMUTABLE_BINDING_MISMATCH" });
  }
  if (minuteCloses !== undefined && (typeof market !== "string" || typeof minuteClosesMarket !== "string" || minuteClosesMarket.trim().toUpperCase() !== market.trim().toUpperCase())) {
    return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "VCB_COMPLETED_BAR_MARKET_MISMATCH" });
  }
  const chartPrices = validatedChartPrices(_observations, now, market);
  if (chartPrices === undefined) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "INVALID_OR_STALE_VCB_CHART_OBSERVATIONS" });
  if (minuteCloses !== undefined && (!Array.isArray(minuteCloses) || minuteCloses.some((point, index) => {
    if (!Array.isArray(point) || point.length !== 2) return true;
    const [at, price] = point;
    return !Number.isSafeInteger(at) || at < 0 || at > now || !Number.isFinite(price) || price <= 0 ||
      (index > 0 && at <= minuteCloses[index - 1]![0]);
  }))) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "INVALID_COMPLETED_PAPER_BARS" });
  const prices = minuteCloses ?? chartPrices;
  if (!completedBarsMatchObservations(prices, chartPrices)) return Object.freeze({ action: "WAIT", score: 0, confidence: 0, observedAt: 0, reason: "VCB_COMPLETED_BARS_DO_NOT_MATCH_CHART_OBSERVATIONS" });
  return evaluateV1(spec, prices, now);
}
