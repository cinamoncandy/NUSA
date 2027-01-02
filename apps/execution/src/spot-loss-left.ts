import { compareLedgerOrder, type PositionLedgerEntry } from "../../../packages/contracts/src/index";
import type { SpotExecutionsRead } from "./spot-execution-link";
import { SPOT_SCALE } from "./spot-order-feasibility";

/**
 * What the account may still lose today: `lossLeftRaw` of planSpotSignals. Pure. The limit is the owner's and has no default.
 *
 * planSpotSignals takes off what the holdings can lose from the price of now down to their stops. What they have lost already, from what was paid to the price of
 * now, is taken off here, with the same bid and before any fee of a sale. Nothing is taken off twice and nothing is left out.
 *
 * It never throws: a stop must not wait for this number. When the loss is not known, `leftRaw` is null and `why` says so; the caller gives the round 0n, which
 * stops its buys and no sale.
 */
export interface SpotLossInput {
  readonly accountId: string;
  /** All entries of the position ledger of this account. Their money has the fees in it. */
  readonly entries: readonly PositionLedgerEntry[];
  /** What readSpotExecutions says of the same moment: asked again after its bookings were written, or they still stand in it as not booked. */
  readonly read: SpotExecutionsRead;
  /** The bids that the round uses. One is needed for every market in which something is held. */
  readonly bids: readonly { readonly market: string; readonly bidRaw: bigint | null }[];
  readonly nowMs: number;
  /** What may be lost in one day, in Korean time. */
  readonly dayLimitRaw: bigint;
  /** An entry carries the time at which its order was made. So long after it the order may still have been filled: of sales this long before midnight the losses count for the new day too, the gains do not. */
  readonly fillWithinMs: number;
}

export type SpotLossUnknown = "INPUT_INVALID" | "LEDGER_INVALID" | "ORDER_OPEN" | "NOT_BOOKED" | "FEE_UNKNOWN" | "AMOUNT_MISSING" | "BID_MISSING";

export interface SpotLossLeft {
  /** Never more than the limit: what was won today makes up for what was lost today and for nothing else. */
  readonly leftRaw: bigint | null;
  readonly why: SpotLossUnknown | null;
  /** What the sales of today brought, less what their coins had cost. Below 0 is a loss. */
  readonly realizedRaw: bigint | null;
  /** How far the holdings are below what was paid for them, whenever that was. One that is above makes up for nothing. */
  readonly openLossRaw: bigint | null;
}

const DAY = 86_400_000, KST = 9 * 3_600_000;
const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const unknown = (why: SpotLossUnknown): SpotLossLeft => Object.freeze({ leftRaw: null, why, realizedRaw: null, openLossRaw: null });

export function spotLossLeft({ accountId, entries, read, bids, nowMs, dayLimitRaw, fillWithinMs }: SpotLossInput): SpotLossLeft {
  if (!time(nowMs) || !time(fillWithinMs) || typeof dayLimitRaw !== "bigint" || dayLimitRaw < 0n) return unknown("INPUT_INVALID");
  if (read.inFlight.length > 0) return unknown("ORDER_OPEN");
  if (read.feeUnknown.length > 0) return unknown("FEE_UNKNOWN");
  if (read.bookings.length > 0) return unknown("NOT_BOOKED");

  const today = Math.floor((nowMs + KST) / DAY) * DAY - KST, parts = new Map<string, { readonly market: string; heldRaw: bigint; costRaw: bigint }>(), ids = new Set<string>(); let realizedRaw = 0n;
  // The same arithmetic as the positions that are made from the ledger.
  for (const { id, walletId, strategyId, symbol, side, baseQtyRaw, quoteQtyRaw, ts } of [...entries].sort(compareLedgerOrder)) {
    const at = Date.parse(ts), key = JSON.stringify([strategyId, symbol]), part = parts.get(key) ?? { market: symbol, heldRaw: 0n, costRaw: 0n };
    if (ids.has(id) || walletId !== accountId || strategyId === undefined || (side !== "BUY" && side !== "SELL") || !time(at)) return unknown("LEDGER_INVALID");
    if (quoteQtyRaw === undefined) return unknown("AMOUNT_MISSING");
    ids.add(id); parts.set(key, part);
    if (side === "BUY") { part.heldRaw += baseQtyRaw; part.costRaw += quoteQtyRaw; continue; }
    if (baseQtyRaw > part.heldRaw) return unknown("LEDGER_INVALID");
    const soldCostRaw = (part.costRaw * baseQtyRaw) / part.heldRaw, resultRaw = quoteQtyRaw - soldCostRaw; part.heldRaw -= baseQtyRaw; part.costRaw -= soldCostRaw;
    // A venue clock that runs ahead cannot put a loss into tomorrow.
    if (at >= today || (at >= today - fillWithinMs && resultRaw < 0n)) realizedRaw += resultRaw;
  }
  const seen = new Map(read.holdings.map((h) => [JSON.stringify([h.strategyId, h.market]), h.heldRaw] as const));
  if ([...new Set([...seen.keys(), ...parts.keys()])].some((key) => (seen.get(key) ?? 0n) !== (parts.get(key)?.heldRaw ?? 0n))) return unknown("LEDGER_INVALID");

  let openLossRaw = 0n;
  for (const { market, heldRaw, costRaw } of parts.values()) {
    if (heldRaw === 0n) continue;
    const bidRaw = bids.find((b) => b.market === market)?.bidRaw; if (typeof bidRaw !== "bigint" || bidRaw <= 0n) return unknown("BID_MISSING");
    const valueRaw = (heldRaw * bidRaw) / SPOT_SCALE; if (costRaw > valueRaw) openLossRaw += costRaw - valueRaw;
  }
  const leftRaw = dayLimitRaw + realizedRaw - openLossRaw;
  return Object.freeze({ leftRaw: leftRaw < 0n ? 0n : leftRaw > dayLimitRaw ? dayLimitRaw : leftRaw, why: null, realizedRaw, openLossRaw });
}
