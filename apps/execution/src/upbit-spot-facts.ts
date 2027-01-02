import { SPOT_SCALE, spotRaw, type SpotContext, type SpotFeasibilityPolicy, type SpotMarketState, type SpotTickBand, type SpotVenueRules } from "./spot-order-feasibility";
import type { SpotBook } from "./spot-entry-size";

/**
 * The answers of Upbit, as its reference documents them (read 2027-01-02), as the facts planSpotSignals works with. Pure: it asks nothing and keeps nothing.
 *
 * An answer that cannot be understood is a fact that is missing, with its name, and never a guess. What the venue does not say stays the caller's: the smallest
 * step of a quantity (no page states it; null blocks every order), a known end of trading (no answer has it, only notices), and what Risk allows for one order.
 */
export interface UpbitAnswer { readonly body: unknown; /** When it was asked for, by our own clock. The answer is at least this new. */ readonly askedAtMs: number; }

export interface UpbitMarketAnswers {
  /** GET /v1/orders/chance of this market. */
  readonly chance: UpbitAnswer | null;
  /** GET /v1/market/all?is_details=true. */
  readonly markets: UpbitAnswer | null;
  /** GET /v1/orderbook/instruments. What is said about a list of markets under orderbook holds here too. */
  readonly instruments: UpbitAnswer | null;
  /**
   * GET /v1/orderbook, not grouped. One market that the venue does not know (a coin no longer traded) makes it refuse a whole list with 404, and a market named
   * twice comes back twice, which counts as no answer. So name each market once, and after a 404 ask for the held ones one by one: without a book no stop is planned.
   */
  readonly orderbook: UpbitAnswer | null;
}

export interface UpbitMarketSettings {
  readonly tickBands: readonly SpotTickBand[];
  readonly quantityStepRaw: bigint | null;
  /**
   * What Risk allows for one order. The smaller of this and the maximum of the venue counts, and a larger sale goes in pieces. When it is below the minimum of
   * the venue, or unknown, nothing is bought. A sale is then still planned, up to the maximum of the venue: whether it may go is for Risk to say, not for a missing fact.
   */
  readonly maxOrderRaw: bigint;
  readonly tradingEndsAtMs: number | null;
  readonly policy: SpotFeasibilityPolicy;
}

