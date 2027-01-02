import { SPOT_SCALE, type SpotContext, type SpotOrderBlock } from "./spot-order-feasibility";
import { planSpotRebalance, type SpotLegOutcome, type SpotRebalancePlan, type SpotTargetLeg } from "./spot-rebalance-plan";
import type { SpotExitDecision } from "./spot-exit-decision";

/**
 * One round of orders when several strategies may hold or want the same market.
 *
 * Adding their targets together is not safe: a stop of one strategy disappears in the amount another one goes on holding. So every strategy keeps its own part
 * of a holding, and a market gets at most one order a round, made from the part of whoever has to act: what must be sold first, then a cut, then one buy.
 * Nothing is netted and no part is ever sold for another strategy.
 *
 * Pure and without authority. Which strategy comes first, every target, stop and limit is the caller's; none has a default. planSpotRebalance makes the orders.
 */
export interface SpotStrategySlice {
  readonly strategyId: string;
  readonly market: string;
  /** What this strategy bought here and has not sold. The caller keeps it from the fills: see shareSpotSale. */
  readonly heldRaw: bigint;
  /** What decideSpotExit said about this part. */
  readonly exit: SpotExitDecision;
  /** Wanted value of this part in KRW; null changes nothing. Not looked at on EXIT or UNKNOWN. */
  readonly targetRaw: bigint | null;
  /** Needed for a buy. */
  readonly stopPriceRaw: bigint | null;
  readonly latestExitAtMs: number;
}

export interface SpotStrategyMarket {
  readonly market: string;
  /** What the account holds, as the venue says. */
  readonly positionRaw: bigint;
  /** Whether an order is open or its result unknown. null when that is not known, which counts as true. */
  readonly orderInFlight: boolean | null;
  /** The value all strategies together may hold here after a buy. */
  readonly maxHoldingRaw: bigint;
  readonly context: SpotContext | null;
}

export interface SpotStrategyInput {
  /** In order of priority, over all markets. */
  readonly slices: readonly SpotStrategySlice[];
  /** Every market with a holding or a slice, each once. */
  readonly markets: readonly SpotStrategyMarket[];
  readonly freeCashRaw: bigint;
  readonly toleranceRaw: bigint;
  readonly maxSlippageBps: bigint;
  readonly maxOrders: number;
}

export type SpotSliceOutcome = { readonly strategyId: string; readonly market: string } & (
  /** In the order of this market, if the plan has one: `plan.legs[leg]` says what became of it. */
  | { readonly status: "PLANNED"; readonly leg: number }
  | { readonly status: "NOTHING" }
  /** Asked again next round. */
  | { readonly status: "WAITING"; readonly reason: "ORDER_IN_FLIGHT" | "SALE_FIRST" | "OTHER_STRATEGY_FIRST" }
  | { readonly status: "BLOCKED"; readonly reason: SpotOrderBlock | "MARKET_FACTS_MISSING" | "STOP_MISSING" | "PARTS_DIFFER" | "EXIT_UNKNOWN" | "SALE_BLOCKED" | "HOLDING_LIMIT" });
type Waiting = Extract<SpotSliceOutcome, { status: "WAITING" }>["reason"];
type Blocked = Extract<SpotSliceOutcome, { status: "BLOCKED" }>["reason"];

export interface SpotStrategyPlan {
  /** One for every slice, in the order given. */
  readonly slices: readonly SpotSliceOutcome[];
  readonly plan: SpotRebalancePlan;
  /** For every leg of the plan the strategies whose parts it is made of, and what a sale of whole parts sells; null for a cut or a buy of one part. */
  readonly legs: readonly { readonly market: string; readonly strategyIds: readonly string[]; readonly saleRaw: bigint | null }[];
  /** Markets whose holding is not the sum of its parts: position minus parts. Nothing is bought there. */
  readonly differences: readonly { readonly market: string; readonly differenceRaw: bigint }[];
  /** Nothing to send, nothing waiting, nothing blocked and no difference. */
  readonly complete: boolean;
}

const object = (value: unknown): boolean => typeof value === "object" && value !== null;
const nonNegative = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n;
const text = (value: unknown): boolean => typeof value === "string" && value.length > 0;
const sum = (values: readonly bigint[]): bigint => values.reduce((a, b) => a + b, 0n);
const fail = (code: string): never => { throw new Error(`SPOT_STRATEGIES_${code}`); };

