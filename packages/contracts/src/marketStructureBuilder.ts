import {
  MARKET_STRUCTURE_MAX_GRAINS,
  MARKET_STRUCTURE_MINUTE_MS,
  type MarketStructureGrain,
  type MarketStructureMarket,
  type MarketStructureMinute,
  type MarketStructureSide,
  type MarketStructureSize,
  type MarketStructureSnapshot,
} from "./marketStructure";

/** Pure snapshot builder. It never reads a database or a clock: the caller passes already-read executed trades. */
export const MARKET_STRUCTURE_WINDOW_MINUTES = 60;
export const MARKET_STRUCTURE_STALE_AFTER_MS = 3 * 60_000;
export const MARKET_STRUCTURE_UNAVAILABLE_AFTER_MS = 10 * 60_000;
/** Upper bounds in KRW for sizes 1..4. Anything above the last bound is size 5. */
export const MARKET_STRUCTURE_SIZE_BOUNDS_KRW = Object.freeze([10_000, 100_000, 1_000_000, 10_000_000] as const);

export interface MarketStructureTradeInput {
  readonly tradedAtMs: number;
  readonly price: number;
  readonly volume: number;
  readonly side: string;
}

export interface MarketStructureMarketInput {
  readonly id: string;
  /** Earliest time from which the server holds a complete record for this market, or null when it holds none. */
  readonly recordedFromMs: number | null;
  readonly trades: readonly MarketStructureTradeInput[];
}

export function marketStructureSize(valueKrw: number): MarketStructureSize {
  const bounds = MARKET_STRUCTURE_SIZE_BOUNDS_KRW;
  if (valueKrw < bounds[0]) return 1;
  if (valueKrw < bounds[1]) return 2;
  if (valueKrw < bounds[2]) return 3;
  if (valueKrw < bounds[3]) return 4;
  return 5;
}

/** Freshness of a built snapshot, decided by the caller's clock. UNAVAILABLE means the route must answer 503. */
export function classifyMarketStructureFreshness(asOfMs: number, nowMs: number): "OK" | "STALE" | "UNAVAILABLE" {
  const age = nowMs - asOfMs;
  if (!Number.isFinite(age) || age >= MARKET_STRUCTURE_UNAVAILABLE_AFTER_MS) return "UNAVAILABLE";
  return age >= MARKET_STRUCTURE_STALE_AFTER_MS ? "STALE" : "OK";
}

function validTrade(trade: MarketStructureTradeInput): boolean {
  return (
    Number.isFinite(trade.tradedAtMs) &&
    Number.isFinite(trade.price) &&
    Number.isFinite(trade.volume) &&
    trade.price >= 0 &&
    trade.volume >= 0 &&
    (trade.side === "ASK" || trade.side === "BID")
  );
}

