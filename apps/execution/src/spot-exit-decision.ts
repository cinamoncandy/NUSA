import type { SpotQuote } from "./spot-order-feasibility";

/**
 * Does a held position have to be sold now?
 *
 * Pure and without authority: it chooses no stop, no holding time and no strategy, sends nothing and approves nothing. EXIT means "the target of this market is
 * 0"; planSpotRebalance turns that into an order or says why it cannot, and Risk, TradePermission and the execution boundary still decide on their own.
 *
 * Every reason to sell is looked at on its own. One that is certain is enough, whatever else is missing or broken. The stop is certain when a quote with both
 * sides, seen while the position was held, has its bid at or below it. When none is certain, anything that could not be checked makes the answer UNKNOWN, never HOLD.
 */
export type SpotExitReason = "STOP_REACHED" | "STRATEGY_EXIT" | "MAX_HOLD_REACHED" | "TRADING_ENDS";
const REASONS: readonly unknown[] = ["STOP_REACHED", "STRATEGY_EXIT", "MAX_HOLD_REACHED", "TRADING_ENDS"] satisfies readonly SpotExitReason[];

export interface SpotHolding {
  readonly market: string;
  readonly heldRaw: bigint;
  /** When the first part was bought. An older quote says nothing about this position. */
  readonly openedAtMs: number;
  /** null when the strategy has none; HOLD then says that no stop is watched. Meant to stay the same while the position is held: a stop raised later would be compared with older quotes too. */
  readonly stopPriceRaw: bigint | null;
  /** From this time on the position is sold; null when the strategy has no longest holding time. */
  readonly holdUntilMs: number | null;
  /** What the strategy says now; null when it could not decide, for example because a candle is missing. */
  readonly strategyExit: boolean | null;
  /** When the venue ends trading of this market; null when no end is known. */
  readonly tradingEndsAtMs: number | null;
  /** How long before that end the position is sold. */
  readonly exitLeadMs: number;
  /** The reason of an earlier EXIT of this position, kept by the caller until nothing is held. A sell once begun goes on, also when the price comes back. */
  readonly exiting: SpotExitReason | null;
}

export type SpotExitDecision =
  | { readonly action: "FLAT" }
  | { readonly action: "HOLD"; readonly stopWatched: boolean }
  | { readonly action: "EXIT"; readonly reason: SpotExitReason }
  /** Not a HOLD: nothing may be bought, and it has to be asked again. */
  | { readonly action: "UNKNOWN"; readonly reason: "INVALID_INPUT" | "MARKET_MISMATCH" | "QUOTE_MISSING" | "QUOTE_STALE" | "QUOTE_BEFORE_ENTRY" | "BOOK_INVALID" | "STRATEGY_UNKNOWN" };
type Doubt = Extract<SpotExitDecision, { action: "UNKNOWN" }>["reason"];

const object = (value: unknown): boolean => typeof value === "object" && value !== null;
const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const positive = (value: unknown): value is bigint => typeof value === "bigint" && value > 0n;

/** Whether the quote shows the stop as reached. An old quote that shows it still counts: the price was there while the position was held. */
/** What the stop says does not depend on the age limit, nor on when the position was opened if the quote is from now: it is held now. */
function atStop(holding: SpotHolding, quote: SpotQuote | null, nowMs: number, maxQuoteAgeMs: number): boolean | Doubt {
  const opened = time(holding.openedAtMs) && holding.openedAtMs <= nowMs, known = opened && time(maxQuoteAgeMs);
  if (!positive(holding.stopPriceRaw)) return "INVALID_INPUT";
  if (quote === null) return known ? "QUOTE_MISSING" : "INVALID_INPUT";
  if (!object(quote) || !time(quote.observedAtMs)) return "INVALID_INPUT";
  if (quote.market !== holding.market) return "MARKET_MISMATCH";
  if (quote.observedAtMs > nowMs) return "QUOTE_STALE";
  if (!opened && quote.observedAtMs !== nowMs) return "INVALID_INPUT";
  if (opened && quote.observedAtMs < holding.openedAtMs) return "QUOTE_BEFORE_ENTRY";
  if (!positive(quote.bidRaw) || !positive(quote.askRaw) || quote.askRaw < quote.bidRaw) return "BOOK_INVALID";
  // A sell meets the bid.
  if (quote.bidRaw <= holding.stopPriceRaw) return true;
  if (!known) return "INVALID_INPUT";
  return nowMs - quote.observedAtMs > maxQuoteAgeMs ? "QUOTE_STALE" : false;
}

export function decideSpotExit(holding: SpotHolding, quote: SpotQuote | null, clock: { readonly nowMs: number; readonly maxQuoteAgeMs: number }): SpotExitDecision {
  const exit = (reason: SpotExitReason): SpotExitDecision => Object.freeze({ action: "EXIT" as const, reason });
  const unknown = (reason: Doubt): SpotExitDecision => Object.freeze({ action: "UNKNOWN" as const, reason });
  if (!object(holding) || typeof holding.market !== "string" || !/^KRW-[A-Z0-9]+$/.test(holding.market) || typeof holding.heldRaw !== "bigint" || holding.heldRaw < 0n) return unknown("INVALID_INPUT");
  if (holding.heldRaw === 0n) return Object.freeze({ action: "FLAT" as const });
  if (holding.exiting !== null && REASONS.includes(holding.exiting)) return exit(holding.exiting);
  if (holding.strategyExit === true) return exit("STRATEGY_EXIT");

  if (!object(clock) || !time(clock.nowMs)) return unknown("INVALID_INPUT");
  const { nowMs, maxQuoteAgeMs } = clock, { holdUntilMs, tradingEndsAtMs, exitLeadMs, stopPriceRaw } = holding;
  const stop = stopPriceRaw === null ? false : atStop(holding, quote, nowMs, maxQuoteAgeMs);
  if (stop === true) return exit("STOP_REACHED");
  if (time(holdUntilMs) && nowMs >= holdUntilMs) return exit("MAX_HOLD_REACHED");
  const lead = time(exitLeadMs);
  if (time(tradingEndsAtMs) && nowMs >= tradingEndsAtMs - (lead ? exitLeadMs : 0)) return exit("TRADING_ENDS");

  if (holding.exiting !== null || (holdUntilMs !== null && !time(holdUntilMs)) || (tradingEndsAtMs !== null && !time(tradingEndsAtMs)) || !lead
    || (holding.strategyExit !== false && holding.strategyExit !== null)) return unknown("INVALID_INPUT");
  if (stop !== false) return unknown(stop);
  if (holding.strategyExit === null) return unknown("STRATEGY_UNKNOWN");
  return Object.freeze({ action: "HOLD" as const, stopWatched: stopPriceRaw !== null });
}