export type UpbitMissing = "ORDER_RULES" | "MARKET_STATE" | "TICK" | "ORDER_BOOK";
/** Reasons of our own against a buy. They go into the context as cautions that stop a buy; a sale goes on. */
export type UpbitBuyBlock = "ORDER_LIMIT_BELOW_MINIMUM" | "MARKET_ORDERS_NOT_TAKEN";
export interface UpbitMarketFacts {
  /** null when nothing can be ordered: the rules, the state or the book are missing. Without the tick alone, buys are blocked and sales at the market price go on. */
  readonly context: SpotContext | null;
  readonly book: SpotBook | null;
  readonly missing: readonly UpbitMissing[];
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
/** The one entry for a market in a list. Two are a contradiction, so neither counts. */
function entryOf(answer: UpbitAnswer | null, market: string): Record<string, unknown> | null {
  if (answer === null || !time(answer.askedAtMs) || !Array.isArray(answer.body)) return null;
  const found = answer.body.filter((item): item is Record<string, unknown> => object(item) && item["market"] === market);
  return found.length === 1 ? found[0]! : null;
}
const amount = (text: unknown): bigint | null => { const raw = typeof text === "string" ? spotRaw(text) : null; return raw !== null && raw > 0n ? raw : null; };
const larger = (a: bigint, b: bigint): bigint => (a > b ? a : b);

/** A rate such as "0.0005" in parts per million, rounded up; null when it is none below one. */
function ppm(text: unknown): bigint | null {
  const match = typeof text === "string" ? /^0(?:\.(\d{1,30}))?$/.exec(text) : null; if (match === null) return null;
  const digits = match[1] ?? "", one = 10n ** BigInt(digits.length); return (BigInt(digits || "0") * 1_000_000n + one - 1n) / one;
}

function rulesOf(answer: UpbitAnswer | null, market: string, settings: UpbitMarketSettings, tick: bigint | null): SpotVenueRules | null {
  if (answer === null || !time(answer.askedAtMs) || !object(answer.body) || !object(answer.body["market"])) return null;
  const { bid_fee, ask_fee } = answer.body, venue = answer.body["market"], { bid, ask } = venue;
  if (venue["id"] !== market || venue["state"] !== "active" || !object(bid) || !object(ask) || bid["currency"] !== "KRW") return null;
  const fees = [ppm(bid_fee), ppm(ask_fee)], least = [amount(bid["min_total"]), amount(ask["min_total"])], most = amount(venue["max_total"]);
  if (fees[0] == null || fees[1] == null || least[0] == null || least[1] == null || most === null || most < larger(least[0], least[1])) return null;
  const minTotalRaw = larger(least[0], least[1]), limited = typeof settings.maxOrderRaw === "bigint" && settings.maxOrderRaw >= minTotalRaw && settings.maxOrderRaw < most;
  return Object.freeze({ market, tickBands: tick === null ? [] : settings.tickBands, ...(tick === null ? {} : { currentTickRaw: tick }), quantityStepRaw: settings.quantityStepRaw, minTotalRaw,
    maxTotalRaw: limited ? settings.maxOrderRaw : most, feePpm: larger(fees[0], fees[1]), observedAtMs: answer.askedAtMs });
}

/** A caution that stops a buy and that the answer does not name (renamed, left out) is not known to be off, so it counts as raised: no buy, and a sale goes on. */
function stateOf(answer: UpbitAnswer | null, market: string, { tradingEndsAtMs, policy }: UpbitMarketSettings): SpotMarketState | null {
  const event = entryOf(answer, market)?.["market_event"]; if (!object(event) || typeof event["warning"] !== "boolean" || !object(event["caution"])) return null;
  const flags = Object.entries(event["caution"]); if (flags.some(([, on]) => typeof on !== "boolean")) return null;
  const named = new Set(flags.map(([name]) => name)), unnamed = Array.isArray(policy?.blockingCautions) ? policy.blockingCautions.filter((name) => !named.has(name)) : [];
  return Object.freeze({ market, warning: event["warning"], cautions: Object.freeze([...flags.flatMap(([name, on]) => (on === true ? [name] : [])), ...unnamed]), tradingEndsAtMs, observedAtMs: answer!.askedAtMs });
}

/** The book comes as JSON numbers. A price has to be one that eight places hold exactly; a quantity is only used as depth and is rounded down. */
function rawOf(value: unknown, exact: boolean): bigint | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value >= 1e15) return null;
  const text = value.toFixed(8), raw = spotRaw(text); if (raw === null) return null;
  return Number(text) === value ? raw : exact ? null : Number(text) > value ? raw - 1n : raw;
}
function bookOf(answer: UpbitAnswer | null, market: string): SpotBook | null {
  const entry = entryOf(answer, market); if (entry === null || !time(entry["timestamp"]) || Number(entry["level"]) !== 0 || !Array.isArray(entry["orderbook_units"])) return null;
  const side = (name: "ask" | "bid"): { priceRaw: bigint; quantityRaw: bigint }[] | null => {
    const levels: { priceRaw: bigint; quantityRaw: bigint }[] = []; let empty = false;
    for (const unit of entry["orderbook_units"] as unknown[]) {
      const priceRaw = object(unit) ? rawOf(unit[`${name}_price`], true) : null, quantityRaw = object(unit) ? rawOf(unit[`${name}_size`], false) : null; if (priceRaw === null || quantityRaw === null) return null;
      // A thin side is filled up with zeros. Anything after them is not a book.
      if (priceRaw === 0n) { empty = true; continue; } if (empty) return null; if (quantityRaw > 0n) levels.push(Object.freeze({ priceRaw, quantityRaw }));
    }
    return levels;
  };
  const asks = side("ask"), bids = side("bid"); if (asks === null || bids === null) return null;
  // The time of the venue when it is the older one: a clock that runs ahead must not make an old book new.
  return Object.freeze({ market, asks: Object.freeze(asks), bids: Object.freeze(bids), observedAtMs: Math.min(entry["timestamp"], answer!.askedAtMs) });
}

/** Why nothing may be bought although every fact is there. A buy and the sale that ends it both go at the market price, so the venue has to take both. */
function buyBlocks(answer: UpbitAnswer, rules: SpotVenueRules, settings: UpbitMarketSettings): UpbitBuyBlock[] {
  const venue = (answer.body as { market: Record<string, unknown> }).market, { bid_types, ask_types } = venue, blocks: UpbitBuyBlock[] = [];
  if (!(typeof settings.maxOrderRaw === "bigint" && settings.maxOrderRaw >= rules.minTotalRaw)) blocks.push("ORDER_LIMIT_BELOW_MINIMUM");
  if (!(Array.isArray(bid_types) && bid_types.includes("price") && Array.isArray(ask_types) && ask_types.includes("market"))) blocks.push("MARKET_ORDERS_NOT_TAKEN");
  return blocks;
}

