import { SPOT_SCALE, spotRaw, type SpotContext, type SpotOrderBlock } from "./spot-order-feasibility";
import { sizeSpotEntry, type SpotBook, type SpotEntrySize } from "./spot-entry-size";
import { decideSpotExit, type SpotExitDecision, type SpotExitReason } from "./spot-exit-decision";
import { planSpotStrategies, type SpotStrategyPlan, type SpotStrategySlice } from "./spot-strategy-plan";

/**
 * From what strategies say to one round of orders: the one shape every strategy answers in, and the step that turns the answers into the parts
 * planSpotStrategies works with. A strategy knows nothing of cash, limits or other strategies; this knows nothing of how a strategy decides.
 *
 * Pure and without authority. It reads no clock, no market and no store, keeps nothing between rounds, and has no default for a limit, a stop or an age.
 * Risk, TradePermission and the execution boundary still decide on their own.
 *
 * A strategy with broken settings or a market with broken facts is its own trouble: it buys nothing, and the sales of all others go on. Only a broken record of
 * who holds what, or broken limits of the account, stop the round with an error. That is an alarm, never "nothing to do".
 */
export interface SpotSignalStop {
  readonly priceRaw: bigint;
  /** Who notices that it is reached: QUOTE, the bid, here in every round; STRATEGY, the strategy itself, for example at a completed close. Then it only sizes the buy. */
  readonly watch: "QUOTE" | "STRATEGY";
}

export type SpotSignal =
  /** Buy for the first time. `entryFromMs` is the earliest moment the rule allows; `holdUntilMs` is when the rule sells at the latest, or null. */
  | { readonly action: "BUY"; readonly signalAtMs: number; readonly entryFromMs: number; readonly stop: SpotSignalStop | null; readonly holdUntilMs: number | null }
  /** Hold this much. 0 sells everything. A buy towards it needs a stop, and this shape has none, so it is always blocked: only cuts and sales come out of it. */
  | { readonly action: "TARGET"; readonly signalAtMs: number; readonly targetRaw: bigint }
  /** WAIT means "could not decide". It is never read as HOLD. */
  | { readonly action: "SELL" | "HOLD" | "WAIT"; readonly signalAtMs: number };

/** What the caller keeps of one strategy in one market. */
export interface SpotSignalPart {
  readonly market: string;
  /** From the fills of this strategy, never from the state of its orders: a market buy at Upbit can end as cancelled and still have bought. */
  readonly heldRaw: bigint;
  /** Kept from the first fill until nothing is held: `opens` of the entry, the time of that fill, and the reason of an EXIT once given. null while nothing is held. */
  readonly opened: { readonly openedAtMs: number; readonly stop: SpotSignalStop | null; readonly holdUntilMs: number | null; readonly exiting: SpotExitReason | null } | null;
  /** `signalAtMs` of the last BUY of which anything was filled. The same signal never buys twice. */
  readonly lastEntrySignalAtMs: number | null;
  readonly signal: SpotSignal | null;
}

export interface SpotSignalStrategy {
  readonly strategyId: string;
  /** false when the rule sells by its stop or its holding time alone; then a missing answer does not put a holding in doubt. */
  readonly sellsBySignal: boolean;
  /** How old an answer about a holding may be. An older one counts as WAIT; an older SELL still sells. */
  readonly maxAnswerAgeMs: number;
  /** How long after `entryFromMs` a buy may still be made. */
  readonly maxEntryDelayMs: number;
  /** For a rule without a longest holding time: how long trading of the market must at least go on for a buy. */
  readonly horizonMs: number;
  readonly maxOrderRaw: bigint;
  /** What one position may lose at its stop. */
  readonly maxLossRaw: bigint;
  readonly parts: readonly SpotSignalPart[];
}

export interface SpotSignalMarket {
  readonly market: string;
  readonly positionRaw: bigint;
  readonly orderInFlight: boolean | null;
  readonly maxHoldingRaw: bigint;
  /** The end of trading, if one is known, and how long before it everything is sold. */
  readonly tradingEndsAtMs: number | null;
  readonly context: SpotContext | null;
  readonly book: SpotBook | null;
}

export interface SpotSignalRound {
  readonly nowMs: number;
  readonly maxQuoteAgeMs: number;
  readonly exitLeadMs: number;
  /** In order of priority. */
  readonly strategies: readonly SpotSignalStrategy[];
  readonly markets: readonly SpotSignalMarket[];
  readonly freeCashRaw: bigint;
  /** What all markets together may be worth after the buys of this round. */
  readonly maxExposureRaw: bigint;
  /** What the account may lose from now on, before anything is taken off for what is held. */
  readonly lossLeftRaw: bigint;
  readonly maxSlippageBps: bigint;
  readonly exitSlippageBps: bigint;
  readonly gapBps: bigint;
  readonly maxDepthShareBps: bigint;
  readonly toleranceRaw: bigint;
  readonly maxOrders: number;
}