export function planSpotStrategies(input: SpotStrategyInput): SpotStrategyPlan {
  if (!object(input) || !Array.isArray(input.slices as unknown) || !Array.isArray(input.markets as unknown)) fail("INPUT_INVALID");
  const { toleranceRaw, maxSlippageBps } = input;
  if (Array.from(input.slices).some((s) => !object(s) || !text(s.strategyId) || !text(s.market) || !nonNegative(s.heldRaw) || !object(s.exit) || !["FLAT", "HOLD", "EXIT", "UNKNOWN"].includes(s.exit.action)
    || (s.targetRaw !== null && !nonNegative(s.targetRaw)) || (s.exit.action === "FLAT" && s.heldRaw !== 0n))) fail("SLICE_INVALID");
  if (Array.from(input.markets).some((m) => !object(m) || !text(m.market) || !nonNegative(m.positionRaw) || ![true, false, null].includes(m.orderInFlight) || !nonNegative(m.maxHoldingRaw) || (m.context !== null && !object(m.context)))) fail("MARKET_INVALID");
  if (new Set(input.markets.map((m) => m.market)).size !== input.markets.length) fail("MARKET_REPEATED");
  if (new Set(input.slices.map((s) => JSON.stringify([s.strategyId, s.market]))).size !== input.slices.length) fail("SLICE_REPEATED");
  if (input.slices.some((s) => !input.markets.some((m) => m.market === s.market))) fail("MARKET_MISSING");

  const outcomes: SpotSliceOutcome[] = new Array(input.slices.length), differences: { market: string; differenceRaw: bigint }[] = [];
  const chosen: { readonly rank: number; readonly parts: readonly number[]; readonly leg: SpotTargetLeg }[] = [];
  const put = (index: number, outcome: { status: "NOTHING" } | { status: "PLANNED"; leg: number } | { status: "WAITING"; reason: Waiting } | { status: "BLOCKED"; reason: Blocked }): void => {
    const { strategyId, market } = input.slices[index]!; outcomes[index] = Object.freeze({ strategyId, market, ...outcome });
  };
  // What the planner would do with one leg when cash is no obstacle. The same code decides here and in the plan, so the two cannot disagree.
  const probe = (leg: SpotTargetLeg): SpotLegOutcome => planSpotRebalance({ freeCashRaw: leg.targetRaw, legs: [leg], toleranceRaw, maxSlippageBps, maxOrders: 1 }).legs[0]!;

  for (const { market, positionRaw, orderInFlight, maxHoldingRaw, context } of input.markets) {
    const all = input.slices.flatMap((s, index) => (s.market === market ? [index] : [])), held = (index: number): bigint => input.slices[index]!.heldRaw;
    const differenceRaw = positionRaw - sum(all.map(held));
    if (differenceRaw !== 0n) differences.push(Object.freeze({ market, differenceRaw }));
    const selling = all.filter((i) => input.slices[i]!.exit.action === "EXIT" && held(i) > 0n), rest = all.filter((i) => !selling.includes(i));
    const unknown = rest.filter((i) => input.slices[i]!.exit.action === "UNKNOWN"), wanting = rest.filter((i) => !unknown.includes(i) && input.slices[i]!.exit.action !== "EXIT" && input.slices[i]!.targetRaw !== null);
    for (const i of rest) put(i, { status: "NOTHING" });
    if (orderInFlight !== false) { for (const i of [...selling, ...wanting, ...unknown]) put(i, { status: "WAITING", reason: "ORDER_IN_FLIGHT" }); continue; }
    for (const i of unknown) put(i, { status: "BLOCKED", reason: "EXIT_UNKNOWN" });

    const legOf = (i: number): SpotTargetLeg => { const s = input.slices[i]!; return { market, targetRaw: s.targetRaw!, positionRaw: s.heldRaw, stopPriceRaw: s.stopPriceRaw, latestExitAtMs: s.latestExitAtMs, context }; };
    let taken: Waiting | null = null, noBuy: Blocked | null = differenceRaw !== 0n ? "PARTS_DIFFER" : unknown.length > 0 ? "EXIT_UNKNOWN" : null;
    const take = (rank: number, parts: readonly number[], leg: SpotTargetLeg, others: Waiting): void => { taken = others; chosen.push({ rank, parts, leg }); };

    if (selling.length > 0) {
      // When less is held than the parts say, what the others claim stays untouched: a sale already filled but not yet booked must not be sold a second time.
      const leftForSaleRaw = positionRaw - sum(rest.map(held));
      for (let count = selling.length; count > 0 && taken === null; count -= 1) {
        const parts = selling.slice(0, count), wantedRaw = sum(parts.map(held)), saleRaw = wantedRaw < leftForSaleRaw ? wantedRaw : leftForSaleRaw;
        if (saleRaw <= 0n) { for (const i of parts) put(i, { status: "BLOCKED", reason: "PARTS_DIFFER" }); break; }
        const leg: SpotTargetLeg = { market, targetRaw: 0n, positionRaw: saleRaw, stopPriceRaw: null, latestExitAtMs: 0, context }, result = probe(leg);
        if (result.status === "ORDER") take(0, parts, leg, "SALE_FIRST");
        // Too much for one order: fewer parts at once, the others next round.
        else if (result.status === "BLOCKED" && result.reason === "ABOVE_MAXIMUM_TOTAL" && count > 1) put(selling[count - 1]!, { status: "WAITING", reason: "OTHER_STRATEGY_FIRST" });
        else {
          const reason = (result as Extract<SpotLegOutcome, { status: "BLOCKED" }>).reason; for (const i of parts) put(i, { status: "BLOCKED", reason });
          // A rest too small to be sold alone does not stop the others. It is sold with the next part that has to go.
          if (reason !== "BELOW_MINIMUM_TOTAL" || count < selling.length) noBuy ??= "SALE_BLOCKED";
          break;
        }
      }
    }
    // Two passes, so that a cut of any strategy comes before a buy of any other.
    const wants = wanting.map((i) => ({ i, result: probe(legOf(i)) })), sells = (r: SpotLegOutcome): boolean => r.status === "ORDER" && r.side === "SELL";
    for (const { i, result } of [...wants.filter((w) => sells(w.result)), ...wants.filter((w) => !sells(w.result))]) {
      if (result.status === "BLOCKED") put(i, { status: "BLOCKED", reason: result.side === "BUY" && result.reason === "INVALID_INPUT" && input.slices[i]!.stopPriceRaw === null ? "STOP_MISSING" : result.reason });
      if (result.status !== "ORDER") continue;
      if (taken !== null) put(i, { status: "WAITING", reason: taken });
      else if (result.side === "SELL" && differenceRaw === 0n) take(1, [i], legOf(i), "SALE_FIRST");
      else if (result.side === "SELL") put(i, { status: "BLOCKED", reason: "PARTS_DIFFER" });
      else if (noBuy !== null) put(i, { status: "BLOCKED", reason: noBuy });
      else if ((positionRaw * context!.quote.bidRaw) / SPOT_SCALE + result.feasible.totalRaw > maxHoldingRaw) put(i, { status: "BLOCKED", reason: "HOLDING_LIMIT" });
      else take(1, [i], legOf(i), "OTHER_STRATEGY_FIRST");
    }
  }

  // What must be sold comes before every cut, so a small number of orders cannot be used up by cuts. After that the priority of the strategies counts.
  chosen.sort((a, b) => a.rank - b.rank || a.parts[0]! - b.parts[0]!);
  chosen.forEach(({ parts }, leg) => { for (const i of parts) put(i, { status: "PLANNED", leg }); });
  const plan = planSpotRebalance({ freeCashRaw: input.freeCashRaw, legs: chosen.map((c) => c.leg), toleranceRaw, maxSlippageBps, maxOrders: input.maxOrders });
  const legs = chosen.map(({ parts, leg }) => Object.freeze({ market: leg.market, strategyIds: Object.freeze(parts.map((i) => input.slices[i]!.strategyId)), saleRaw: leg.targetRaw === 0n ? leg.positionRaw : null }));
  return Object.freeze({ slices: Object.freeze(outcomes), plan, legs: Object.freeze(legs), differences: Object.freeze(differences), complete: outcomes.every((o) => o.status === "NOTHING") && differences.length === 0 });
}

/**
 * Who sold how much of a filled sell. The parts are used up in the order given, so at most one of them is left incomplete and small rests do not multiply.
 * Every part gets the average price of the fill.
 */
export function shareSpotSale(soldRaw: bigint, parts: readonly { readonly strategyId: string; readonly heldRaw: bigint }[]): readonly { readonly strategyId: string; readonly soldRaw: bigint }[] {
  if (!nonNegative(soldRaw) || !Array.isArray(parts as unknown) || Array.from(parts).some((p) => !object(p) || !text(p.strategyId) || !nonNegative(p.heldRaw)) || new Set(parts.map((p) => p.strategyId)).size !== parts.length) fail("SALE_INVALID");
  if (soldRaw > sum(parts.map((p) => p.heldRaw))) fail("SALE_ABOVE_PARTS");
  let leftRaw = soldRaw;
  return Object.freeze(parts.map(({ strategyId, heldRaw }) => { const mineRaw = heldRaw < leftRaw ? heldRaw : leftRaw; leftRaw -= mineRaw; return Object.freeze({ strategyId, soldRaw: mineRaw }); }));
}
