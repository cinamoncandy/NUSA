import { SPOT_SCALE, evaluateSpotEntry, spotContextBlock, tickAt, type SpotContext, type SpotFeasibility, type SpotOrderBlock } from "./spot-order-feasibility";

/**
 * How much may a market buy spend, so that selling everything at the stop loses no more than the stated limits?
 *
 * Pure and without authority: it chooses no limit, no stop and no strategy, sends nothing and approves nothing. Every limit comes from the caller and none has
 * a default. The size is only ever cut: when the limits allow less than the venue accepts or less than can be sold at the stop, the buy is blocked, never raised
 * to the minimum. Risk, TradePermission and the execution boundary still decide on their own.
 *
 * All prices, quantities and KRW amounts are bigints scaled by SPOT_SCALE.
 */
const PPM = 1_000_000n, BPS = 10_000n;

export interface SpotBookLevel { readonly priceRaw: bigint; readonly quantityRaw: bigint; }

/** The resting orders the quote was taken from: best price first, same market, same observation. */
export interface SpotBook {
  readonly market: string;
  readonly asks: readonly SpotBookLevel[];
  readonly bids: readonly SpotBookLevel[];
  readonly observedAtMs: number;
}

/** What may be used and lost. Amounts are KRW; notional amounts are without the fee, losses are with both fees. */
export interface SpotEntryLimits {
  readonly freeCashRaw: bigint;
  readonly maxOrderRaw: bigint;
  /** Value of this market's whole holding, at the bid, after the buy. */
  readonly maxPositionRaw: bigint;
  /** What may still be added over all markets. */
  readonly exposureLeftRaw: bigint;
  /** What this whole position may lose against all that was paid for it. */
  readonly maxLossRaw: bigint;
  /** What the account may still lose from now on, with the losses of the other open positions at their stops already taken off. */
  readonly lossLeftRaw: bigint;
}
export type SpotEntryLimitName = "FREE_CASH" | "MAX_ORDER" | "MAX_POSITION" | "EXPOSURE_LEFT" | "MAX_LOSS" | "LOSS_LEFT" | "ENTRY_DEPTH" | "EXIT_DEPTH" | "VENUE_MAXIMUM";

export interface SpotEntrySizeRequest {
  readonly market: string;
  /** null when the strategy has none. A loss without a stop has no limit, so there is no size. */
  readonly stopPriceRaw: bigint | null;
  readonly latestExitAtMs: number;
  /** How much worse than the ask a fill may be. */
  readonly maxSlippageBps: bigint;
  /** How far below the stop the sell may be filled on average. The limits hold up to here. */
  readonly exitSlippageBps: bigint;
  /** A worse exit to report. It limits nothing, and whether the position can still be sold there is not checked: a stop is not a guarantee. */
  readonly gapBps: bigint;
  /** The part of the resting orders this buy, and a sell of everything, may use. */
  readonly maxDepthShareBps: bigint;
  readonly heldRaw: bigint;
  /** All KRW paid for what is held, fees included; 0 when nothing is held. */
  readonly heldCostRaw: bigint;
  readonly limits: SpotEntryLimits;
}

export type SpotEntrySize =
  /** `limit` names what left too little room; null when no limit is the cause. */
  | { readonly status: "BLOCKED"; readonly reason: SpotOrderBlock | "STOP_MISSING" | "BOOK_MISMATCH" | "NO_ROOM"; readonly limit: SpotEntryLimitName | null }
  | {
    readonly status: "SIZED";
    /** Cash for SpotEntryRequest.budgetRaw, fee included. */
    readonly budgetRaw: bigint;
    /** The same size as SpotTargetLeg.targetRaw: what is held, at the bid, and the budget. */
    readonly targetRaw: bigint;
    readonly boundBy: SpotEntryLimitName;
    readonly feasible: Extract<SpotFeasibility, { status: "FEASIBLE" }>;
    /** Loss of the whole position against all that was paid, when everything is bought at the worst price and sold at the worst counted exit. */
    readonly lossAtStopRaw: bigint;
    /** The same with the exit `gapBps` below the stop. It can be larger than every limit. */
    readonly lossAtGapRaw: bigint;
  };

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const nonNegative = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n;
const ceilDiv = (value: bigint, by: bigint): bigint => (value + by - 1n) / by;
const blocked = (reason: Extract<SpotEntrySize, { status: "BLOCKED" }>["reason"], limit: SpotEntryLimitName | null = null): SpotEntrySize => Object.freeze({ status: "BLOCKED" as const, reason, limit });

