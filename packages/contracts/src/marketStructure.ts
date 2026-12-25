/**
 * Read-only market structure projection for the grain sphere. It carries observed activity counts and sizes only.
 * It has no price, order, limit, risk, or authority fields, and it can never grant trading permission.
 * Unknown is never zero: a minute the server has no record for is null, a minute with a record and no trade is 0.
 */
export const MARKET_STRUCTURE_STATUSES = Object.freeze(["OK", "PARTIAL", "STALE"] as const);
export const MARKET_STRUCTURE_BASES = Object.freeze(["EXECUTED_TRADES", "TICKER_DELTA_ESTIMATE"] as const);
export const MARKET_STRUCTURE_SIDES = Object.freeze(["ASK", "BID"] as const);

/**
 * Signal candidates: how many KRW markets the canonical CIO rule rates BUY on one public ticker reading. It is NOT a count of
 * opportunities that beat cost: no spread, slippage or model probability is known here, so the basis name says so.
 */
export const MARKET_STRUCTURE_SIGNAL_BASES = Object.freeze(["CIO_BUY_COST_UNVERIFIED"] as const);

/**
 * Market wide overview of all KRW markets on one public ticker reading (WO D). Minute totals are ESTIMATES from accumulated-value deltas
 * across every KRW market, exactly like the per market minute values; there is no spread, no price and no opportunity here.
 */
export const MARKET_STRUCTURE_OVERVIEW_BASES = Object.freeze(["TICKER_ALL_KRW_ESTIMATE"] as const);

export const MARKET_STRUCTURE_MAX_MARKETS = 400;
export const MARKET_STRUCTURE_MAX_GRAINS = 1_500;
export const MARKET_STRUCTURE_MINUTE_MS = 60_000;
export const MARKET_STRUCTURE_MAX_WINDOW_MINUTES = 180;

export type MarketStructureStatus = (typeof MARKET_STRUCTURE_STATUSES)[number];
export type MarketStructureBasis = (typeof MARKET_STRUCTURE_BASES)[number];
export type MarketStructureSide = (typeof MARKET_STRUCTURE_SIDES)[number];
export type MarketStructureSize = 1 | 2 | 3 | 4 | 5;

export interface MarketStructureMarket {
  readonly id: string;
  readonly rank: number;
  /** null when the basis cannot observe trade counts (TICKER_DELTA_ESTIMATE). */
  readonly tradeCount: number | null;
  readonly valueKrw: number;
  readonly lastTradeAtMs: number | null;
}

export interface MarketStructureMinute {
  readonly t: number;
  /** All null under TICKER_DELTA_ESTIMATE: counts are not observable there. */
  readonly counts: readonly (number | null)[];
  readonly valuesKrw: readonly (number | null)[];
}

export interface MarketStructureGrain {
  readonly m: number;
  readonly agoMs: number;
  readonly v: MarketStructureSize;
  /** null under TICKER_DELTA_ESTIMATE: the side of a ticker-derived grain is unknown. */
  readonly side: MarketStructureSide | null;
}

export interface MarketStructureSignals {
  readonly basis: (typeof MARKET_STRUCTURE_SIGNAL_BASES)[number];
  /** Markets that produced a usable, fresh ticker observation. */
  readonly evaluated: number;
  /** Markets among them that the CIO rule rates BUY. Cost is not checked. */
  readonly candidates: number;
  /** The candidate with the largest 24h traded value, or null when there is none. */
  readonly top: string | null;
}

export interface MarketStructureOverview {
  readonly basis: (typeof MARKET_STRUCTURE_OVERVIEW_BASES)[number];
  /** KRW markets that produced a usable ticker row on the latest fetch (stablecoins included in the count). */
  readonly marketCount: number;
  /** 0..1: the 10 largest non-stablecoin markets' share of the 24h traded value of all non-stablecoin markets, or null when unknown. */
  readonly top10Share: number | null;
  /** Per minute, oldest first, `windowMinutes` long: the estimated traded value of ALL KRW markets in KRW, or null when that minute is unknown. */
  readonly minuteTotalsKrw: readonly (number | null)[];
}

