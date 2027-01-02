import type { CreateExecutionIntent, ExecutionFill, ExecutionRecord, ExecutionState } from "./durable-execution";
import { SPOT_SCALE, type SpotOrderShape } from "./spot-order-feasibility";
import type { SpotSignalPlan } from "./spot-signal-round";
import type { SpotFillsSeen, SpotStrategyMemory } from "./spot-strategy-memory";
import { shareSpotSale } from "./spot-strategy-plan";

/**
 * Between a round of planSpotSignals and the durable execution record, both ways: the planned orders as execution intents, and the executions with their fills as
 * what each strategy holds, what its memory has to know and what its ledger has to book. Nothing here knows a venue, so a change of the adapter changes nothing.
 *
 * Pure and without authority. An intent is a proposal: Risk, TradePermission and the execution boundary still decide on it, and nothing here sends or cancels.
 */
export interface SpotPlannedIntent {
  /** Whose parts the order is made of, in the order in which a part fill is shared out. */
  readonly strategyIds: readonly string[];
  readonly intent: CreateExecutionIntent;
}

const fail = (code: string): never => { throw new Error(`SPOT_EXECUTION_${code}`); };
const textOf = (raw: bigint): string => {
  const rest = (raw % SPOT_SCALE).toString().padStart(8, "0").replace(/0+$/, "");
  return `${raw / SPOT_SCALE}${rest === "" ? "" : `.${rest}`}`;
};
const decimal = (raw: bigint | null): string | null => (raw === null ? null : typeof raw === "bigint" && raw > 0n ? textOf(raw) : fail("ORDER_INVALID"));

/** An execution has one strategy name. A sale for several strategies carries all of them, as a JSON list, and is never put under the name of the first. */
const nameOf = (ids: readonly string[]): string => (ids.length === 0 || ids.some((id) => id === "" || id.startsWith("[")) ? fail("STRATEGY_INVALID") : ids.length === 1 ? ids[0]! : JSON.stringify(ids));
export function spotStrategiesOf(name: string): readonly string[] {
  if (!name.startsWith("[")) return name === "" ? fail("STRATEGY_INVALID") : [name];
  let ids: unknown; try { ids = JSON.parse(name); } catch { return fail("STRATEGY_INVALID"); }
  return Array.isArray(ids) && ids.length > 1 && ids.every((id) => typeof id === "string" && id !== "" && !id.startsWith("[")) && new Set(ids).size === ids.length ? (ids as string[]) : fail("STRATEGY_INVALID");
}

/** Names one attempt to buy on one signal. The same for every attempt on that signal. */
export const spotSignalId = (strategyId: string, market: string, signalAtMs: number): string => JSON.stringify([strategyId, market, signalAtMs]);

function shape({ type, priceRaw, quantityRaw, amountRaw, side }: SpotOrderShape): Pick<CreateExecutionIntent, "orderType" | "requestedQuantity" | "requestedQuoteAmount" | "limitPrice"> {
  const byAmount = type === "MARKET" && side === "BUY";
  if ((priceRaw !== null) !== (type === "LIMIT") || (amountRaw !== null) !== byAmount || (quantityRaw === null) !== byAmount) fail("ORDER_INVALID");
  return { orderType: type, requestedQuantity: decimal(quantityRaw), requestedQuoteAmount: decimal(amountRaw), limitPrice: decimal(priceRaw) };
}

/** The orders of a round in the order to send them: sells, then buys. */
export function spotExecutionIntents({ parts, plan }: SpotSignalPlan, nowMs: number): readonly SpotPlannedIntent[] {
  const createdAt = new Date(nowMs).toISOString();
  const made = plan.plan.legs.flatMap((leg, n): readonly SpotPlannedIntent[] => {
    if (leg.status !== "ORDER") return [];
    const { strategyIds, market } = plan.legs[n]!, { side } = leg, strategyId = nameOf(strategyIds), entry = side === "BUY" ? parts.find((p) => p.strategyId === strategyId && p.market === market)?.entry ?? fail("SIGNAL_MISSING") : null;
    if (leg.feasible.order.market !== market || leg.feasible.order.side !== side) fail("ORDER_INVALID");
    return [Object.freeze({ strategyIds, intent: Object.freeze({ strategyId, signalId: entry === null ? null : spotSignalId(strategyId, market, entry.signalAtMs), market, side, ...shape(leg.feasible.order), createdAt }) })];
  });
  return Object.freeze([...made.filter((m) => m.intent.side === "SELL"), ...made.filter((m) => m.intent.side === "BUY")]);
}

