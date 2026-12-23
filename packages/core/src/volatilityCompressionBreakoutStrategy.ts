import type { MarketTick, StrategyContext, StrategySignal, TradingStrategy } from "./strategyEngine";
import { automaticPaperConfidenceAllowsAction } from "../../contracts/src/paperCandidateConfidence";

/** Frozen #1813 V1 grid. Keep this list as the sole canonical parameter source. */
export const VOLATILITY_COMPRESSION_BREAKOUT_CANDIDATES = Object.freeze(
  [10, 20, 30].flatMap((breakoutLookback) =>
    [0.5, 0.7, 0.9].map((compressionRatio) => Object.freeze({ breakoutLookback, compressionRatio }))),
);
export const VOLATILITY_COMPRESSION_SHORT_RETURN_LOOKBACK = 5;
export const VOLATILITY_COMPRESSION_LONG_RETURN_LOOKBACK = 30;

function isFrozenVolatilityCompressionCandidate(breakoutLookback: number, compressionRatio: number): boolean {
  return VOLATILITY_COMPRESSION_BREAKOUT_CANDIDATES.some(
    (candidate) => candidate.breakoutLookback === breakoutLookback && candidate.compressionRatio === compressionRatio,
  );
}

/**
 * Frozen #1813 V1 compression breakout. `tick` is the just-completed bar close;
 * the existing backtest/PAPER execution paths remain responsible for filling on a
 * later executable observation. Compression and the channel use only prior closes.
 */
export class VolatilityCompressionBreakoutStrategy implements TradingStrategy {
  readonly id = "volatility-compression-breakout";
  readonly name = "Volatility Compression Breakout";
  private previousPosition?: -1 | 0 | 1;
  private lastTimestamp?: number;
  private lastMarket?: string;
  private readonly acceptedCloses: number[] = [];

  constructor(
    private readonly breakoutLookback = 20,
    private readonly compressionRatio = 0.7,
  ) {
    if (!isFrozenVolatilityCompressionCandidate(breakoutLookback, compressionRatio)) {
      throw new Error("volatility compression parameters are outside frozen V1 candidates");
    }
  }

  private populationStd(values: readonly number[]): number {
    const mean = values.reduce((total, value) => total + value, 0) / values.length;
    const variance = values.reduce((total, value) => total + (value - mean) ** 2, 0) / values.length;
    return Math.sqrt(variance);
  }

