import { SPOT_SCALE, evaluateSpotEntry, evaluateSpotExit, spotContextBlock, type SpotContext, type SpotFeasibility, type SpotOrderBlock } from "./spot-order-feasibility";

/**
 * Turns target amounts for several KRW spot markets into the orders of one round. Pure and without authority, like the check it is built on: it decides no
 * target, no limit and no price, and it sends nothing. Every order still needs Risk, TradePermission and the execution boundary.
 *
 * One round is planned from what is held and what cash is free NOW. Money from the sells of this round is never spent in the same round: the caller plans again
 * after the fills are known, which is also how partial fills and refused orders are handled. A target that cannot be reached is reported with its reason; it is
 * not resized, and its money is kept back from the markets after it. A target that should no longer hold money has to be taken out by the caller.
 */
export interface SpotTargetLeg {
  readonly market: string;
  /** Wanted value in KRW; 0 sells everything. */
  readonly targetRaw: bigint;
  readonly positionRaw: bigint;
  /** Needed for a buy: see SpotEntryRequest. */
  readonly stopPriceRaw: bigint | null;
  readonly latestExitAtMs: number;
  /** null when the market's rules, state or quote could not be read. */
  readonly context: SpotContext | null;
}

export interface SpotRebalanceInput {
  readonly freeCashRaw: bigint;
  /** In order of priority. The first buy the cash cannot cover stops the ones after it. All contexts must carry the same time. */
  readonly legs: readonly SpotTargetLeg[];
  /** A difference from the target up to this value is left alone. Selling everything ignores it. */
  readonly toleranceRaw: bigint;
  readonly maxSlippageBps: bigint;
  /** Orders allowed in this round, sells first. */
  readonly maxOrders: number;
}

export type SpotLegOutcome =
  | { readonly market: string; readonly status: "ORDER"; readonly side: "BUY" | "SELL"; readonly feasible: Extract<SpotFeasibility, { status: "FEASIBLE" }> }
  | { readonly market: string; readonly status: "ON_TARGET" }
  /** Possible, but not in this round. */
  | { readonly market: string; readonly status: "WAITING"; readonly side: "BUY" | "SELL"; readonly reason: "FREE_CASH" | "ORDER_LIMIT" }
  | { readonly market: string; readonly status: "BLOCKED"; readonly side: "BUY" | "SELL" | null; readonly reason: SpotOrderBlock | "MARKET_FACTS_MISSING" };

export interface SpotRebalancePlan {
  /** One outcome for every leg, in the order given. */
  readonly legs: readonly SpotLegOutcome[];
  /** The orders in the order to send them: sells, then buys. */
  readonly orders: readonly Extract<SpotLegOutcome, { status: "ORDER" }>[];
  /** Free cash after the buys of this round, their fees included and the sells not counted. Money kept back for blocked targets is still in it. */
  readonly cashLeftRaw: bigint;
  /** Nothing to send, nothing waiting and nothing blocked. */
  readonly complete: boolean;
}

const object = (value: unknown): boolean => typeof value === "object" && value !== null;
const nonNegative = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n;