// ---- And back.

export interface SpotExecutionSeen {
  readonly record: ExecutionRecord;
  readonly fills: readonly ExecutionFill[];
  /** `reasonCode` of its last transition; null when it cannot be read, and its fee then counts as not known. */
  readonly lastReason: string | null;
  /** Whether `bookings` of this execution are in the ledger, and so in `booked`. */
  readonly booked: boolean;
}

export interface SpotBooked { readonly strategyId: string; readonly market: string; readonly heldRaw: bigint; }

/** One line of the position ledger. The id is the same however often it is made, so booking twice is noticed. Fees are in the amount: added to a buy, taken off a sale. */
export interface SpotBooking {
  readonly id: string; readonly executionId: string; readonly strategyId: string; readonly market: string; readonly side: "BUY" | "SELL";
  readonly baseQtyRaw: bigint; readonly quoteQtyRaw: bigint; readonly ts: string;
}

export interface SpotHoldingSeen {
  readonly strategyId: string;
  readonly market: string;
  /** What is booked and what was filled since. */
  readonly heldRaw: bigint;
  /** Its last buy among the executions given. */
  readonly buy: { readonly signalId: string; readonly firstFillAtMs: number | null; readonly ended: boolean } | null;
}

export interface SpotExecutionsRead {
  readonly holdings: readonly SpotHoldingSeen[];
  /** Markets with an execution that has not ended: `orderInFlight`. */
  readonly inFlight: readonly string[];
  /** Executions that were made and never sent. They block their market until somebody sends or closes them. */
  readonly neverSent: readonly string[];
  /** To be booked now, in this order. An execution is booked whole, once it has ended and its fee is known. */
  readonly bookings: readonly SpotBooking[];
  /** Ended and filled, but the fee is not known, or only that of its first pieces. What was bought or sold counts; the money does not, and nothing later in that market is booked. */
  readonly feeUnknown: readonly string[];
}

const ENDED: readonly ExecutionState[] = ["RISK_REJECTED", "REJECTED", "FILLED", "CANCELED", "EXPIRED", "RECONCILED"], UNSENT: readonly ExecutionState[] = ["INTENT_CREATED", "RISK_APPROVED", "QUEUED"];
/** Any plain decimal as a fraction of 10^places. Fees come with more than eight places. */
function fraction(text: unknown, code: string): { readonly value: bigint; readonly one: bigint } {
  const match = typeof text === "string" && text.length <= 80 ? /^(\d+)(?:\.(\d+))?$/.exec(text) : null;
  return match === null ? fail(code) : { value: BigInt(match[1]! + (match[2] ?? "")), one: 10n ** BigInt((match[2] ?? "").length) };
}
function exact(text: unknown, code: string): bigint { const { value, one } = fraction(text, code), raw = (value * SPOT_SCALE) / one; return raw > 0n && raw * one === value * SPOT_SCALE ? raw : fail(code); }
const upOf = (value: bigint, one: bigint): bigint => (value + one - 1n) / one;

/**
 * `executions` in the order they were made; at most one of a market has not ended. Throws on a record that cannot be: a sale of more than was held, a fill of
 * another execution. That is an alarm. `nowMs` is when the fills were read: a venue clock that runs ahead must not put the start of a holding into the future.
 */
