import { readSpotExecutions, spotFillsSeen, spotSignalId, spotStrategiesOf, type SpotBooked, type SpotExecutionSeen } from "./spot-execution-link";
import { EMPTY_SPOT_STRATEGY_MEMORY, rememberSpotFills, type SpotStrategyMemory } from "./spot-strategy-memory";
import type { SpotExitReason } from "./spot-exit-decision";
import type { SpotSignalStop } from "./spot-signal-round";

/**
 * The memory of a strategy as text, and what is left of it after a restart when the text is missing, broken or older than the executions. Pure: the caller stores
 * the text in the same transaction as the intent, and reads the executions and the books.
 *
 * The executions know what was bought, when, and on which signal. They do not know the stop, the latest moment to sell, or whether a sale had been decided. What
 * is not known is named in `lost` and never written as "has no stop": a holding whose stop is lost stays UNKNOWN in planSpotSignals until the strategy itself sells.
 */
export type SpotStoredMemory =
  | { readonly status: "STORED"; readonly memory: SpotStrategyMemory }
  | { readonly status: "MISSING" | "UNREADABLE" };

const EXITS: Readonly<Record<SpotExitReason, true>> = { STOP_REACHED: true, STRATEGY_EXIT: true, MAX_HOLD_REACHED: true, TRADING_ENDS: true };
const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const orNull = (value: unknown, check: (v: unknown) => boolean): boolean => value === null || check(value);

/** The name of the strategy and the market are in the text, so that a row read under another key is noticed. */
export function spotMemoryText(strategyId: string, market: string, { opened, lastEntrySignalAtMs, buying }: SpotStrategyMemory): string {
  const plain = (stop: SpotSignalStop | null): unknown => (stop === null ? null : { priceRaw: stop.priceRaw.toString(), watch: stop.watch });
  return JSON.stringify({ version: 1, strategyId, market, lastEntrySignalAtMs, opened: opened === null ? null : { ...opened, stop: plain(opened.stop) }, buying: buying === null ? null : { ...buying, stop: plain(buying.stop) } });
}

/** `text` is null when there is no row. No row is not the same as an empty memory: an empty memory is stored too. */
export function readSpotMemoryText(strategyId: string, market: string, text: string | null): SpotStoredMemory {
  if (text === null) return Object.freeze({ status: "MISSING" });
  const unreadable: SpotStoredMemory = Object.freeze({ status: "UNREADABLE" });
  const stopOf = (value: unknown): SpotSignalStop | undefined => {
    const { priceRaw, watch } = (value ?? {}) as { priceRaw?: unknown; watch?: unknown };
    return typeof priceRaw === "string" && /^[1-9]\d{0,38}$/.test(priceRaw) && (watch === "QUOTE" || watch === "STRATEGY") ? Object.freeze({ priceRaw: BigInt(priceRaw), watch }) : undefined;
  };
  let row: Record<string, unknown> | null; try { row = JSON.parse(text) as Record<string, unknown> | null; } catch { return unreadable; }
  if (typeof row !== "object" || row === null || row.version !== 1 || row.strategyId !== strategyId || row.market !== market || !orNull(row.lastEntrySignalAtMs, time)) return unreadable;
  const lastEntrySignalAtMs = row.lastEntrySignalAtMs as number | null; let opened: SpotStrategyMemory["opened"] = null, buying: SpotStrategyMemory["buying"] = null;
  if (row.opened !== null) {
    const { openedAtMs, stop, holdUntilMs, exiting } = (row.opened ?? {}) as Record<string, unknown>, read = stop === null ? null : stopOf(stop);
    if (!time(openedAtMs) || read === undefined || !orNull(holdUntilMs, time) || !orNull(exiting, (v) => typeof v === "string" && Object.hasOwn(EXITS, v)) || lastEntrySignalAtMs === null) return unreadable;
    opened = Object.freeze({ openedAtMs, stop: read, holdUntilMs: holdUntilMs as number | null, exiting: exiting as SpotExitReason | null });
  }
  if (row.buying !== null) {
    const { signalAtMs, stop, holdUntilMs } = (row.buying ?? {}) as Record<string, unknown>, read = stopOf(stop);
    if (!time(signalAtMs) || read === undefined || !orNull(holdUntilMs, time)) return unreadable;
    buying = Object.freeze({ signalAtMs, stop: read, holdUntilMs: holdUntilMs as number | null });
  }
  return Object.freeze({ status: "STORED", memory: Object.freeze({ opened, lastEntrySignalAtMs, buying }) });
}