type NoEntry = Extract<SpotEntrySize, { status: "BLOCKED" }>["reason"] | SpotOrderBlock | "ROUND_INVALID" | "STRATEGY_INVALID" | "SIGNAL_INVALID" | "SIGNAL_EARLY" | "SIGNAL_LATE" | "SIGNAL_USED" | "MARKET_FACTS_MISSING" | "ORDER_IN_FLIGHT";
export interface SpotSignalOutcome {
  readonly strategyId: string;
  readonly market: string;
  readonly exit: SpotExitDecision;
  /** A buy that was sized. `plan.slices` at the same place says whether it is ordered in this round. */
  readonly entry: { readonly signalAtMs: number; readonly size: Extract<SpotEntrySize, { status: "SIZED" }>; readonly opens: { readonly stop: SpotSignalStop; readonly holdUntilMs: number | null } } | null;
  /** Why a BUY was not sized; null when there was none or it was. */
  readonly noEntry: NoEntry | null;
}
export interface SpotSignalPlan { readonly parts: readonly SpotSignalOutcome[]; readonly plan: SpotStrategyPlan; }

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const nonNegative = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n;
const less = (limitRaw: bigint, usedRaw: bigint): bigint => (limitRaw > usedRaw ? limitRaw - usedRaw : 0n);
const fail = (code: string): never => { throw new Error(`SPOT_SIGNALS_${code}`); };
const stopValid = (stop: unknown): stop is SpotSignalStop => object(stop) && nonNegative(stop["priceRaw"]) && stop["priceRaw"] > 0n && (stop["watch"] === "QUOTE" || stop["watch"] === "STRATEGY");

const settingsValid = (s: SpotSignalStrategy): boolean => typeof (s.sellsBySignal as unknown) === "boolean" && [s.maxAnswerAgeMs, s.maxEntryDelayMs, s.horizonMs].every(time) && [s.maxOrderRaw, s.maxLossRaw].every(nonNegative);

/** What a signal says about a part that is held: sell, go on, or not known. */
function saysExit(part: SpotSignalPart, strategy: SpotSignalStrategy, nowMs: number): boolean | null {
  const { signal, opened } = part, valid = settingsValid(strategy), silent = !valid || strategy.sellsBySignal ? null : false;
  if (!object(signal) || !time(signal.signalAtMs) || signal.signalAtMs > nowMs) return silent;
  // An answer from before the buy says nothing about this holding.
  const late = object(opened) && signal.signalAtMs < opened.openedAtMs;
  if (signal.action === "SELL" || (signal.action === "TARGET" && signal.targetRaw === 0n)) return late ? silent : true;
  if (!["HOLD", "BUY", "TARGET"].includes(signal.action) || !valid || nowMs - signal.signalAtMs > strategy.maxAnswerAgeMs) return silent;
  return false;
}