export function readSpotExecutions(booked: readonly SpotBooked[], executions: readonly SpotExecutionSeen[], nowMs: number): SpotExecutionsRead {
  const holdings = new Map<string, { strategyId: string; market: string; heldRaw: bigint; buy: SpotHoldingSeen["buy"] }>();
  const of = (strategyId: string, market: string) => { const key = JSON.stringify([strategyId, market]), found = holdings.get(key) ?? { strategyId, market, heldRaw: 0n, buy: null }; holdings.set(key, found); return found; };
  for (const { strategyId, market, heldRaw } of booked) { if (typeof heldRaw !== "bigint" || heldRaw < 0n || holdings.has(JSON.stringify([strategyId, market]))) fail("BOOKS_INVALID"); of(strategyId, market).heldRaw = heldRaw; }
  const inFlight = new Set<string>(), held = new Set<string>(), ids = new Set<string>(), neverSent: string[] = [], feeUnknown: string[] = [], bookings: SpotBooking[] = []; let before = "";
  for (const { record, fills, lastReason, booked: isBooked } of executions) {
    const { executionId, market, side, state, createdAt } = record, ended = ENDED.includes(state), strategies = spotStrategiesOf(record.strategyId);
    if (ids.has(executionId) || createdAt < before || (side !== "BUY" && side !== "SELL") || (side === "BUY" && strategies.length > 1)) fail("RECORD_INVALID");
    if (inFlight.has(market) || (isBooked && (!ended || held.has(market)))) fail("ORDER_OF_EXECUTIONS");
    ids.add(executionId); before = createdAt;
    if (new Set(fills.map((f) => f.exchangeTradeId)).size !== fills.length || fills.some((f) => f.executionId !== executionId) || (fills.length > 0 && (UNSENT.includes(state) || state === "RISK_REJECTED"))) fail("FILLS_INVALID");
    if (!ended) inFlight.add(market);
    if (UNSENT.includes(state)) neverSent.push(executionId);
    const quantities = fills.map((f) => exact(f.quantity, "FILLS_INVALID")), quantityRaw = quantities.reduce((a, b) => a + b, 0n), squares = fills.reduce((sum, f, i) => sum + quantities[i]! * exact(f.price, "FILLS_INVALID"), 0n);
    if (side === "BUY") {
      const times = fills.map((f) => Date.parse(f.executedAt)); if (times.some((t) => !Number.isSafeInteger(t))) fail("FILLS_INVALID");
      of(strategies[0]!, market).buy = Object.freeze({ signalId: record.signalId ?? fail("RECORD_INVALID"), firstFillAtMs: times.length === 0 ? null : Math.min(nowMs, ...times), ended });
    }
    if (isBooked || fills.length === 0) continue;
    // FILL_COMPLETE is saved from the fills alone, before the fee of the order: what stands there then is the fee of an earlier piece, or none.
    const settled = typeof lastReason === "string" && lastReason !== "" && (lastReason !== "FILL_COMPLETE" || fills.every((f) => f.fee !== null));
    const parts = strategies.map((id) => of(id, market)), feeKnown = settled && record.totalFee !== null && record.feeCurrency === market.split("-")[0];
    // A fee has more places than a KRW amount here. What is paid is rounded up, what is received down.
    const fee = feeKnown ? fraction(record.totalFee, "FEE_INVALID") : null, feeRaw = fee === null ? 0n : upOf(fee.value * SPOT_SCALE, fee.one);
    const amountRaw = side === "BUY" ? upOf(squares, SPOT_SCALE) + feeRaw : squares / SPOT_SCALE > feeRaw ? squares / SPOT_SCALE - feeRaw : 0n;
    const shares = side === "BUY" ? [{ strategyId: strategies[0]!, soldRaw: quantityRaw, receivedRaw: amountRaw }] : shareSpotSale(quantityRaw, amountRaw, parts.map(({ strategyId, heldRaw }) => ({ strategyId, heldRaw })));
    shares.forEach(({ soldRaw }, i) => { parts[i]!.heldRaw += side === "BUY" ? soldRaw : -soldRaw; });
    if (ended && !feeKnown) feeUnknown.push(executionId);
    if (!ended || !feeKnown || held.has(market)) { held.add(market); continue; }
    for (const { strategyId, soldRaw, receivedRaw } of shares) if (soldRaw > 0n) bookings.push(Object.freeze({ id: JSON.stringify([executionId, strategyId]), executionId, strategyId, market, side, baseQtyRaw: soldRaw, quoteQtyRaw: receivedRaw, ts: createdAt }));
  }
  return Object.freeze({ holdings: Object.freeze([...holdings.values()].map((h) => Object.freeze({ ...h }))), inFlight: Object.freeze([...inFlight]), neverSent: Object.freeze(neverSent), bookings: Object.freeze(bookings), feeUnknown: Object.freeze(feeUnknown) });
}

/**
 * What rememberSpotFills has to be told. `complete` is the caller's word that the executions read were all that were made for this strategy and market since its
 * memory was stored; only then does a buy without an execution mean that it was never made, and not that it was overlooked.
 */
export function spotFillsSeen(memory: SpotStrategyMemory, strategyId: string, market: string, read: SpotExecutionsRead, complete: boolean): SpotFillsSeen {
  const found = read.holdings.find((h) => h.strategyId === strategyId && h.market === market), { buying } = memory, buy = found?.buy ?? null;
  const own = buying !== null && buy !== null && buy.signalId === spotSignalId(strategyId, market, buying.signalAtMs);
  return Object.freeze({ heldRaw: found?.heldRaw ?? 0n, buyFirstFillAtMs: own ? buy.firstFillAtMs : null, buyEnded: own ? buy.ended : buying === null || complete === true });
}
