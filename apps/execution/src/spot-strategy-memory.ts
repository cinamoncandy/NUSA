import type { SpotExitReason } from "./spot-exit-decision";
import type { SpotSignalOutcome, SpotSignalPart, SpotSignalStop } from "./spot-signal-round";

/**
 * What has to be remembered of one strategy in one market between two rounds of planSpotSignals, and the only two steps that change it: before an order is sent,
 * and when its fills are known. Pure and without authority; the caller stores it, before the order is made and after the fills are booked.
 *
 * Everything is driven by fills. How an order ended is asked only to know whether more can still come: a market buy at Upbit can end as cancelled and still
 * have bought, and a fill can become known after a restart.
 */
export interface SpotStrategyMemory {
  readonly opened: SpotSignalPart["opened"];
  readonly lastEntrySignalAtMs: number | null;
  /** The buy that was sent, or is about to be, and what was decided for it. Kept until nothing more of it can come. */
  readonly buying: { readonly signalAtMs: number; readonly stop: SpotSignalStop; readonly holdUntilMs: number | null } | null;
}
export const EMPTY_SPOT_STRATEGY_MEMORY: SpotStrategyMemory = Object.freeze({ opened: null, lastEntrySignalAtMs: null, buying: null });

const fail = (code: string): never => { throw new Error(`SPOT_MEMORY_${code}`); };
const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const same = (memory: SpotStrategyMemory, next: Partial<SpotStrategyMemory>): SpotStrategyMemory => Object.freeze({ ...memory, ...next });

/**
 * After a round and before anything of it is sent. Store the result first: an order whose stop is not stored is a holding without a stop after a restart.
 * `buyOrdered` is true when the plan holds an order for this buy and it is going to be sent. A reason to sell, once given, stays until nothing is held.
 */
export function rememberSpotRound(memory: SpotStrategyMemory, outcome: SpotSignalOutcome, buyOrdered: boolean): SpotStrategyMemory {
  const { exit, entry } = outcome, reason: SpotExitReason | null = exit.action === "EXIT" ? exit.reason : null;
  // A holding whose memory was lost has nothing to keep the reason in; it is sold again by the next certain SELL.
  const opened = memory.opened !== null && reason !== null && memory.opened.exiting === null ? Object.freeze({ ...memory.opened, exiting: reason }) : memory.opened;
  if (!buyOrdered) return same(memory, { opened });
  if (entry === null) return fail("NOTHING_WAS_SIZED");
  // Two buys of one strategy at once would leave it unclear which stop belongs to which fill.
  if (memory.buying !== null) fail("BUY_STILL_OPEN");
  if (memory.opened !== null) fail("ALREADY_HELD");
  return same(memory, { opened, buying: Object.freeze({ signalAtMs: entry.signalAtMs, stop: entry.opens.stop, holdUntilMs: entry.opens.holdUntilMs }) });
}

export interface SpotFillsSeen {
  /** What the strategy holds now, from its own fills. */
  readonly heldRaw: bigint;
  /** The first fill of the buy in `buying`, or null while nothing of it was filled. Also when all of it has been sold again. */
  readonly buyFirstFillAtMs: number | null;
  /** True only when it is certain that no more of that buy can come: filled, or cancelled, rejected or never sent, and its fills are booked. Unknown is false. */
  readonly buyEnded: boolean;
}

/** After fills are booked, after an order ended, and once after a restart. Giving the same facts twice changes nothing. */
export function rememberSpotFills(memory: SpotStrategyMemory, seen: SpotFillsSeen): SpotStrategyMemory {
  const { heldRaw, buyFirstFillAtMs, buyEnded } = seen, { buying } = memory;
  if (typeof heldRaw !== "bigint" || heldRaw < 0n || (buyFirstFillAtMs !== null && !time(buyFirstFillAtMs)) || typeof buyEnded !== "boolean") fail("FILLS_INVALID");
  let { opened, lastEntrySignalAtMs } = memory;
  if (buying !== null && buyFirstFillAtMs !== null) {
    // Anything filled uses the signal up. Nothing filled does not: the same signal may be tried again while it is young enough.
    if (lastEntrySignalAtMs === null || buying.signalAtMs > lastEntrySignalAtMs) lastEntrySignalAtMs = buying.signalAtMs;
    if (heldRaw > 0n && opened === null) opened = Object.freeze({ openedAtMs: buyFirstFillAtMs, stop: buying.stop, holdUntilMs: buying.holdUntilMs, exiting: null });
    // Fills can become known in another order than they happened.
    else if (opened !== null && buyFirstFillAtMs < opened.openedAtMs) opened = Object.freeze({ ...opened, openedAtMs: buyFirstFillAtMs });
  }
  // Sold out. While more of the buy can come, the stop waits in `buying`.
  if (heldRaw === 0n) opened = null;
  return same(memory, { opened, lastEntrySignalAtMs, buying: buyEnded ? null : buying });
}