export function buildMarketStructureSnapshot(input: {
  readonly nowMs: number;
  readonly markets: readonly MarketStructureMarketInput[];
}): MarketStructureSnapshot {
  const windowMinutes = MARKET_STRUCTURE_WINDOW_MINUTES;
  const currentMinute = Math.floor(input.nowMs / MARKET_STRUCTURE_MINUTE_MS) * MARKET_STRUCTURE_MINUTE_MS;
  const firstMinute = currentMinute - (windowMinutes - 1) * MARKET_STRUCTURE_MINUTE_MS;

  interface Prepared {
    readonly id: string;
    readonly recordedFromMs: number | null;
    readonly counts: number[];
    readonly values: number[];
    tradeCount: number;
    valueKrw: number;
    lastTradeAtMs: number | null;
    readonly trades: { readonly at: number; readonly value: number; readonly side: MarketStructureSide }[];
  }

  const prepared: Prepared[] = input.markets.map((market) => {
    const entry: Prepared = {
      id: market.id,
      recordedFromMs: market.recordedFromMs,
      counts: new Array<number>(windowMinutes).fill(0),
      values: new Array<number>(windowMinutes).fill(0),
      tradeCount: 0,
      valueKrw: 0,
      lastTradeAtMs: null,
      trades: [],
    };
    for (const trade of market.trades) {
      if (!validTrade(trade) || trade.tradedAtMs > input.nowMs) continue;
      if (trade.tradedAtMs < firstMinute) continue;
      const value = trade.price * trade.volume;
      const index = Math.floor((trade.tradedAtMs - firstMinute) / MARKET_STRUCTURE_MINUTE_MS);
      entry.counts[index] = (entry.counts[index] ?? 0) + 1;
      entry.values[index] = (entry.values[index] ?? 0) + value;
      entry.tradeCount += 1;
      entry.valueKrw += value;
      if (entry.lastTradeAtMs === null || trade.tradedAtMs > entry.lastTradeAtMs) entry.lastTradeAtMs = trade.tradedAtMs;
      entry.trades.push({ at: trade.tradedAtMs, value, side: trade.side as MarketStructureSide });
    }
    return entry;
  });

  const ranked = [...prepared].sort((a, b) => b.valueKrw - a.valueKrw || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const markets: MarketStructureMarket[] = ranked.map((entry, index) => ({
    id: entry.id,
    rank: index + 1,
    tradeCount: entry.tradeCount,
    valueKrw: entry.valueKrw,
    lastTradeAtMs: entry.lastTradeAtMs,
  }));

  /** A minute is known only when the record starts at or before that minute's start. */
  const known = (entry: Prepared, minuteStart: number): boolean => entry.recordedFromMs !== null && entry.recordedFromMs <= minuteStart;
  const minutes: MarketStructureMinute[] = [];
  for (let i = 0; i < windowMinutes; i += 1) {
    const t = firstMinute + i * MARKET_STRUCTURE_MINUTE_MS;
    minutes.push({
      t,
      counts: ranked.map((entry) => (known(entry, t) ? (entry.counts[i] ?? 0) : null)),
      valuesKrw: ranked.map((entry) => (known(entry, t) ? (entry.values[i] ?? 0) : null)),
    });
  }

  const grainCandidates: { readonly at: number; readonly rank: number; readonly grain: MarketStructureGrain }[] = [];
  ranked.forEach((entry, rankIndex) => {
    for (const trade of entry.trades) {
      grainCandidates.push({
        at: trade.at,
        rank: rankIndex,
        grain: { m: rankIndex, agoMs: Math.max(0, Math.round(input.nowMs - trade.at)), v: marketStructureSize(trade.value), side: trade.side },
      });
    }
  });
  grainCandidates.sort((a, b) => b.at - a.at || a.rank - b.rank);
  const grains = grainCandidates.slice(0, MARKET_STRUCTURE_MAX_GRAINS).map((candidate) => candidate.grain);

  const everyMinuteKnown = ranked.length > 0 && ranked.every((entry) => known(entry, firstMinute));
  return {
    schemaVersion: 1,
    asOfMs: input.nowMs,
    windowMinutes,
    status: everyMinuteKnown ? "OK" : "PARTIAL",
    basis: "EXECUTED_TRADES",
    markets,
    minutes,
    grains,
  };
}

/** Per-minute value bounds in KRW for sizes 1..4 of a ticker-derived grain (one grain is one market and one minute). */
export const MARKET_STRUCTURE_MINUTE_SIZE_BOUNDS_KRW = Object.freeze([1_000_000, 10_000_000, 100_000_000, 1_000_000_000] as const);

export function marketStructureMinuteSize(valueKrw: number): MarketStructureSize {
  const bounds = MARKET_STRUCTURE_MINUTE_SIZE_BOUNDS_KRW;
  if (valueKrw < bounds[0]) return 1;
  if (valueKrw < bounds[1]) return 2;
  if (valueKrw < bounds[2]) return 3;
  if (valueKrw < bounds[3]) return 4;
  return 5;
}
