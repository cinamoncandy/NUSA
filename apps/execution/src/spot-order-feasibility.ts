/**
 * Can this decision be sent to a KRW spot market as an order, and can the position it opens be sold again?
 *
 * Pure and without authority: it reads no clock, calls no network, places nothing and approves nothing. It only blocks, or shapes an order that the
 * venue's published rules accept. Risk, TradePermission and the execution boundary still decide on their own. Anything unknown or stale blocks,
 * but a market sell does not ask for a tick, a warning or a caution.
 *
 * Every price, quantity and KRW amount is a bigint scaled by SPOT_SCALE (1e-8), so no rounding happens in floating point.
 */
export const SPOT_SCALE = 100_000_000n;
const PPM = 1_000_000n, BPS = 10_000n;

export type SpotOrderBlock =
  | "INVALID_INPUT" | "MARKET_MISMATCH" | "BOOK_INVALID"
  | "RULES_STALE" | "MARKET_STATE_STALE" | "QUOTE_STALE"
  | "QUANTITY_STEP_UNKNOWN" | "TICK_UNKNOWN" | "TICK_RULE_CONFLICT"
  | "MARKET_WARNING" | "MARKET_CAUTION" | "TRADING_ENDS_BEFORE_EXIT" | "TRADING_ENDED"
  | "BELOW_MINIMUM_TOTAL" | "ABOVE_MAXIMUM_TOTAL" | "STOP_ALREADY_REACHED"
  | "UNSELLABLE_AT_STOP" | "EXCEEDS_POSITION" | "REMAINDER_UNSELLABLE";

/** `tickRaw` applies from `minPriceRaw` upwards. Order of the list does not matter. */
export interface SpotTickBand { readonly minPriceRaw: bigint; readonly tickRaw: bigint; }

export interface SpotVenueRules {
  readonly market: string;
  readonly tickBands: readonly SpotTickBand[];
  /** The venue's own tick for this market now, when it publishes one. It must agree with the bands. */
  readonly currentTickRaw?: bigint;
  /** null when the venue does not state it: every order is then blocked, never guessed. */
  readonly quantityStepRaw: bigint | null;
  readonly minTotalRaw: bigint;
  readonly maxTotalRaw: bigint;
  /** Fee of one side in parts per million: 0.05 percent is 500. */
  readonly feePpm: bigint;
  readonly observedAtMs: number;
}

export interface SpotMarketState {
  readonly market: string;
  /** The venue's investment warning (유의 종목). */
  readonly warning: boolean;
  /** Names of the venue's active caution flags (주의 종목). */
  readonly cautions: readonly string[];
  /** Announced end of trading, or null when none is announced. */
  readonly tradingEndsAtMs: number | null;
  readonly observedAtMs: number;
}

export interface SpotQuote { readonly market: string; readonly bidRaw: bigint; readonly askRaw: bigint; readonly observedAtMs: number; }

/** The caller states every limit. There are no defaults, so no threshold is chosen here. */
export interface SpotFeasibilityPolicy {
  readonly maxRulesAgeMs: number;
  readonly maxMarketStateAgeMs: number;
  readonly maxQuoteAgeMs: number;
  /** Caution flags that stop a new buy. An empty list is an explicit choice. */
  readonly blockingCautions: readonly string[];
}

export interface SpotContext {
  readonly rules: SpotVenueRules;
  readonly state: SpotMarketState;
  readonly quote: SpotQuote;
  readonly policy: SpotFeasibilityPolicy;
  readonly nowMs: number;
}

export interface SpotEntryRequest {
  readonly market: string;
  readonly type: "LIMIT" | "MARKET";
  /** All cash this buy may use, fee included. */
  readonly budgetRaw: bigint;
  /** LIMIT only: the highest price to pay. */
  readonly limitPriceRaw?: bigint;
  /** MARKET only: how much worse than the ask a fill may be, in basis points. The position must stay sellable even then. */
  readonly maxSlippageBps?: bigint;
  /** The price at which the strategy gives up. The position must still be sellable at the highest valid price not above it: a bid is never between two ticks. */
  readonly stopPriceRaw: bigint;
  /** The latest time the strategy may still hold the position. */
  readonly latestExitAtMs: number;
  /** What is held of this market already. It is sold together with the new part, so it counts at the stop. Left out means nothing. */
  readonly heldRaw?: bigint;
}

