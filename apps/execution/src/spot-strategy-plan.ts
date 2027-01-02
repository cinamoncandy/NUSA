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
 * Pure and without authority. Priority, targets, stops and limits are the caller's; none has a default. planSpotRebalance makes the orders.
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
  /**
   * True while an order is open, its result is unknown, or any of its fills is not yet in `heldRaw` of the slices: a stop that was filled and is not in the books
   * would be sold a second time, out of coins that nobody claims or that another strategy just bought. null when that is not known, which counts as true.
   */
  readonly orderInFlight: boolean | null;
  /** The value all strategies together may hold here after a buy. Unknown counts as 0. */
  readonly maxHoldingRaw: bigint;
  /** `rules.maxTotalRaw` has to be the smaller of the venue's maximum and what Risk allows for one order, or a large sale is planned whole and refused there. */
  readonly context: SpotContext | null;
}

export interface SpotStrategyInput {
  /** The time of this round. The market of a context of another time counts as one without facts. */
  readonly nowMs: number;
  /** In order of priority, over all markets. */
  readonly slices: readonly SpotStrategySlice[];
  /** Every market with a holding or a slice, each once. */
  readonly markets: readonly SpotStrategyMarket[];
  /** Unknown counts as 0: nothing is bought, what has to be sold is. */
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
  /** For every leg of the plan the strategies whose parts it is made of, and how much of what has to go is meant to be sold, before the order rounds it down to whole steps; null for a cut down to a target or a buy. */
  readonly legs: readonly { readonly market: string; readonly strategyIds: readonly string[]; readonly saleRaw: bigint | null }[];
  /** Markets whose holding is not the sum of its parts: position minus parts. Nothing is bought there and nothing cut, a target of 0 included; what has to go still goes. */
  readonly differences: readonly { readonly market: string; readonly differenceRaw: bigint }[];
  /** Nothing to send, nothing waiting, nothing blocked, no difference and no order in flight. */
  readonly complete: boolean;
}

const object = (value: unknown): boolean => typeof value === "object" && value !== null;
const nonNegative = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n;
const text = (value: unknown): boolean => typeof value === "string" && value.length > 0;
const sum = (values: readonly bigint[]): bigint => values.reduce((a, b) => a + b, 0n);
const fail = (code: string): never => { throw new Error(`SPOT_STRATEGIES_${code}`); };

/**
 * How much of a sale too large for one order goes first, the better amount before the other. As much as one order takes, but what stays must be worth a tenth more
 * than the smallest order, so that it can still be sold after a small fall. Where the largest order is not much above the smallest that cannot always be had: then
 * equal pieces, if each is worth that much, and otherwise as much as one order takes, which leaves a rest worth less than the smallest order. All in whole steps.
 */
function piecesOf(saleRaw: bigint, { rules, quote }: SpotContext): readonly bigint[] {
  const step = rules.quantityStepRaw!, whole = (raw: bigint): bigint => raw - (raw % step), up = (a: bigint, b: bigint): bigint => whole((a + b - 1n) / b + step - 1n);
  const allRaw = whole(saleRaw), mostRaw = whole((rules.maxTotalRaw * SPOT_SCALE) / quote.bidRaw), safeRaw = up(rules.minTotalRaw * 11n * SPOT_SCALE, 10n * quote.bidRaw);
  if (mostRaw === 0n) return [];
  const count = (allRaw + mostRaw - 1n) / mostRaw, evenRaw = up(allRaw, count), allButRaw = allRaw - safeRaw;
  return mostRaw >= 2n * safeRaw ? [allButRaw < mostRaw ? allButRaw : mostRaw, mostRaw] : whole(allRaw / count) >= safeRaw ? [evenRaw, mostRaw] : [mostRaw, evenRaw];
}