export function planSpotRebalance(input: SpotRebalanceInput): SpotRebalancePlan {
  if (!object(input) || !Array.isArray(input.legs as unknown) || !nonNegative(input.freeCashRaw) || !nonNegative(input.toleranceRaw) || !nonNegative(input.maxSlippageBps) || !Number.isSafeInteger(input.maxOrders) || input.maxOrders < 0) throw new Error("SPOT_REBALANCE_INPUT_INVALID");
  if (Array.from(input.legs).some((leg) => !object(leg) || typeof leg.market !== "string" || !nonNegative(leg.targetRaw) || !nonNegative(leg.positionRaw) || (leg.context !== null && !object(leg.context)))) throw new Error("SPOT_REBALANCE_LEG_INVALID");
  if (new Set(input.legs.map((leg) => leg.market)).size !== input.legs.length) throw new Error("SPOT_REBALANCE_MARKET_REPEATED");
  // Each check trusts the time in its own context, so one left over from an earlier round would make old quotes look fresh.
  if (new Set(input.legs.flatMap((leg) => (leg.context === null ? [] : [leg.context.nowMs]))).size > 1) throw new Error("SPOT_REBALANCE_TIMES_DIFFER");

  const outcomes: SpotLegOutcome[] = new Array(input.legs.length), sells: number[] = [], buys: { readonly index: number; readonly missingRaw: bigint; readonly blocked?: true }[] = [];
  const orders: Extract<SpotLegOutcome, { status: "ORDER" }>[] = [];
  const put = (index: number, outcome: SpotLegOutcome): void => { outcomes[index] = Object.freeze(outcome); if (outcome.status === "ORDER") orders.push(outcome); };

  input.legs.forEach((leg, index) => {
    const { market, targetRaw, positionRaw, context } = leg;
    if (positionRaw === 0n && targetRaw === 0n) return put(index, { market, status: "ON_TARGET" });
    // Sells are market orders and need no tick. A buy is checked again with it.
    const reason = context === null ? "MARKET_FACTS_MISSING" : spotContextBlock(market, context, false);
    if (reason !== null) {
      // Without facts the holding has no known value, so the whole target is kept back.
      if (targetRaw > 0n) buys.push({ index, missingRaw: targetRaw, blocked: true });
      return put(index, { market, status: "BLOCKED", side: targetRaw === 0n ? "SELL" : positionRaw === 0n ? "BUY" : null, reason });
    }
    const valueRaw = (positionRaw * context!.quote.bidRaw) / SPOT_SCALE;
    if (targetRaw === 0n || valueRaw > targetRaw + input.toleranceRaw) sells.push(index);
    else if (valueRaw + input.toleranceRaw < targetRaw) buys.push({ index, missingRaw: targetRaw - valueRaw });
    else put(index, { market, status: "ON_TARGET" });
  });

  for (const index of sells) {
    const { market, targetRaw, positionRaw, context } = input.legs[index]!;
    const keepRaw = (targetRaw * SPOT_SCALE) / context!.quote.bidRaw;
    const result = evaluateSpotExit({ market, type: "MARKET", positionRaw, quantityRaw: targetRaw === 0n ? positionRaw : positionRaw - keepRaw }, context!);
    if (result.status === "BLOCKED") put(index, { market, status: "BLOCKED", side: "SELL", reason: result.reason });
    else if (orders.length >= input.maxOrders) put(index, { market, status: "WAITING", side: "SELL", reason: "ORDER_LIMIT" });
    else put(index, { market, status: "ORDER", side: "SELL", feasible: result });
  }

  let cashLeftRaw = input.freeCashRaw, keptBackRaw = 0n, cashEnded = false;
  const keepBack = (missingRaw: bigint): void => { keptBackRaw += missingRaw; if (keptBackRaw > cashLeftRaw) cashEnded = true; };
  for (const { index, missingRaw, blocked } of buys) {
    if (blocked) { keepBack(missingRaw); continue; }
    const { market, positionRaw, stopPriceRaw, latestExitAtMs, context } = input.legs[index]!;
    const result: SpotFeasibility = stopPriceRaw === null
      ? { status: "BLOCKED", reason: "INVALID_INPUT" }
      : evaluateSpotEntry({ market, type: "MARKET", budgetRaw: missingRaw, maxSlippageBps: input.maxSlippageBps, stopPriceRaw, latestExitAtMs, heldRaw: positionRaw }, context!);
    if (result.status === "BLOCKED") { put(index, { market, status: "BLOCKED", side: "BUY", reason: result.reason }); keepBack(missingRaw); continue; }
    const costRaw = result.totalRaw + result.feeRaw;
    if (cashEnded || costRaw > cashLeftRaw - keptBackRaw) { cashEnded = true; put(index, { market, status: "WAITING", side: "BUY", reason: "FREE_CASH" }); }
    else if (orders.length >= input.maxOrders) put(index, { market, status: "WAITING", side: "BUY", reason: "ORDER_LIMIT" });
    else { cashLeftRaw -= costRaw; put(index, { market, status: "ORDER", side: "BUY", feasible: result }); }
  }
  return Object.freeze({ legs: Object.freeze(outcomes), orders: Object.freeze(orders), cashLeftRaw, complete: outcomes.every((o) => o.status === "ON_TARGET") });
}