/** Every level complete, and each worse than the one before it. */
function levelsValid(levels: unknown, worse: (next: bigint, last: bigint) => boolean): levels is readonly SpotBookLevel[] {
  if (!Array.isArray(levels) || levels.length === 0) return false;
  const all: unknown[] = Array.from(levels);
  return all.every((level, i) => object(level) && nonNegative(level["priceRaw"]) && level["priceRaw"] > 0n && nonNegative(level["quantityRaw"]) && level["quantityRaw"] > 0n
    && (i === 0 || worse(level["priceRaw"], (all[i - 1] as SpotBookLevel).priceRaw)));
}

export function sizeSpotEntry(request: SpotEntrySizeRequest, context: SpotContext, book: SpotBook): SpotEntrySize {
  if (!object(request) || !object(request.limits)) return blocked("INVALID_INPUT");
  const { market, stopPriceRaw, latestExitAtMs, maxSlippageBps, exitSlippageBps, gapBps, maxDepthShareBps, heldRaw, heldCostRaw, limits } = request;
  const reason = spotContextBlock(market, context);
  if (reason !== null) return blocked(reason);
  const below = (value: unknown): boolean => nonNegative(value) && value < BPS;
  if (!below(maxSlippageBps) || !below(exitSlippageBps) || !below(gapBps) || gapBps < exitSlippageBps || !nonNegative(maxDepthShareBps) || maxDepthShareBps === 0n || maxDepthShareBps > BPS
    || !nonNegative(heldRaw) || !nonNegative(heldCostRaw) || (heldRaw === 0n) !== (heldCostRaw === 0n)
    || ![limits.freeCashRaw, limits.maxOrderRaw, limits.maxPositionRaw, limits.exposureLeftRaw, limits.maxLossRaw, limits.lossLeftRaw].every(nonNegative)) return blocked("INVALID_INPUT");
  if (stopPriceRaw === null) return blocked("STOP_MISSING");
  const { rules, quote } = context, stepRaw = rules.quantityStepRaw!;
  if (!object(book) || !levelsValid(book.asks, (next, last) => next > last) || !levelsValid(book.bids, (next, last) => next < last)) return blocked("BOOK_INVALID");
  if (book.market !== market || book.observedAtMs !== quote.observedAtMs || book.asks[0]!.priceRaw !== quote.askRaw || book.bids[0]!.priceRaw !== quote.bidRaw) return blocked("BOOK_MISMATCH");

  // A sell meets the bid: with the bid at the stop the position would have to be given up as soon as it is bought.
  if (!nonNegative(stopPriceRaw) || stopPriceRaw === 0n) return blocked("INVALID_INPUT");
  if (stopPriceRaw >= quote.bidRaw) return blocked("STOP_ALREADY_REACHED");
  const stopTickRaw = tickAt(rules.tickBands, stopPriceRaw);
  if (stopTickRaw === null) return blocked("TICK_UNKNOWN");
  const stopBidRaw = stopPriceRaw - (stopPriceRaw % stopTickRaw); // the highest price a bid can have there, as in the entry check

  const fee = (amountRaw: bigint): bigint => ceilDiv(amountRaw * rules.feePpm, PPM), value = (quantityRaw: bigint, priceRaw: bigint): bigint => (quantityRaw * priceRaw) / SPOT_SCALE;
  const worstPriceRaw = ceilDiv(quote.askRaw * (BPS + maxSlippageBps), BPS);
  const exitAt = (belowStopBps: bigint): bigint => (stopBidRaw * (BPS - belowStopBps)) / BPS;
  const proceeds = (quantityRaw: bigint, priceRaw: bigint): bigint => { const grossRaw = value(quantityRaw - (quantityRaw % stepRaw), priceRaw); return grossRaw - fee(grossRaw); };
  const heldValueRaw = value(heldRaw, quote.bidRaw);
  const share = (raw: bigint): bigint => (raw * maxDepthShareBps) / BPS;
  const buyableRaw = share(book.asks.reduce((sum, l) => (l.priceRaw <= worstPriceRaw ? sum + value(l.quantityRaw, l.priceRaw) : sum), 0n));
  const lowestBidRaw = ceilDiv(quote.bidRaw * (BPS - exitSlippageBps), BPS);
  const sellableRaw = share(book.bids.reduce((sum, l) => (l.priceRaw >= lowestBidRaw ? sum + l.quantityRaw : sum), 0n));
  // The worst fill buys the least; the buy and the later sell are both cut to a whole step.
  const leastBought = (amountRaw: bigint): bigint => { const q = (amountRaw * SPOT_SCALE) / worstPriceRaw; return q - (q % stepRaw); };
  const leastBack = (amountRaw: bigint): bigint => proceeds(heldRaw + leastBought(amountRaw), exitAt(exitSlippageBps));

  // Each limit is a yes or no for an amount without the fee.
  const fits: readonly (readonly [SpotEntryLimitName, (amountRaw: bigint) => boolean])[] = [
    ["FREE_CASH", (a) => a + fee(a) <= limits.freeCashRaw],
    ["MAX_ORDER", (a) => a <= limits.maxOrderRaw],
    ["MAX_POSITION", (a) => heldValueRaw + a <= limits.maxPositionRaw],
    ["EXPOSURE_LEFT", (a) => a <= limits.exposureLeftRaw],
    ["MAX_LOSS", (a) => heldCostRaw + a + fee(a) - leastBack(a) <= limits.maxLossRaw],
    ["LOSS_LEFT", (a) => heldValueRaw + a + fee(a) - leastBack(a) <= limits.lossLeftRaw],
    ["ENTRY_DEPTH", (a) => a <= buyableRaw],
    // The stop comes later, in another book. This only asks that the whole position could be sold as counted if it had to be sold now.
    ["EXIT_DEPTH", (a) => heldRaw + (a * SPOT_SCALE) / quote.askRaw <= sellableRaw],
    // One buy, and one sell of everything at the stop.
    ["VENUE_MAXIMUM", (a) => a <= rules.maxTotalRaw && value(heldRaw, stopBidRaw) + a <= rules.maxTotalRaw],
  ];
  // A whole number of KRW that every limit allows while the next one breaks the binding limit. The amount found is always checked itself. With a coarse
  // quantity step the loss falls a little each time one more step is bought, so a larger amount, sometimes a much larger one, could fit too; it is not looked for.
  let low = -1n, high = rules.maxTotalRaw / SPOT_SCALE + 1n, boundBy: SpotEntryLimitName = "VENUE_MAXIMUM";
  while (high - low > 1n) {
    const middle = (low + high) / 2n, broken = fits.find(([, ok]) => !ok(middle * SPOT_SCALE));
    if (broken === undefined) low = middle; else { high = middle; boundBy = broken[0]; }
  }
  if (low <= 0n) return blocked("NO_ROOM", boundBy);

  const amountRaw = low * SPOT_SCALE, budgetRaw = amountRaw + fee(amountRaw);
  const checkAt = (exitRaw: bigint): SpotFeasibility => evaluateSpotEntry({ market, type: "MARKET", budgetRaw, maxSlippageBps, stopPriceRaw: exitRaw, latestExitAtMs, heldRaw }, context);
  const feasible = checkAt(stopPriceRaw);
  // The limits count a sell down to exitSlippageBps below the stop, so what is bought must still be sellable there too.
  const worst = feasible.status === "BLOCKED" ? feasible : checkAt(exitAt(exitSlippageBps));
  if (feasible.status === "BLOCKED" || worst.status === "BLOCKED") {
    const { reason: why } = worst as Extract<SpotFeasibility, { status: "BLOCKED" }>;
    return blocked(why, why === "BELOW_MINIMUM_TOTAL" || why === "UNSELLABLE_AT_STOP" ? boundBy : null);
  }
  const loss = (belowStopBps: bigint): bigint => heldCostRaw + feasible.totalRaw + feasible.feeRaw - proceeds(heldRaw + feasible.quantityRaw, exitAt(belowStopBps));
  return Object.freeze({ status: "SIZED" as const, budgetRaw, targetRaw: heldValueRaw + budgetRaw, boundBy, feasible, lossAtStopRaw: loss(exitSlippageBps), lossAtGapRaw: loss(gapBps) });
}