export interface SpotExitRequest {
  readonly market: string;
  readonly type: "LIMIT" | "MARKET";
  readonly positionRaw: bigint;
  readonly quantityRaw: bigint;
  /** LIMIT only: the lowest price to accept. */
  readonly limitPriceRaw?: bigint;
}

export interface SpotOrderShape {
  readonly market: string;
  readonly side: "BUY" | "SELL";
  readonly type: "LIMIT" | "MARKET";
  /** LIMIT only. */
  readonly priceRaw: bigint | null;
  /** null for a market buy, which is ordered by amount. */
  readonly quantityRaw: bigint | null;
  /** Market buy only: the KRW amount without the fee. */
  readonly amountRaw: bigint | null;
}

export type SpotFeasibility =
  | { readonly status: "BLOCKED"; readonly reason: SpotOrderBlock }
  | {
    readonly status: "FEASIBLE";
    readonly order: SpotOrderShape;
    /** The quantity this order trades; for a market buy the least it can buy within the stated slippage. */
    readonly quantityRaw: bigint;
    /** KRW value without the fee, at the limit price or at the quote. */
    readonly totalRaw: bigint;
    readonly feeRaw: bigint;
    /** Sell only: what stays unsold because it is smaller than one quantity step. */
    readonly dustRaw: bigint;
  };

const blocked = (reason: SpotOrderBlock): SpotFeasibility => Object.freeze({ status: "BLOCKED" as const, reason });
const positive = (value: unknown): value is bigint => typeof value === "bigint" && value > 0n;
const time = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const floorTo = (value: bigint, step: bigint): bigint => value - (value % step);
const ceilTo = (value: bigint, step: bigint): bigint => (value % step === 0n ? value : value - (value % step) + step);
const ceilDiv = (value: bigint, by: bigint): bigint => (value + by - 1n) / by;
const total = (quantityRaw: bigint, priceRaw: bigint): bigint => (quantityRaw * priceRaw) / SPOT_SCALE;
const fee = (amountRaw: bigint, feePpm: bigint): bigint => ceilDiv(amountRaw * feePpm, PPM);

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const texts = (value: unknown): boolean => Array.isArray(value) && Array.from(value).every((item) => typeof item === "string");
/**
 * Every band is complete, and the bands fit together: each starts at a multiple of its own tick and of the tick below it. Otherwise a price rounded to the
 * tick could land in another band, where it is not valid. Two bands that start at the same price are refused: which one applies there would be a guess.
 */
function bandsValid(bands: unknown): bands is readonly SpotTickBand[] {
  if (!Array.isArray(bands)) return false;
  const all: unknown[] = Array.from(bands); // a hole in the list becomes undefined and is refused
  if (!all.every((band) => object(band) && typeof band["minPriceRaw"] === "bigint" && band["minPriceRaw"] >= 0n && positive(band["tickRaw"]))) return false;
  const sorted = (all as SpotTickBand[]).sort((a, b) => (a.minPriceRaw < b.minPriceRaw ? -1 : a.minPriceRaw > b.minPriceRaw ? 1 : 0));
  return sorted.every((band, i) => band.minPriceRaw % band.tickRaw === 0n
    && (i === 0 || (band.minPriceRaw > sorted[i - 1]!.minPriceRaw && band.minPriceRaw % sorted[i - 1]!.tickRaw === 0n)));
}
/** What the venue's rules must satisfy wherever they are used. An unknown quantity step is reported separately. */
function rulesValid(rules: unknown, priced = true): rules is SpotVenueRules {
  return object(rules) && (!priced || (bandsValid(rules["tickBands"]) && (rules["currentTickRaw"] === undefined || positive(rules["currentTickRaw"])))) && positive(rules["minTotalRaw"]) && positive(rules["maxTotalRaw"]) && rules["maxTotalRaw"] >= rules["minTotalRaw"]
    && typeof rules["feePpm"] === "bigint" && rules["feePpm"] >= 0n && rules["feePpm"] < PPM;
}