export interface MarketStructureSnapshot {
  readonly schemaVersion: 1;
  readonly asOfMs: number;
  readonly windowMinutes: number;
  readonly status: MarketStructureStatus;
  readonly basis: MarketStructureBasis;
  readonly markets: readonly MarketStructureMarket[];
  readonly minutes: readonly MarketStructureMinute[];
  readonly grains: readonly MarketStructureGrain[];
  /** Optional: absent when the server does not evaluate signals. Old readers that reject extra keys must be updated together. */
  readonly signals?: MarketStructureSignals;
  /** Optional: absent when the server has no market wide reading yet. */
  readonly overview?: MarketStructureOverview;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function fail(code: string): never {
  throw new Error(`MARKET_STRUCTURE_${code}`);
}

/** Rejects extra fields, out-of-range numbers and inconsistent shapes so nothing else can ride along. */
export function validateMarketStructureSnapshot(value: unknown): MarketStructureSnapshot {
  const baseKeys = ["schemaVersion", "asOfMs", "windowMinutes", "status", "basis", "markets", "minutes", "grains"];
  const optionalKeys = isRecord(value) ? ["signals", "overview"].filter((key) => key in value) : [];
  if (!isRecord(value) || !hasExactKeys(value, [...baseKeys, ...optionalKeys]) || value.schemaVersion !== 1) {
    return fail("SCHEMA_INVALID");
  }
  let signals: MarketStructureSignals | undefined;
  if ("signals" in value) {
    const raw = value.signals;
    if (!isRecord(raw) || !hasExactKeys(raw, ["basis", "evaluated", "candidates", "top"])) return fail("SIGNALS_INVALID");
    if (!MARKET_STRUCTURE_SIGNAL_BASES.includes(raw.basis as MarketStructureSignals["basis"])) return fail("SIGNALS_INVALID");
    if (!isNonNegativeInt(raw.evaluated) || !isNonNegativeInt(raw.candidates) || raw.candidates > raw.evaluated || raw.evaluated > MARKET_STRUCTURE_MAX_MARKETS) return fail("SIGNALS_INVALID");
    if (raw.top !== null && (typeof raw.top !== "string" || !/^KRW-[A-Z0-9]{1,15}$/.test(raw.top))) return fail("SIGNALS_INVALID");
    if ((raw.top === null) !== (raw.candidates === 0)) return fail("SIGNALS_INVALID");
    signals = Object.freeze({ basis: raw.basis as MarketStructureSignals["basis"], evaluated: raw.evaluated, candidates: raw.candidates, top: raw.top as string | null });
  }
  if (!isNonNegativeInt(value.asOfMs)) return fail("AS_OF_INVALID");
  const windowMinutes = value.windowMinutes;
  if (!isNonNegativeInt(windowMinutes) || windowMinutes < 1 || windowMinutes > MARKET_STRUCTURE_MAX_WINDOW_MINUTES) return fail("WINDOW_INVALID");
  let overview: MarketStructureOverview | undefined;
  if ("overview" in value) {
    const raw = value.overview;
    if (!isRecord(raw) || !hasExactKeys(raw, ["basis", "marketCount", "top10Share", "minuteTotalsKrw"])) return fail("OVERVIEW_INVALID");
    if (!MARKET_STRUCTURE_OVERVIEW_BASES.includes(raw.basis as MarketStructureOverview["basis"])) return fail("OVERVIEW_INVALID");
    if (!isNonNegativeInt(raw.marketCount) || raw.marketCount > MARKET_STRUCTURE_MAX_MARKETS) return fail("OVERVIEW_INVALID");
    if (raw.top10Share !== null && (!isNonNegativeFinite(raw.top10Share) || raw.top10Share > 1)) return fail("OVERVIEW_INVALID");
    if (!Array.isArray(raw.minuteTotalsKrw) || raw.minuteTotalsKrw.length !== windowMinutes) return fail("OVERVIEW_INVALID");
    if (!raw.minuteTotalsKrw.every((v: unknown) => v === null || isNonNegativeFinite(v))) return fail("OVERVIEW_INVALID");
    overview = Object.freeze({ basis: raw.basis as MarketStructureOverview["basis"], marketCount: raw.marketCount, top10Share: raw.top10Share as number | null, minuteTotalsKrw: Object.freeze([...(raw.minuteTotalsKrw as (number | null)[])]) });
  }
  if (!MARKET_STRUCTURE_STATUSES.includes(value.status as MarketStructureStatus)) return fail("STATUS_INVALID");
  if (!MARKET_STRUCTURE_BASES.includes(value.basis as MarketStructureBasis)) return fail("BASIS_INVALID");
  if (!Array.isArray(value.markets) || value.markets.length > MARKET_STRUCTURE_MAX_MARKETS) return fail("MARKETS_INVALID");
  const estimate = value.basis === "TICKER_DELTA_ESTIMATE";
  const ids = new Set<string>();
  const markets = value.markets.map((raw: unknown, index: number): MarketStructureMarket => {
    if (!isRecord(raw) || !hasExactKeys(raw, ["id", "rank", "tradeCount", "valueKrw", "lastTradeAtMs"])) return fail("MARKET_INVALID");
    if (typeof raw.id !== "string" || !/^KRW-[A-Z0-9]{1,15}$/.test(raw.id) || ids.has(raw.id)) return fail("MARKET_ID_INVALID");
    ids.add(raw.id);
    if (raw.rank !== index + 1) return fail("MARKET_RANK_INVALID");
    if (estimate ? raw.tradeCount !== null : !isNonNegativeInt(raw.tradeCount)) return fail("MARKET_NUMBER_INVALID");
    if (!isNonNegativeFinite(raw.valueKrw)) return fail("MARKET_NUMBER_INVALID");
    if (raw.lastTradeAtMs !== null && !isNonNegativeInt(raw.lastTradeAtMs)) return fail("MARKET_LAST_TRADE_INVALID");
    return Object.freeze({ id: raw.id, rank: raw.rank, tradeCount: raw.tradeCount as number | null, valueKrw: raw.valueKrw, lastTradeAtMs: raw.lastTradeAtMs as number | null });
  });
  if (!Array.isArray(value.minutes) || value.minutes.length !== windowMinutes) return fail("MINUTES_INVALID");
  let previousT = -1;
  const minutes = value.minutes.map((raw: unknown): MarketStructureMinute => {
    if (!isRecord(raw) || !hasExactKeys(raw, ["t", "counts", "valuesKrw"]) || !isNonNegativeInt(raw.t)) return fail("MINUTE_INVALID");
    if (raw.t % MARKET_STRUCTURE_MINUTE_MS !== 0 || (previousT >= 0 && raw.t !== previousT + MARKET_STRUCTURE_MINUTE_MS)) return fail("MINUTE_ORDER_INVALID");
    previousT = raw.t;
    if (!Array.isArray(raw.counts) || !Array.isArray(raw.valuesKrw) || raw.counts.length !== markets.length || raw.valuesKrw.length !== markets.length) return fail("MINUTE_SHAPE_INVALID");
    const counts = raw.counts.map((count: unknown, index: number): number | null => {
      const amount = (raw.valuesKrw as unknown[])[index];
      if (estimate) {
        if (count !== null || (amount !== null && !isNonNegativeFinite(amount))) return fail("MINUTE_NUMBER_INVALID");
        return null;
      }
      if (count === null || amount === null) {
        if (count !== amount) return fail("MINUTE_UNKNOWN_MISMATCH");
        return null;
      }
      if (!isNonNegativeInt(count) || !isNonNegativeFinite(amount)) return fail("MINUTE_NUMBER_INVALID");
      if (count === 0 && amount !== 0) return fail("MINUTE_ZERO_MISMATCH");
      return count;
    });
    return Object.freeze({ t: raw.t, counts: Object.freeze(counts), valuesKrw: Object.freeze([...(raw.valuesKrw as (number | null)[])]) });
  });
  if (!Array.isArray(value.grains) || value.grains.length > MARKET_STRUCTURE_MAX_GRAINS) return fail("GRAINS_INVALID");
  const maxAgo = windowMinutes * MARKET_STRUCTURE_MINUTE_MS;
  const grains = value.grains.map((raw: unknown): MarketStructureGrain => {
    if (!isRecord(raw) || !hasExactKeys(raw, ["m", "agoMs", "v", "side"])) return fail("GRAIN_INVALID");
    if (!isNonNegativeInt(raw.m) || raw.m >= markets.length) return fail("GRAIN_MARKET_INVALID");
    if (!isNonNegativeInt(raw.agoMs) || raw.agoMs > maxAgo) return fail("GRAIN_AGO_INVALID");
    if (raw.v !== 1 && raw.v !== 2 && raw.v !== 3 && raw.v !== 4 && raw.v !== 5) return fail("GRAIN_SIZE_INVALID");
    if (estimate ? raw.side !== null : !MARKET_STRUCTURE_SIDES.includes(raw.side as MarketStructureSide)) return fail("GRAIN_SIDE_INVALID");
    return Object.freeze({ m: raw.m, agoMs: raw.agoMs, v: raw.v, side: raw.side as MarketStructureSide | null });
  });
  return Object.freeze({
    schemaVersion: 1 as const,
    asOfMs: value.asOfMs,
    windowMinutes,
    status: value.status as MarketStructureStatus,
    basis: value.basis as MarketStructureBasis,
    markets: Object.freeze(markets),
    minutes: Object.freeze(minutes),
    grains: Object.freeze(grains),
    ...(signals === undefined ? {} : { signals }),
    ...(overview === undefined ? {} : { overview }),
  });
}