export function planSpotStrategies(input: SpotStrategyInput): SpotStrategyPlan {
  if (!object(input) || !Array.isArray(input.slices as unknown) || !Array.isArray(input.markets as unknown) || !Number.isSafeInteger(input.nowMs)) fail("INPUT_INVALID");
  if (Array.from(input.slices).some((s) => !object(s) || !text(s.strategyId) || !text(s.market) || !nonNegative(s.heldRaw))) fail("SLICE_INVALID");
  if (Array.from(input.markets).some((m) => !object(m) || !text(m.market) || !nonNegative(m.positionRaw))) fail("MARKET_INVALID");
  if (new Set(input.markets.map((m) => m.market)).size !== input.markets.length) fail("MARKET_REPEATED");
  if (new Set(input.slices.map((s) => JSON.stringify([s.strategyId, s.market]))).size !== input.slices.length) fail("SLICE_REPEATED");
  if (input.slices.some((s) => !input.markets.some((m) => m.market === s.market))) fail("MARKET_MISSING");

  // A strategy that answers nonsense must not hold back the stops of the others. Nor must a market without facts, or a value that only a buy or a cut needs.
  // Everything stops, with an error, only when who holds what, the time or the number of orders is not known.
  const freeCashRaw = nonNegative(input.freeCashRaw) ? input.freeCashRaw : 0n, slippageKnown = nonNegative(input.maxSlippageBps), maxSlippageBps = slippageKnown ? input.maxSlippageBps : 0n;
  const toleranceKnown = nonNegative(input.toleranceRaw), toleranceRaw = toleranceKnown ? input.toleranceRaw : 0n; let inFlight = false;
  const answer = (index: number): SpotExitDecision["action"] => { const { exit, heldRaw } = input.slices[index]!; return object(exit) && (["HOLD", "EXIT"].includes(exit.action) || (exit.action === "FLAT" && heldRaw === 0n)) ? exit.action : "UNKNOWN"; };
  const outcomes: SpotSliceOutcome[] = new Array(input.slices.length), differences: { market: string; differenceRaw: bigint }[] = [];
  const chosen: { readonly rank: number; readonly parts: readonly number[]; readonly leg: SpotTargetLeg }[] = [];
  const put = (index: number, outcome: { status: "NOTHING" } | { status: "PLANNED"; leg: number } | { status: "WAITING"; reason: Waiting } | { status: "BLOCKED"; reason: Blocked }): void => {
    const { strategyId, market } = input.slices[index]!; outcomes[index] = Object.freeze({ strategyId, market, ...outcome });
  };
  // What the planner would do with one leg when cash is no obstacle. The same code decides here and in the plan, so the two cannot disagree.
  const probe = (leg: SpotTargetLeg): SpotLegOutcome => planSpotRebalance({ freeCashRaw: leg.targetRaw, legs: [leg], toleranceRaw, maxSlippageBps, maxOrders: 1 }).legs[0]!;

  for (const { market, positionRaw, orderInFlight, maxHoldingRaw, context: given } of input.markets) {
    const context = object(given) && given!.nowMs === input.nowMs ? given : null;
    const all = input.slices.flatMap((s, index) => (s.market === market ? [index] : [])), held = (index: number): bigint => input.slices[index]!.heldRaw;
    const differenceRaw = positionRaw - sum(all.map(held));
    if (differenceRaw !== 0n) differences.push(Object.freeze({ market, differenceRaw }));
    const selling = all.filter((i) => answer(i) === "EXIT" && held(i) > 0n), rest = all.filter((i) => !selling.includes(i));
    const unknown = rest.filter((i) => answer(i) === "UNKNOWN"), wanting = rest.filter((i) => answer(i) !== "UNKNOWN" && answer(i) !== "EXIT" && input.slices[i]!.targetRaw !== null);
    for (const i of rest) put(i, { status: "NOTHING" });
    if (orderInFlight !== false) { inFlight = true; for (const i of [...selling, ...wanting, ...unknown]) put(i, { status: "WAITING", reason: "ORDER_IN_FLIGHT" }); continue; }
    for (const i of unknown) put(i, { status: "BLOCKED", reason: "EXIT_UNKNOWN" });

    const legOf = (i: number): SpotTargetLeg => { const s = input.slices[i]!; return { market, targetRaw: s.targetRaw!, positionRaw: s.heldRaw, stopPriceRaw: s.stopPriceRaw, latestExitAtMs: s.latestExitAtMs, context }; };
    let taken: Waiting | null = null, noBuy: Blocked | null = differenceRaw !== 0n ? "PARTS_DIFFER" : unknown.length > 0 ? "EXIT_UNKNOWN" : slippageKnown ? null : "INVALID_INPUT";
    const take = (rank: number, parts: readonly number[], leg: SpotTargetLeg, others: Waiting): void => { taken = others; chosen.push({ rank, parts, leg }); };

    // Everything that has to go is one sale. When less is held than the parts say, what the parts that stay claim is not touched. Between parts that all have to go it does not matter whose coins are left.
    if (selling.length > 0) {
      const wantedRaw = sum(selling.map(held)), leftRaw = positionRaw - sum(rest.map(held)), saleRaw = wantedRaw < leftRaw ? wantedRaw : leftRaw;
      const sale = (quantityRaw: bigint): SpotTargetLeg => ({ market, targetRaw: 0n, positionRaw: quantityRaw, stopPriceRaw: null, latestExitAtMs: 0, context });
      const whole = saleRaw > 0n ? probe(sale(saleRaw)) : null, reason: Blocked | null = whole === null ? "PARTS_DIFFER" : whole.status === "BLOCKED" ? whole.reason : null;
      const goesRaw = reason === null ? saleRaw : reason === "ABOVE_MAXIMUM_TOTAL" ? piecesOf(saleRaw, context!).find((quantityRaw) => probe(sale(quantityRaw)).status === "ORDER") : undefined;
      if (goesRaw === undefined) {
        for (const i of selling) put(i, { status: "BLOCKED", reason: reason! });
        // A rest too small to be sold does not stop a buy of the others. It is sold with the next part that has to go.
        if (reason !== "BELOW_MINIMUM_TOTAL") noBuy ??= "SALE_BLOCKED";
      } else {
        // The parts it is made of, from the first one on. When the books are behind, a part may be gone by the time the fill is booked, so every one is named.
        let count = selling.length; if (differenceRaw >= 0n) for (count = 1; sum(selling.slice(0, count).map(held)) < goesRaw; ) count += 1;
        for (const i of selling.slice(count)) put(i, { status: "WAITING", reason: "OTHER_STRATEGY_FIRST" });
        take(0, selling.slice(0, count), sale(goesRaw), "SALE_FIRST");
      }
    }
    // A cut too large for one order goes in pieces too: the target of this round is what is left after the first one.
    const wish = (i: number): { readonly i: number; readonly leg: SpotTargetLeg; readonly result: SpotLegOutcome } => {
      const leg = legOf(i), result = probe(leg);
      if (result.status !== "BLOCKED" || result.side !== "SELL" || result.reason !== "ABOVE_MAXIMUM_TOTAL") return { i, leg, result };
      // The planner rounds down to whole steps. Almost a step on top keeps it this piece also where one unit of KRW is many units of the coin.
      const bidRaw = context!.quote.bidRaw, moreRaw = context!.rules.quantityStepRaw! - 1n;
      for (const pieceRaw of piecesOf(leg.positionRaw - (leg.targetRaw * SPOT_SCALE) / bidRaw, context!)) {
        const first = leg.targetRaw === 0n ? { ...leg, positionRaw: pieceRaw } : { ...leg, targetRaw: ((leg.positionRaw - pieceRaw - moreRaw) * bidRaw + SPOT_SCALE - 1n) / SPOT_SCALE }, part = probe(first);
        if (part.status === "ORDER") return { i, leg: first, result: part };
      }
      return { i, leg, result };
    };
    // Two passes, so that a cut of any strategy comes before a buy of any other.
    const clear = (i: number): boolean => { const { targetRaw } = input.slices[i]!; return nonNegative(targetRaw) && (toleranceKnown || targetRaw === 0n); };
    for (const i of wanting) if (!clear(i)) put(i, { status: "BLOCKED", reason: "INVALID_INPUT" });
    const wants = wanting.filter(clear).map(wish), sells = (r: SpotLegOutcome): boolean => r.status === "ORDER" && r.side === "SELL";
    for (const { i, leg, result } of [...wants.filter((w) => sells(w.result)), ...wants.filter((w) => !sells(w.result))]) {
      if (result.status === "BLOCKED") put(i, { status: "BLOCKED", reason: result.side === "BUY" && result.reason === "INVALID_INPUT" && input.slices[i]!.stopPriceRaw === null ? "STOP_MISSING" : result.reason });
      if (result.status !== "ORDER") continue;
      if (taken !== null) put(i, { status: "WAITING", reason: taken });
      else if (result.side === "SELL" && differenceRaw === 0n) take(1, [i], leg, "SALE_FIRST");
      else if (result.side === "SELL") put(i, { status: "BLOCKED", reason: "PARTS_DIFFER" });
      else if (noBuy !== null) put(i, { status: "BLOCKED", reason: noBuy });
      else if ((positionRaw * context!.quote.bidRaw) / SPOT_SCALE + result.feasible.totalRaw > (nonNegative(maxHoldingRaw) ? maxHoldingRaw : 0n)) put(i, { status: "BLOCKED", reason: "HOLDING_LIMIT" });
      else take(1, [i], leg, "OTHER_STRATEGY_FIRST");
    }
  }

  // What must be sold comes before every cut. After that the priority of the strategies counts.
  chosen.sort((a, b) => a.rank - b.rank || a.parts[0]! - b.parts[0]!);
  chosen.forEach(({ parts }, leg) => { for (const i of parts) put(i, { status: "PLANNED", leg }); });
  const plan = planSpotRebalance({ freeCashRaw, legs: chosen.map((c) => c.leg), toleranceRaw, maxSlippageBps, maxOrders: input.maxOrders });
  const legs = chosen.map(({ parts, leg }) => Object.freeze({ market: leg.market, strategyIds: Object.freeze(parts.map((i) => input.slices[i]!.strategyId)), saleRaw: leg.targetRaw === 0n ? leg.positionRaw : null }));
  return Object.freeze({ slices: Object.freeze(outcomes), plan, legs: Object.freeze(legs), differences: Object.freeze(differences), complete: !inFlight && outcomes.every((o) => o.status === "NOTHING") && differences.length === 0 });
}