  onTick(tick: MarketTick, context: StrategyContext): StrategySignal {
    if (tick == null || typeof tick !== "object" || context == null || typeof context !== "object" || !Array.isArray(context.prices) ||
        typeof tick.market !== "string" || tick.market.trim().length === 0 || context.market !== tick.market ||
        !Number.isSafeInteger(tick.timestamp) || tick.timestamp < 0 || !Number.isFinite(tick.price) || tick.price <= 0 ||
        !Number.isFinite(context.positionQuantity) || context.positionQuantity < 0 ||
        !context.prices.every((price) => Number.isFinite(price) && price > 0)) {
      return { type: "HOLD", reason: "invalid-market-input", confidence: 0, timestamp: tick?.timestamp ?? 0 };
    }
    if (this.lastTimestamp !== undefined && tick.timestamp <= this.lastTimestamp) {
      return { type: "HOLD", reason: "stale-or-out-of-order-tick", confidence: 0, timestamp: tick.timestamp };
    }
    if (this.lastTimestamp !== undefined && (
      context.previousTickTimestamp !== this.lastTimestamp || tick.market !== this.lastMarket ||
      context.previousTickPrice !== this.acceptedCloses.at(-1) ||
      context.previousTickMarket !== this.lastMarket ||
      context.prices.length < this.acceptedCloses.length ||
      !this.acceptedCloses.every((price, index) => context.prices[context.prices.length - this.acceptedCloses.length + index] === price)
    )) {
      return { type: "HOLD", reason: "incomplete-or-misaligned-market-history", confidence: 0, timestamp: tick.timestamp };
    }
    if (this.lastTimestamp === undefined && context.previousTickTimestamp === undefined && context.prices.length > 0) {
      // Restored price-only context cannot prove that this tick follows its history.
      // Drop this observation from V1 state and wait for a timestamp-bound successor.
      return { type: "HOLD", reason: "warming-up", confidence: 0, timestamp: tick.timestamp };
    }
    if (this.lastTimestamp === undefined && context.previousTickTimestamp !== undefined) {
      // The engine has prior history but this strategy instance has no matching
      // timestamped state (for example after restart). Bind the new sequence to its
      // engine-provided predecessor, then warm up without importing opaque history.
      if (!Number.isSafeInteger(context.previousTickTimestamp) || context.previousTickTimestamp < 0 ||
          context.previousTickTimestamp >= tick.timestamp || !Number.isFinite(context.previousTickPrice) ||
          context.previousTickPrice! <= 0 || context.prices.at(-1) !== context.previousTickPrice || context.previousTickMarket !== tick.market) {
        return { type: "HOLD", reason: "incomplete-or-misaligned-market-history", confidence: 0, timestamp: tick.timestamp };
      }
      this.acceptedCloses.length = 0;
      this.previousPosition = undefined;
      this.lastMarket = tick.market;
      this.lastTimestamp = tick.timestamp;
      this.acceptedCloses.push(tick.price);
      return { type: "HOLD", reason: "warming-up", confidence: 0, timestamp: tick.timestamp };
    }
    this.lastTimestamp = tick.timestamp;
    this.lastMarket = tick.market;

    // StrategyContext exposes price values without timestamps. V1 therefore uses only this
    // instance's accepted ticks, whose ordering is checked above, instead of opaque history.
    const priorCloses = this.acceptedCloses;
    const priorRequired = Math.max(this.breakoutLookback, VOLATILITY_COMPRESSION_LONG_RETURN_LOOKBACK + 1);
    if (priorCloses.length < priorRequired) {
      this.acceptedCloses.push(tick.price);
      if (this.acceptedCloses.length > priorRequired) this.acceptedCloses.shift();
      return { type: "HOLD", reason: "warming-up", confidence: 0, timestamp: tick.timestamp };
    }

    const volatilityCloses = priorCloses.slice(-(VOLATILITY_COMPRESSION_LONG_RETURN_LOOKBACK + 1));
    const returns = volatilityCloses.slice(1).map((close, index) => close / volatilityCloses[index]! - 1);
    const longVol = this.populationStd(returns);
    const shortVol = this.populationStd(returns.slice(-VOLATILITY_COMPRESSION_SHORT_RETURN_LOOKBACK));
    if (!Number.isFinite(longVol) || !Number.isFinite(shortVol) || longVol <= 0) {
      this.previousPosition = 0;
      this.acceptedCloses.push(tick.price);
      if (this.acceptedCloses.length > priorRequired) this.acceptedCloses.shift();
      return { type: "HOLD", reason: "volatility-baseline-unavailable", confidence: 0, timestamp: tick.timestamp };
    }

    const volRatio = shortVol / longVol;
    const compressed = Number.isFinite(volRatio) && volRatio <= this.compressionRatio;
    const channel = priorCloses.slice(-this.breakoutLookback);
    const highest = Math.max(...channel);
    const lowest = Math.min(...channel);
    const rawPosition: -1 | 0 | 1 = tick.price > highest ? 1 : tick.price < lowest ? -1 : 0;
    const position: -1 | 0 | 1 = compressed ? rawPosition : 0;
    const priorPosition = this.previousPosition;
    this.previousPosition = position;
    this.acceptedCloses.push(tick.price);
    if (this.acceptedCloses.length > priorRequired) this.acceptedCloses.shift();
    if (priorPosition === undefined) {
      return { type: "HOLD", reason: "baseline-established", confidence: 0, timestamp: tick.timestamp };
    }
    if (!compressed) return { type: "HOLD", reason: "volatility-not-compressed", confidence: 0, timestamp: tick.timestamp };

    const range = highest - lowest;
    const breakoutStrength = range > 0
      ? Math.min(1, Math.abs(tick.price - (rawPosition === 1 ? highest : rawPosition === -1 ? lowest : tick.price)) / range)
      : 0;
    const compressionStrength = Math.min(1, Math.max(0, (this.compressionRatio - volRatio) / this.compressionRatio));
    const confidence = Math.min(1, breakoutStrength * 0.7 + compressionStrength * 0.3);
    if (priorPosition <= 0 && position === 1) {
      if (!automaticPaperConfidenceAllowsAction(confidence)) {
        return { type: "HOLD", reason: "confidence-below-paper-action-gate", confidence: 0, timestamp: tick.timestamp };
      }
      return { type: "BUY", reason: "compressed-volatility-broke-above-channel", confidence, timestamp: tick.timestamp };
    }
    if (priorPosition >= 0 && position === -1 && context.positionQuantity > 0) {
      if (!automaticPaperConfidenceAllowsAction(confidence)) {
        return { type: "HOLD", reason: "confidence-below-paper-action-gate", confidence: 0, timestamp: tick.timestamp };
      }
      return { type: "SELL", reason: "compressed-volatility-broke-below-channel-held-spot", confidence, timestamp: tick.timestamp };
    }
    return { type: "HOLD", reason: position === -1 ? "downside-breakout-without-spot-holdings" : "compressed-no-transition", confidence: 0, timestamp: tick.timestamp };
  }

  reset(): void { this.previousPosition = undefined; this.lastTimestamp = undefined; this.lastMarket = undefined; this.acceptedCloses.length = 0; }
}
