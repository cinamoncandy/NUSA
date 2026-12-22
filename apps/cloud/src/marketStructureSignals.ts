import type { MarketStructureSignals } from "../../../packages/contracts/src/marketStructure";
import { upbitTickerToIntelligenceObservation } from "./upbitTickerObservation";
import { decideCio } from "./cioDecisionEngine";
import type { UpbitTicker } from "./upbitWebSocket";

const MARKET_PATTERN = /^KRW-[A-Z0-9]{1,15}$/;

function asTicker(row: unknown): (UpbitTicker & { readonly market: string }) | null {
  if (row === null || typeof row !== "object" || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  const market = typeof r.market === "string" ? r.market.trim().toUpperCase() : "";
  if (!MARKET_PATTERN.test(market)) return null;
  const tradePrice = Number(r.trade_price);
  const change = Number(r.signed_change_rate);
  const turnover = Number(r.acc_trade_price_24h);
  const timestamp = Number(r.trade_timestamp);
  if (!Number.isFinite(tradePrice) || tradePrice <= 0 || !Number.isFinite(change) || !Number.isFinite(turnover) || turnover < 0 || !Number.isSafeInteger(timestamp) || timestamp < 0) return null;
  const volume = Number(r.acc_trade_volume_24h);
  return { type: "ticker", code: market, market, trade_price: tradePrice, signed_change_rate: change, acc_trade_price_24h: turnover, acc_trade_volume: Number.isFinite(volume) ? volume : 0, trade_timestamp: timestamp } as UpbitTicker & { readonly market: string };
}

/**
 * Signal candidates over the whole KRW ticker list: the same canonical rule the CI market selector uses (a fresh ticker reading that
 * the CIO rates BUY). It does not check cost, spread or slippage and is never called an opportunity; it grants nothing.
 */
export function evaluateSignalCandidates(rows: unknown, nowMs: number): MarketStructureSignals | null {
  if (!Array.isArray(rows) || !Number.isSafeInteger(nowMs) || nowMs < 0) return null;
  let evaluated = 0;
  const candidates: { readonly market: string; readonly turnover: number }[] = [];
  for (const row of rows) {
    const ticker = asTicker(row);
    if (ticker === null) continue;
    const observation = upbitTickerToIntelligenceObservation(ticker, { now: nowMs });
    if (observation == null) continue;
    evaluated += 1;
    const decision = decideCio({
      symbol: ticker.market,
      now: nowMs,
      signals: [{ source: "CHART", score: observation.sentiment, confidence: observation.confidence, observedAt: observation.observedAt, reason: observation.summary }],
      currentAllocation: 0,
      maxAllocation: 0.1,
      maxLeverage: 1,
      risk: "MEDIUM",
      tradingEnabled: true,
    });
    if (decision.action === "BUY") candidates.push({ market: ticker.market, turnover: ticker.acc_trade_price_24h ?? 0 });
  }
  candidates.sort((a, b) => b.turnover - a.turnover || (a.market < b.market ? -1 : 1));
  return Object.freeze({ basis: "CIO_BUY_COST_UNVERIFIED" as const, evaluated, candidates: candidates.length, top: candidates.length === 0 ? null : candidates[0]!.market });
}