export function planSpotSignals(round: SpotSignalRound): SpotSignalPlan {
  if (!object(round) || !Array.isArray(round.strategies as unknown) || !Array.isArray(round.markets as unknown) || !time(round.nowMs)) fail("INPUT_INVALID");
  const { nowMs } = round;
  // A limit or a setting that is broken stops the buys of this round and nothing else: a stop does not need it.
  const settled = [round.maxQuoteAgeMs, round.exitLeadMs].every(time) && [round.freeCashRaw, round.maxExposureRaw, round.lossLeftRaw, round.maxSlippageBps, round.exitSlippageBps, round.gapBps, round.maxDepthShareBps, round.toleranceRaw].every(nonNegative) && round.exitSlippageBps < 10_000n;
  for (const s of round.strategies) if (!object(s) || typeof s.strategyId !== "string" || s.strategyId === "" || !Array.isArray(s.parts as unknown)) fail("STRATEGY_INVALID");
  if (new Set(round.strategies.map((s) => s.strategyId)).size !== round.strategies.length) fail("STRATEGY_REPEATED");
  if (round.markets.some((m) => !object(m) || typeof m.market !== "string" || m.market === "" || !nonNegative(m.positionRaw))) fail("MARKET_INVALID");
  if (new Set(round.markets.map((m) => m.market)).size !== round.markets.length) fail("MARKET_REPEATED");
  // Facts that are broken or of another moment are facts that are missing.
  const markets = round.markets.map((m): SpotSignalMarket => ({ ...m, orderInFlight: typeof m.orderInFlight === "boolean" ? m.orderInFlight : null, maxHoldingRaw: nonNegative(m.maxHoldingRaw) ? m.maxHoldingRaw : 0n, context: object(m.context) && m.context.nowMs === nowMs && [m.context.rules, m.context.state, m.context.quote, m.context.policy].every(object) ? m.context : null, book: object(m.book) ? m.book : null }));
  const byMarket = new Map(markets.map((m) => [m.market, m] as const));
  const all = round.strategies.flatMap((strategy) => strategy.parts.map((part) => ({ strategy, part, facts: object(part) && nonNegative(part.heldRaw) ? byMarket.get(part.market) ?? fail("MARKET_MISSING") : fail("PART_INVALID") })));

  // What is held uses up the limits first. A part without a stop, and whatever belongs to no strategy, can lose all it is worth.
  const value = (quantityRaw: bigint, priceRaw: bigint): bigint => (quantityRaw * priceRaw) / SPOT_SCALE;
  const after = (raw: bigint, { rules }: SpotContext): bigint => raw - (raw * rules.feePpm + 999_999n) / 1_000_000n;
  let cashRaw = round.freeCashRaw, exposureRaw = 0n, riskRaw = 0n, held: NoEntry | null = settled ? null : "ROUND_INVALID";
  for (const { market, positionRaw, orderInFlight, context } of markets) {
    // An order without a known end may already have spent any of this.
    if (orderInFlight !== false) held = "ORDER_IN_FLIGHT";
    if (positionRaw === 0n || !settled) continue;
    if (context === null || !nonNegative(context.quote.bidRaw) || !nonNegative(context.rules.feePpm)) { held ??= "MARKET_FACTS_MISSING"; continue; }
    const bidRaw = context.quote.bidRaw, valueRaw = value(positionRaw, bidRaw), own = all.filter(({ part }) => part.market === market && part.heldRaw > 0n); let keptRaw = 0n;
    // Only when the parts are no more than the holding can what they bring at their stops be counted. A stop above the price brings no more than the price.
    if (own.reduce((sum, { part }) => sum + part.heldRaw, 0n) <= positionRaw) for (const { part } of own) if (object(part.opened) && stopValid(part.opened.stop)) {
      const stopRaw = part.opened.stop.priceRaw; keptRaw += after(value(part.heldRaw, ((stopRaw < bidRaw ? stopRaw : bidRaw) * (10_000n - round.exitSlippageBps)) / 10_000n), context);
    }
    exposureRaw += valueRaw; riskRaw += less(valueRaw, keptRaw);
  }

  const slices: SpotStrategySlice[] = [], parts = all.map(({ strategy, part, facts }): SpotSignalOutcome => {
    const { strategyId } = strategy, valid = settingsValid(strategy), { market, heldRaw, opened, signal } = part, { context, book } = facts, sells = heldRaw > 0n ? saysExit(part, strategy, nowMs) : false;
    // Without its memory a holding has no known stop and no known age: only a certain SELL is understood.
    const known = object(opened), stop = known ? opened.stop : null, broken = heldRaw > 0n && (!known || (stop !== null && !stopValid(stop)));
    const exit = decideSpotExit({ market, heldRaw, openedAtMs: known ? opened.openedAtMs : 0, stopPriceRaw: !broken && stop?.watch === "QUOTE" ? stop.priceRaw : null, holdUntilMs: known ? opened.holdUntilMs : null,
      strategyExit: broken && sells !== true ? null : sells, tradingEndsAtMs: facts.tradingEndsAtMs, exitLeadMs: round.exitLeadMs, exiting: known ? opened.exiting : null }, context?.quote ?? null, { nowMs, maxQuoteAgeMs: round.maxQuoteAgeMs });
    let targetRaw: bigint | null = null, stopPriceRaw: bigint | null = null, latestExitAtMs = valid ? nowMs + strategy.horizonMs : nowMs, entry: SpotSignalOutcome["entry"] = null, noEntry: NoEntry | null = null;
    if (valid && object(signal) && signal.action === "TARGET" && signal.targetRaw !== 0n && time(signal.signalAtMs) && signal.signalAtMs <= nowMs && nowMs - signal.signalAtMs <= strategy.maxEntryDelayMs) targetRaw = signal.targetRaw;
    if (object(signal) && signal.action === "BUY" && heldRaw === 0n) {
      const { signalAtMs, entryFromMs, holdUntilMs, stop: wanted } = signal;
      latestExitAtMs = holdUntilMs ?? latestExitAtMs;
      if (!valid) noEntry = "STRATEGY_INVALID";
      else if (!time(signalAtMs) || !time(entryFromMs) || entryFromMs < signalAtMs || signalAtMs > nowMs || (holdUntilMs !== null && !(time(holdUntilMs) && holdUntilMs > nowMs)) || (wanted !== null && !stopValid(wanted)) || (part.lastEntrySignalAtMs !== null && !time(part.lastEntrySignalAtMs))) noEntry = "SIGNAL_INVALID";
      else if (part.lastEntrySignalAtMs !== null && signalAtMs <= part.lastEntrySignalAtMs) noEntry = "SIGNAL_USED";
      else if (nowMs < entryFromMs) noEntry = "SIGNAL_EARLY";
      else if (nowMs - entryFromMs > strategy.maxEntryDelayMs) noEntry = "SIGNAL_LATE";
      else if (wanted === null) noEntry = "STOP_MISSING";
      else if (held !== null) noEntry = held;
      else if (context === null || book === null) noEntry = "MARKET_FACTS_MISSING";
      else {
        // Buys of one round are sized one after the other, each with what the ones before it left.
        const size = sizeSpotEntry({ market, stopPriceRaw: wanted.priceRaw, latestExitAtMs, maxSlippageBps: round.maxSlippageBps, exitSlippageBps: round.exitSlippageBps, gapBps: round.gapBps, maxDepthShareBps: round.maxDepthShareBps, heldRaw: 0n, heldCostRaw: 0n,
          limits: { freeCashRaw: cashRaw, maxOrderRaw: strategy.maxOrderRaw, maxPositionRaw: less(facts.maxHoldingRaw, nonNegative(context.quote.bidRaw) ? value(facts.positionRaw, context.quote.bidRaw) : facts.maxHoldingRaw), exposureLeftRaw: less(round.maxExposureRaw, exposureRaw), maxLossRaw: strategy.maxLossRaw, lossLeftRaw: less(round.lossLeftRaw, riskRaw) } }, context, book);
        if (size.status === "BLOCKED") noEntry = size.reason;
        else { targetRaw = size.targetRaw; stopPriceRaw = wanted.priceRaw; cashRaw -= size.budgetRaw; exposureRaw += size.budgetRaw; riskRaw += size.lossAtStopRaw; entry = Object.freeze({ signalAtMs, size, opens: Object.freeze({ stop: wanted, holdUntilMs }) }); }
      }
    }
    slices.push({ strategyId, market, heldRaw, exit, targetRaw, stopPriceRaw, latestExitAtMs });
    return Object.freeze({ strategyId, market, exit, entry, noEntry });
  });
  const plan = planSpotStrategies({ nowMs, slices, markets: markets.map(({ market, positionRaw, orderInFlight, maxHoldingRaw, context }) => ({ market, positionRaw, orderInFlight, maxHoldingRaw, context })), freeCashRaw: round.freeCashRaw, toleranceRaw: round.toleranceRaw, maxSlippageBps: round.maxSlippageBps, maxOrders: round.maxOrders });
  return Object.freeze({ parts: Object.freeze(parts), plan });
}