export interface SpotRecoveryInput {
  readonly strategyId: string;
  readonly market: string;
  readonly stored: SpotStoredMemory;
  /** As for readSpotExecutions. All that can be found: those in the ledger, and those that had not ended BEFORE the recovery of the execution service ran. */
  readonly booked: readonly SpotBooked[];
  readonly executions: readonly SpotExecutionSeen[];
  /** What was decided for a buy, if the strategy can say it again for exactly that signal. Otherwise null. Used only when the stored memory cannot be. */
  readonly decided: SpotStrategyMemory["buying"];
  readonly nowMs: number;
}
/** STOP: the stop and the latest moment to sell of a holding, or of a buy that is still open. EXITING: coins of this holding were sold or offered before, and nobody knows whether all had to go. */
export type SpotMemoryLost = "STOP" | "EXITING";
export interface SpotRecovery {
  /** To plan with and to store now. */
  readonly memory: SpotStrategyMemory;
  readonly from: "STORED" | "EXECUTIONS";
  /** Why the stored memory was not used. STALE: the executions have a buy that it does not know. */
  readonly because: "MISSING" | "UNREADABLE" | "STALE" | null;
  readonly lost: readonly SpotMemoryLost[];
}

/** When the signal of a buy was given. Throws on a name that spotSignalId did not make for this strategy and market. */
function signalAtOf(strategyId: string, market: string, signalId: string | null): number {
  let at: unknown; try { at = (JSON.parse(signalId ?? "") as unknown[])[2]; } catch { at = null; }
  if (!time(at) || signalId !== spotSignalId(strategyId, market, at)) throw new Error("SPOT_RECOVERY_SIGNAL_INVALID");
  return at;
}

/** Once after a start, for every strategy and market, after the recovery of the execution service and before the first round. Throws what readSpotExecutions throws. */
export function recoverSpotMemory({ strategyId, market, stored, booked, executions, decided, nowMs }: SpotRecoveryInput): SpotRecovery {
  const read = readSpotExecutions(booked, executions, nowMs), holding = read.holdings.find((h) => h.strategyId === strategyId && h.market === market), heldRaw = holding?.heldRaw ?? 0n;
  const own = executions.filter(({ record }) => record.market === market && spotStrategiesOf(record.strategyId).includes(strategyId)), buys = own.filter(({ record }) => record.side === "BUY").map((seen) => ({ seen, at: signalAtOf(strategyId, market, seen.record.signalId) }));
  const open = holding?.buy?.ended === false ? buys.at(-1)!.at : null, filled = buys.filter(({ seen }) => seen.fills.length > 0), used = filled.length === 0 ? null : Math.max(...filled.map(({ at }) => at));
  const after = (memory: SpotStrategyMemory): SpotStrategyMemory => rememberSpotFills(memory, spotFillsSeen(memory, strategyId, market, read, true));
  if (stored.status === "STORED") {
    const { opened, lastEntrySignalAtMs, buying } = stored.memory, isBuying = (at: number | null): boolean => at !== null && buying?.signalAtMs === at;
    if ((used === null || isBuying(used) || (lastEntrySignalAtMs !== null && lastEntrySignalAtMs >= used)) && (open === null || isBuying(open)) && (heldRaw === 0n || opened !== null || isBuying(used)))
      return Object.freeze({ memory: after(stored.memory), from: "STORED", because: null, lost: Object.freeze([]) });
  }
  const last = buys.at(-1) ?? null, made = after({ ...EMPTY_SPOT_STRATEGY_MEMORY, buying: decided !== null && decided.signalAtMs === last?.at ? decided : null }), lost: SpotMemoryLost[] = [];
  if ((heldRaw > 0n && made.opened === null) || (open !== null && made.buying === null)) lost.push("STOP");
  if (heldRaw > 0n && own.slice(last === null ? 0 : own.indexOf(last.seen)).some(({ record }) => record.side === "SELL")) lost.push("EXITING");
  // Which signals were used is not certain either: an execution that had ended and was not booked cannot be found. So no signal up to now buys.
  return Object.freeze({ memory: Object.freeze({ ...made, lastEntrySignalAtMs: nowMs }), from: "EXECUTIONS", because: stored.status === "STORED" ? "STALE" : stored.status, lost: Object.freeze(lost) });
}
