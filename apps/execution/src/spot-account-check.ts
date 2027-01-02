import type { PositionLedgerEntry } from "../../../packages/contracts/src/index";
import type { LocalBalanceSnapshot } from "./balance-reconciliation";
import { readSpotExecutions, type SpotBooked, type SpotExecutionSeen } from "./spot-execution-link";

/**
 * What the account must hold by our own books, for reconcileBalance to compare with what the venue says. Pure: it reads and decides nothing else.
 *
 * A mismatch restricts the whole account until two people release it. So an amount that cannot be compared right now is null with the reason, never an estimate,
 * and reconcileBalance must not be called for it. The provider needs the decimals of every asset given here: a currency with nothing in it is not in the answer of
 * the venue, and without its decimals that reads as unavailable, which restricts the account as well.
 */
export interface SpotAccountBooks {
  readonly accountId: string;
  /** What was there at the start and every deposit (+) and withdrawal (-) since. Given by whoever knows; a movement left out shows as a mismatch, as it must. */
  readonly moved: readonly { readonly asset: string; readonly amountRaw: bigint }[];
  /** All entries of the position ledger of this account. */
  readonly entries: readonly PositionLedgerEntry[];
  readonly booked: readonly SpotBooked[];
  /** As for readSpotExecutions, and with every execution that changed since `askedAtMs` less `settleMs`, booked or not. */
  readonly executions: readonly SpotExecutionSeen[];
  /** Every currency in the answer of the venue, so that one that the books do not know is compared too. */
  readonly seenAssets: readonly string[];
  /** When the venue was asked for the balances and when it had answered. */
  readonly askedAtMs: number;
  readonly answeredAtMs: number;
  /** When the executions, the books and the ledger were read: after the answer, or a change in between would be missed. */
  readonly readAtMs: number;
  /** How long after the last change of an execution the balances of the venue count as settled. */
  readonly settleMs: number;
}

/** ORDER_OPEN: money or coins may move or be locked at any moment. JUST_CHANGED: the answer may be from before it. NOT_BOOKED, AMOUNT_MISSING: the ledger does not have the money of every execution. */
export type SpotNotComparable = "ORDER_OPEN" | "JUST_CHANGED" | "NOT_BOOKED" | "AMOUNT_MISSING";

export interface SpotExpectedBalance {
  readonly asset: string;
  /** In units of SPOT_SCALE. All of it is available: with an open order it is not comparable. */
  readonly expected: LocalBalanceSnapshot | null;
  readonly why: SpotNotComparable | null;
  /** The books may be short of the venue by this much, because every booking is rounded against the account. Coins are never rounded. No tolerance is chosen here. */
  readonly shortByAtMostRaw: bigint;
}

const fail = (code: string): never => { throw new Error(`SPOT_ACCOUNT_${code}`); };
const isTime = (ms: unknown): ms is number => Number.isSafeInteger(ms) && (ms as number) >= 0;
const isAsset = (asset: unknown): asset is string => typeof asset === "string" && /^[A-Z0-9]{1,12}$/.test(asset);
const coinOf = (market: string): string => { const coin = /^KRW-([A-Z0-9]{1,12})$/.exec(market)?.[1]; return coin === undefined || coin === "KRW" ? fail("MARKET_INVALID") : coin; };

/** Throws on books that cannot be: the ledger and the positions made from it differ, an entry twice, reads in the wrong order. That is an alarm of its own. */
export function spotExpectedBalances(input: SpotAccountBooks): readonly SpotExpectedBalance[] {
  const { accountId, moved, entries, booked, executions, seenAssets, askedAtMs, answeredAtMs, readAtMs, settleMs } = input;
  if (typeof accountId !== "string" || accountId.trim() === "") fail("ID_INVALID");
  if (![askedAtMs, answeredAtMs, readAtMs, settleMs].every(isTime) || askedAtMs > answeredAtMs || answeredAtMs > readAtMs) fail("TIMES_INVALID");
  if (!seenAssets.every(isAsset)) fail("ASSET_INVALID");
  const read = readSpotExecutions(booked, executions, readAtMs);

  const amounts = new Map<string, bigint>([["KRW", 0n], ...seenAssets.map((asset): [string, bigint] => [asset, 0n])]), add = (asset: string, raw: bigint): void => { amounts.set(asset, (amounts.get(asset) ?? 0n) + raw); };
  for (const { asset, amountRaw } of moved) { if (!isAsset(asset) || typeof amountRaw !== "bigint") fail("MOVEMENT_INVALID"); add(asset, amountRaw); }
  // Coins from what was filled, booked or not; money only from the ledger, which alone knows the fees.
  for (const { market, heldRaw } of read.holdings) add(coinOf(market), heldRaw);
  const ids = new Set<string>(), inLedger = new Map<string, bigint>(); let amountMissing = false;
  for (const { id, walletId, symbol, side, baseQtyRaw, quoteQtyRaw } of entries) {
    if (ids.has(id) || walletId !== accountId || (side !== "BUY" && side !== "SELL")) fail("LEDGER_INVALID");
    const coin = coinOf(symbol); ids.add(id); inLedger.set(coin, (inLedger.get(coin) ?? 0n) + (side === "BUY" ? baseQtyRaw : -baseQtyRaw));
    if (quoteQtyRaw === undefined) amountMissing = true; else add("KRW", side === "BUY" ? -quoteQtyRaw : quoteQtyRaw);
  }
  const inBooks = new Map<string, bigint>(); for (const { market, heldRaw } of booked) inBooks.set(coinOf(market), (inBooks.get(coinOf(market)) ?? 0n) + heldRaw);
  for (const coin of new Set([...inLedger.keys(), ...inBooks.keys()])) if ((inLedger.get(coin) ?? 0n) !== (inBooks.get(coin) ?? 0n)) fail("LEDGER_AND_POSITIONS_DIFFER");

  const open = new Set(read.inFlight.map(coinOf)), changed = new Set<string>();
  for (const { record } of executions) { const at = Date.parse(record.updatedAt); if (!isTime(at)) fail("RECORD_INVALID"); if (at + settleMs >= askedAtMs) changed.add(coinOf(record.market)); }
  const notBooked = read.bookings.length > 0 || read.feeUnknown.length > 0;
  return Object.freeze([...amounts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([asset, raw]): SpotExpectedBalance => {
    const cash = asset === "KRW", why: SpotNotComparable | null = (cash ? open.size > 0 : open.has(asset)) ? "ORDER_OPEN" : (cash ? changed.size > 0 : changed.has(asset)) ? "JUST_CHANGED" : !cash ? null : notBooked ? "NOT_BOOKED" : amountMissing ? "AMOUNT_MISSING" : null;
    const expected = why !== null ? null : Object.freeze({ accountId, asset, walletBalanceRaw: raw, availableBalanceRaw: raw, observedAtMs: askedAtMs });
    return Object.freeze({ asset, expected, why, shortByAtMostRaw: cash ? 2n * BigInt(entries.length) : 0n });
  }));
}