/**
 * The decisions of the PAPER evaluators (the surge pullback, the moving averages, Donchian, RSI, and the volatility breakout once it is merged) in the shape above.
 * Read by their fields, so that nothing here depends on apps/cloud. None of them states a stop except the surge pullback, whose support is a stop at a completed
 * close: it sizes the buy, and the evaluator itself says when it is reached. Anything not understood is WAIT.
 */
export function spotSignalOfPaperDecision(decision: { readonly action: string; readonly observedAt: number; readonly surgePullbackSignalEvidence?: { readonly signalAt: number; readonly support: number } }): SpotSignal {
  const signalAtMs = object(decision) && time(decision.observedAt) ? decision.observedAt : 0, wait: SpotSignal = Object.freeze({ action: "WAIT", signalAtMs });
  if (!object(decision) || !time(decision.observedAt)) return wait;
  if (decision.action === "SELL" || decision.action === "HOLD") return Object.freeze({ action: decision.action, signalAtMs });
  if (decision.action !== "BUY") return wait;
  const evidence: unknown = decision.surgePullbackSignalEvidence; let stop: SpotSignalStop | null = null;
  if (evidence !== undefined) {
    const priceRaw = object(evidence) && typeof evidence["support"] === "number" && Number.isFinite(evidence["support"]) && evidence["support"] < 1e12 ? spotRaw(evidence["support"].toFixed(8)) : null;
    if (priceRaw === null || priceRaw <= 0n || !object(evidence) || evidence["signalAt"] !== decision.observedAt) return wait;
    stop = Object.freeze({ priceRaw, watch: "STRATEGY" });
  }
  return Object.freeze({ action: "BUY", signalAtMs, entryFromMs: signalAtMs, stop, holdUntilMs: null });
}