/** The tick that applies at a price, or null when no band covers it or a band is broken. */
export function tickAt(bands: readonly SpotTickBand[], priceRaw: bigint): bigint | null {
  if (!bandsValid(bands) || typeof priceRaw !== "bigint") return null;
  let best: SpotTickBand | null = null;
  for (const band of bands) if (band.minPriceRaw <= priceRaw && (best === null || band.minPriceRaw > best.minPriceRaw)) best = band;
  return best === null ? null : best.tickRaw;
}

/** The highest price a bid can have at or below `priceRaw`; null when no band covers it. */
function validPriceBelow(bands: readonly SpotTickBand[], priceRaw: bigint): bigint | null {
  const tick = tickAt(bands, priceRaw);
  return tick === null ? null : floorTo(priceRaw, tick); // the band starts on a multiple of its own tick, so the result stays in it
}

/** Reads a decimal text such as "0.0001" exactly; null when it is not a plain non-negative decimal with at most eight places. */
export function spotRaw(text: string): bigint | null {
  const match = typeof text === "string" ? /^(\d{1,20})(?:\.(\d{1,8}))?$/.exec(text) : null;
  return match === null ? null : BigInt(match[1]!) * SPOT_SCALE + BigInt((match[2] ?? "").padEnd(8, "0"));
}

function fresh(observedAtMs: number, maxAgeMs: number, nowMs: number): boolean {
  return time(observedAtMs) && Number.isSafeInteger(maxAgeMs) && maxAgeMs > 0 && observedAtMs <= nowMs && nowMs - observedAtMs <= maxAgeMs;
}

/** What must hold before any order, buy or sell. A market sell names no price, so a tick that is unknown, broken or contradicted does not matter to it, and nor does a warning or caution that cannot be read: `priced` is then false. */
export function spotContextBlock(market: string, context: SpotContext, priced = true): SpotOrderBlock | null {
  if (!object(context)) return "INVALID_INPUT";
  const { rules, state, quote, policy, nowMs } = context;
  if (!rulesValid(rules, priced) || !object(state) || !object(quote) || !object(policy) || typeof market !== "string") return "INVALID_INPUT";
  if (!time(nowMs) || !/^KRW-[A-Z0-9]+$/.test(market)
    || (priced && (typeof state.warning !== "boolean" || !texts(state.cautions) || !texts(policy.blockingCautions)))
    || (state.tradingEndsAtMs !== null && !time(state.tradingEndsAtMs))) return "INVALID_INPUT";
  if (rules.market !== market || state.market !== market || quote.market !== market) return "MARKET_MISMATCH";
  if (!fresh(rules.observedAtMs, policy.maxRulesAgeMs, nowMs)) return "RULES_STALE";
  if (!fresh(state.observedAtMs, policy.maxMarketStateAgeMs, nowMs)) return "MARKET_STATE_STALE";
  if (!fresh(quote.observedAtMs, policy.maxQuoteAgeMs, nowMs)) return "QUOTE_STALE";
  // One side empty, or a bid above the ask: a fact about the market, not a mistake of the caller.
  if (!positive(quote.bidRaw) || !positive(quote.askRaw) || quote.askRaw < quote.bidRaw) return "BOOK_INVALID";
  if (rules.quantityStepRaw === null || !positive(rules.quantityStepRaw)) return "QUANTITY_STEP_UNKNOWN";
  const tick = tickAt(rules.tickBands, quote.askRaw);
  if (priced && tick === null) return "TICK_UNKNOWN";
  // Best bid and ask can sit in two bands, so the published tick has to match one of them.
  if (priced && rules.currentTickRaw !== undefined && rules.currentTickRaw !== tick && rules.currentTickRaw !== tickAt(rules.tickBands, quote.bidRaw)) return "TICK_RULE_CONFLICT";
  if (state.tradingEndsAtMs !== null && nowMs >= state.tradingEndsAtMs) return "TRADING_ENDED";
  return null;
}

