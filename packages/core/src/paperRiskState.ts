import type { PaperLedgerEntry, PaperOrder, PaperSide } from "./paperBroker";

/**
 * Derives the live rate/burst/exposure/loss-streak state that evaluatePreTradeRisk's
 * circuit breakers are checked against, from the broker's actual order and ledger
 * history. A caller that feeds these from anything other than real history (a
 * hardcoded 0, a stale cache) makes the corresponding limit unreachable regardless
 * of what the account actually did.
 */

export function tradingDayOf(iso: string): string {
  return new Date(parsePaperOrderTimestamp(iso)).toISOString().slice(0, 10);
}

export function parsePaperOrderTimestamp(filledAt: string): number {
  // Without an explicit offset, Date.parse depends on the host's local timezone.
  // Such a value cannot safely determine daily notional or order-rate windows.
  if (typeof filledAt !== "string") throw new Error("INVALID_ORDER_TIMESTAMP");
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/i.exec(filledAt);
  if (!match) throw new Error("INVALID_ORDER_TIMESTAMP");
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fractionalSeconds, zone] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59) throw new Error("INVALID_ORDER_TIMESTAMP");
  // Date.parse and the returned millisecond instant cannot preserve sub-millisecond ordering.
  if (fractionalSeconds !== undefined && fractionalSeconds.length > 3) throw new Error("INVALID_ORDER_TIMESTAMP");
  if (zone.toUpperCase() !== "Z") {
    const offset = zone.slice(1).replace(":", "");
    // RFC 3339 -00:00 means the local offset is unknown, not known to be UTC.
    if (zone.startsWith("-") && offset === "0000") throw new Error("INVALID_ORDER_TIMESTAMP");
    const offsetHour = Number(offset.slice(0, 2));
    const offsetMinute = Number(offset.slice(2));
    if (offsetHour > 14 || offsetMinute > 59 || (offsetHour === 14 && offsetMinute !== 0)) throw new Error("INVALID_ORDER_TIMESTAMP");
  }
  const parsed = Date.parse(filledAt);
  if (!Number.isFinite(parsed)) throw new Error("INVALID_ORDER_TIMESTAMP");
  return parsed;
}

export function computeOrderRateState(
  orders: readonly PaperOrder[],
  nowMs: number,
  upcomingSide: PaperSide
): Readonly<{ ordersInLastSecond: number; ordersInLastMinute: number; sameSideStreak: number }> {
  let ordersInLastSecond = 0;
  let ordersInLastMinute = 0;
  for (const order of orders) {
    // Corrupt timestamps fail closed (loud) instead of evading burst limits;
    // future timestamps (clock skew) count as recent (conservative) rather
    // than being ignored.
    const age = nowMs - parsePaperOrderTimestamp(order.filledAt);
    if (age < 1_000) ordersInLastSecond += 1;
    if (age < 60_000) ordersInLastMinute += 1;
  }
  // orders is most-recent-first (PaperBroker.execute unshifts), so a run from the
  // front counts the unbroken streak of the same side leading up to this command.
  let sameSideStreak = 0;
  for (const order of orders) {
    if (order.side !== upcomingSide) break;
    sameSideStreak += 1;
  }
  return Object.freeze({ ordersInLastSecond, ordersInLastMinute, sameSideStreak });
}

export function computeDailyNotional(
  orders: readonly PaperOrder[],
  tradingDay: string
): Readonly<{ dailyBuyNotional: number; dailySellNotional: number }> {
  let dailyBuyNotional = 0;
  let dailySellNotional = 0;
  for (const order of orders) {
    if (tradingDayOf(order.filledAt) !== tradingDay) continue;
    const notional = order.quantity * order.price;
    if (order.side === "BUY") dailyBuyNotional += notional;
    else dailySellNotional += notional;
  }
  return Object.freeze({ dailyBuyNotional, dailySellNotional });
}

/**
 * Counts the unbroken run of losing closes ending at the most recent fill. Only SELL
 * fills realize P&L (PaperBroker never changes realizedPnl on a BUY), so a fill's own
 * P&L is the delta between its cumulative realizedPnlAfter and the one immediately
 * before it -- regardless of whether that prior fill was a BUY or a SELL.
 */
export function computeConsecutiveLossCount(ledger: readonly PaperLedgerEntry[]): number {
  let count = 0;
  for (let index = ledger.length - 1; index >= 0; index -= 1) {
    const entry = ledger[index];
    if (entry.side !== "SELL") continue;
    const priorRealizedPnl = index === 0 ? 0 : ledger[index - 1].realizedPnlAfter;
    const tradePnl = entry.realizedPnlAfter - priorRealizedPnl;
    if (tradePnl >= 0) break;
    count += 1;
  }
  return count;
}

export interface SessionPeakEquityTracker {
  /** Folds `equity` into the running peak and returns the peak (which is >= equity). */
  observe(equity: number): number;
}

export function createSessionPeakEquityTracker(initialPeakEquity: number): SessionPeakEquityTracker {
  let peak = Number.isFinite(initialPeakEquity) ? initialPeakEquity : 0;
  return Object.freeze({
    observe(equity: number): number {
      if (Number.isFinite(equity) && equity > peak) peak = equity;
      return peak;
    }
  });
}