export function upbitMarketFacts(market: string, answers: UpbitMarketAnswers, settings: UpbitMarketSettings, nowMs: number): UpbitMarketFacts {
  const instrument = entryOf(answers.instruments, market), tick = instrument?.["quote_currency"] === "KRW" ? amount(instrument["tick_size"]) : null;
  const rules = rulesOf(answers.chance, market, settings, tick), state = stateOf(answers.markets, market, settings), book = bookOf(answers.orderbook, market);
  const missing: UpbitMissing[] = []; if (rules === null) missing.push("ORDER_RULES"); if (state === null) missing.push("MARKET_STATE"); if (tick === null) missing.push("TICK"); if (book === null) missing.push("ORDER_BOOK");
  const quote = book === null ? null : Object.freeze({ market, bidRaw: book.bids[0]?.priceRaw ?? 0n, askRaw: book.asks[0]?.priceRaw ?? 0n, observedAtMs: book.observedAtMs });
  if (rules === null || state === null || quote === null) return Object.freeze({ context: null, book, missing: Object.freeze(missing) });
  const blocks = buyBlocks(answers.chance!, rules, settings), { policy } = settings;
  return Object.freeze({ context: Object.freeze({ rules, quote, nowMs, state: blocks.length === 0 ? state : Object.freeze({ ...state, cautions: Object.freeze([...state.cautions, ...blocks]) }),
    policy: blocks.length === 0 ? policy : Object.freeze({ ...policy, blockingCautions: Object.freeze([...policy.blockingCautions, ...blocks]) }) }), book, missing: Object.freeze(missing) });
}

export interface UpbitAccountFacts {
  /** What can be spent. 0 while coins or money are locked by something that is not ours. */
  readonly freeCashRaw: bigint;
  /** Every coin held, also one that no strategy knows, as its KRW market; the caller leaves out coins without one. */
  readonly positions: readonly { readonly market: string; readonly positionRaw: bigint }[];
  /** Markets with coins that are locked although no order of ours is open: an order by hand, or a withdrawal. Somebody has to look. */
  readonly lockedElsewhere: readonly string[];
  /** Money is locked and no order of ours is open anywhere. It may be a buy that we sent and that was called refused, and a second one must not follow. Somebody has to look. */
  readonly cashLockedElsewhere: boolean;
}

/**
 * GET /v1/accounts. `inFlight` are the markets with an order of ours that has not ended (readSpotExecutions); ask for the accounts after that was read, never
 * before, or a buy that has just ended could be paid for twice. null when the answer cannot be understood: an alarm, not an empty account.
 *
 * Coins locked by something else cannot be sold, so they are left out of the position. Then a stop still sells what is free, and nothing is bought anywhere,
 * because what is held is not known to be all. Locked money stops every buy too. While an order of ours is open, in any market, more locked money is not noticed.
 */
export function upbitAccountFacts(accounts: unknown, inFlight: readonly string[]): UpbitAccountFacts | null {
  if (!Array.isArray(accounts)) return null;
  const seen = new Set<string>(), positions: { market: string; positionRaw: bigint }[] = [], lockedElsewhere: string[] = []; let cashRaw = 0n, cashLockedElsewhere = false;
  for (const item of accounts as unknown[]) {
    if (!object(item) || typeof item["currency"] !== "string" || !/^[A-Z0-9]+$/.test(item["currency"]) || seen.has(item["currency"])) return null;
    const { currency } = item, freeRaw = held(item["balance"]), lockedRaw = held(item["locked"]), market = `KRW-${currency}`; if (freeRaw === null || lockedRaw === null) return null;
    seen.add(currency); if (currency === "KRW") { cashRaw = freeRaw; cashLockedElsewhere = lockedRaw > 0n && inFlight.length === 0; continue; }
    const elsewhere = lockedRaw > 0n && !inFlight.includes(market), positionRaw = elsewhere ? freeRaw : freeRaw + lockedRaw; if (elsewhere) lockedElsewhere.push(market);
    if (positionRaw > 0n || elsewhere) positions.push(Object.freeze({ market, positionRaw }));
  }
  return Object.freeze({ freeCashRaw: cashLockedElsewhere || lockedElsewhere.length > 0 ? 0n : cashRaw, positions: Object.freeze(positions), lockedElsewhere: Object.freeze(lockedElsewhere), cashLockedElsewhere });
}
/** A balance can have more places than an order can use; the rest is left out. */
function held(text: unknown): bigint | null { const match = typeof text === "string" ? /^(\d{1,20})(?:\.(\d{1,40}))?$/.exec(text) : null; return match === null ? null : BigInt(match[1]!) * SPOT_SCALE + BigInt((match[2] ?? "").slice(0, 8).padEnd(8, "0")); }