/** A new buy. The limit price is rounded down, the size is what the budget pays for with the fee, and the position must be sellable at the stop. */
export function evaluateSpotEntry(request: SpotEntryRequest, context: SpotContext): SpotFeasibility {
  if (!object(request)) return blocked("INVALID_INPUT");
  const reason = spotContextBlock(request.market, context);
  if (reason !== null) return blocked(reason);
  const { rules, state, quote, policy, nowMs } = context, step = rules.quantityStepRaw!;
  if (!positive(request.budgetRaw) || !positive(request.stopPriceRaw) || !time(request.latestExitAtMs) || request.latestExitAtMs <= nowMs) return blocked("INVALID_INPUT");
  const heldRaw = request.heldRaw === undefined ? 0n : request.heldRaw;
  if (typeof heldRaw !== "bigint" || heldRaw < 0n) return blocked("INVALID_INPUT");
  if (state.warning) return blocked("MARKET_WARNING");
  if (state.cautions.some((flag) => policy.blockingCautions.includes(flag))) return blocked("MARKET_CAUTION");
  if (state.tradingEndsAtMs !== null && request.latestExitAtMs >= state.tradingEndsAtMs) return blocked("TRADING_ENDS_BEFORE_EXIT");

  // A sell meets the bid. With the bid already at the stop, the position would have to be given up as soon as it is bought, below the price it was checked at.
  if (request.stopPriceRaw >= quote.bidRaw) return blocked("STOP_ALREADY_REACHED");

  const stopBidRaw = validPriceBelow(rules.tickBands, request.stopPriceRaw);
  if (stopBidRaw === null) return blocked("TICK_UNKNOWN");

  let priceRaw: bigint | null = null, amountRaw: bigint | null = null, quantityRaw: bigint, totalRaw: bigint;
  if (request.type === "LIMIT") {
    if (!positive(request.limitPriceRaw) || request.maxSlippageBps !== undefined) return blocked("INVALID_INPUT");
    const tick = tickAt(rules.tickBands, request.limitPriceRaw);
    if (tick === null) return blocked("TICK_UNKNOWN");
    priceRaw = floorTo(request.limitPriceRaw, tick);
    if (priceRaw === 0n) return blocked("INVALID_INPUT");
    quantityRaw = floorTo((request.budgetRaw * SPOT_SCALE * PPM) / (priceRaw * (PPM + rules.feePpm)), step);
    totalRaw = total(quantityRaw, priceRaw);
    if (request.stopPriceRaw >= priceRaw) return blocked("INVALID_INPUT");
  } else if (request.type === "MARKET") {
    if (request.limitPriceRaw !== undefined || typeof request.maxSlippageBps !== "bigint" || request.maxSlippageBps < 0n || request.maxSlippageBps >= BPS) return blocked("INVALID_INPUT");
    amountRaw = floorTo((request.budgetRaw * PPM) / (PPM + rules.feePpm), SPOT_SCALE); // whole KRW
    const worstPriceRaw = ceilDiv(quote.askRaw * (BPS + request.maxSlippageBps), BPS);
    quantityRaw = floorTo((amountRaw * SPOT_SCALE) / worstPriceRaw, step);
    totalRaw = amountRaw;
  } else return blocked("INVALID_INPUT");

  if (totalRaw < rules.minTotalRaw) return blocked("BELOW_MINIMUM_TOTAL");
  if (totalRaw > rules.maxTotalRaw) return blocked("ABOVE_MAXIMUM_TOTAL");
  // All of it has to fit in one sell at the stop: the least that can be bought must not be too small, the most must not be too large.
  const atStop = (boughtRaw: bigint): bigint => total(floorTo(heldRaw + boughtRaw, step), stopBidRaw);
  if (quantityRaw === 0n || atStop(quantityRaw) < rules.minTotalRaw) return blocked("UNSELLABLE_AT_STOP");
  // A market buy may fill better than quoted, but above the stop it cannot buy more than its amount is worth there.
  if (atStop(amountRaw === null ? quantityRaw : (amountRaw * SPOT_SCALE) / stopBidRaw) > rules.maxTotalRaw) return blocked("UNSELLABLE_AT_STOP");
  return Object.freeze({
    status: "FEASIBLE" as const,
    order: Object.freeze({ market: request.market, side: "BUY" as const, type: request.type, priceRaw, quantityRaw: request.type === "LIMIT" ? quantityRaw : null, amountRaw }),
    quantityRaw, totalRaw, feeRaw: fee(totalRaw, rules.feePpm), dustRaw: 0n,
  });
}