/**
 * Who sold how much of a filled sell, and what each gets of the money. The parts are used up in the order given, so at most one of them is left incomplete and
 * small rests do not multiply. Every part gets the average price; what rounding leaves over goes to a later part, so nothing is lost and nothing invented.
 */
export function shareSpotSale(soldRaw: bigint, receivedRaw: bigint, parts: readonly { readonly strategyId: string; readonly heldRaw: bigint }[]): readonly { readonly strategyId: string; readonly soldRaw: bigint; readonly receivedRaw: bigint }[] {
  if (!nonNegative(soldRaw) || !nonNegative(receivedRaw) || (soldRaw === 0n && receivedRaw !== 0n) || !Array.isArray(parts as unknown) || Array.from(parts).some((p) => !object(p) || !text(p.strategyId) || !nonNegative(p.heldRaw)) || new Set(parts.map((p) => p.strategyId)).size !== parts.length) fail("SALE_INVALID");
  if (soldRaw > sum(parts.map((p) => p.heldRaw))) fail("SALE_ABOVE_PARTS");
  const upTo = (quantityRaw: bigint): bigint => (soldRaw === 0n ? 0n : (receivedRaw * quantityRaw) / soldRaw);
  let doneRaw = 0n;
  return Object.freeze(parts.map(({ strategyId, heldRaw }) => {
    const leftRaw = soldRaw - doneRaw, mineRaw = heldRaw < leftRaw ? heldRaw : leftRaw, beforeRaw = doneRaw; doneRaw += mineRaw;
    return Object.freeze({ strategyId, soldRaw: mineRaw, receivedRaw: upTo(doneRaw) - upTo(beforeRaw) });
  }));
}