/**
 * A sell of a held position. Warnings and cautions never stop it. The limit price is rounded up. A partial sell that would leave a remainder too small
 * to sell is blocked: the caller must sell all or less, it is never resized here.
 */
export function evaluateSpotExit(request: SpotExitRequest, context: SpotContext): SpotFeasibility {
  if (!object(request)) return blocked("INVALID_INPUT");
  const reason = spotContextBlock(request.market, context, request.type !== "MARKET");
  if (reason !== null) return blocked(reason);
  const { rules, quote } = context, step = rules.quantityStepRaw!;
  if (!positive(request.positionRaw) || !positive(request.quantityRaw)) return blocked("INVALID_INPUT");
  if (request.quantityRaw > request.positionRaw) return blocked("EXCEEDS_POSITION");

  let priceRaw: bigint | null = null;
  if (request.type === "LIMIT") {
    if (!positive(request.limitPriceRaw)) return blocked("INVALID_INPUT");
    const tick = tickAt(rules.tickBands, request.limitPriceRaw);
    if (tick === null) return blocked("TICK_UNKNOWN");
    priceRaw = ceilTo(request.limitPriceRaw, tick); // the next band starts on a multiple of its own tick, so the result stays valid
  } else if (request.type !== "MARKET" || request.limitPriceRaw !== undefined) return blocked("INVALID_INPUT");

  const quantityRaw = floorTo(request.quantityRaw, step), valueAt = priceRaw ?? quote.bidRaw, totalRaw = total(quantityRaw, valueAt);
  if (totalRaw < rules.minTotalRaw) return blocked("BELOW_MINIMUM_TOTAL");
  if (totalRaw > rules.maxTotalRaw) return blocked("ABOVE_MAXIMUM_TOTAL");
  const leftRaw = request.positionRaw - quantityRaw;
  if (leftRaw >= step && total(floorTo(leftRaw, step), quote.bidRaw) < rules.minTotalRaw) return blocked("REMAINDER_UNSELLABLE");
  return Object.freeze({
    status: "FEASIBLE" as const,
    order: Object.freeze({ market: request.market, side: "SELL" as const, type: request.type, priceRaw, quantityRaw, amountRaw: null }),
    quantityRaw, totalRaw, feeRaw: fee(totalRaw, rules.feePpm), dustRaw: leftRaw < step ? leftRaw : 0n,
  });
}

/** The least cash a limit buy at `priceRaw` needs so that the position can still be sold at `stopPriceRaw`; null when the inputs cannot give one or the order would be too large. */
export function smallestSellableBudget(rules: SpotVenueRules, priceRaw: bigint, stopPriceRaw: bigint): bigint | null {
  if (!rulesValid(rules)) return null;
  const step = rules.quantityStepRaw, tick = positive(priceRaw) ? tickAt(rules.tickBands, priceRaw) : null;
  if (step === null || !positive(step) || tick === null || !positive(stopPriceRaw)) return null;
  const price = floorTo(priceRaw, tick), stopBidRaw = validPriceBelow(rules.tickBands, stopPriceRaw);
  if (stopPriceRaw >= price || stopBidRaw === null || stopBidRaw === 0n) return null;
  const quantityRaw = ceilTo(ceilDiv(rules.minTotalRaw * SPOT_SCALE, stopBidRaw), step);
  if (total(quantityRaw, price) > rules.maxTotalRaw) return null;
  return ceilDiv(quantityRaw * price * (PPM + rules.feePpm), SPOT_SCALE * PPM);
}
