/**
 * "방금 비트코인을 샀어요": the newest PAPER fill the server reported, only while it is recent. Pure. No fill, an old one, one from the future or
 * a malformed one gives null, so the screen never announces a trade that the server did not record.
 */
export interface FillEventInput { readonly stage?: unknown; readonly status?: unknown; readonly market?: unknown; readonly occurredAt?: unknown; readonly fill?: { readonly side?: unknown } | null }
/** `expiresAt`: the last moment (ms) the text is true; after it the same event gives null. */
export interface RecentFillText { readonly headline: string; readonly sub: string; readonly expiresAt: number }

export const RECENT_FILL_MS = 10 * 60_000;
const CLOCK_SKEW_MS = 60_000;
const KST_MS = 9 * 3_600_000;
// Only names that need no guess; any other market keeps its own code.
const NAMES: Readonly<Record<string, string>> = Object.freeze({ "KRW-BTC": "비트코인을", "KRW-ETH": "이더리움을", "KRW-XRP": "리플을", "KRW-SOL": "솔라나를", "KRW-DOGE": "도지코인을" });

export function recentFillText(events: readonly FillEventInput[] | null | undefined, now: number): RecentFillText | null {
  if (events == null || !Number.isFinite(now)) return null;
  let newest: { readonly at: number; readonly market: string; readonly side: "BUY" | "SELL" } | null = null;
  for (const event of events) {
    const at = event.occurredAt, market = event.market, side = event.fill?.side;
    if (event.stage !== "FILL" || event.status !== "PASS" || typeof at !== "number" || !Number.isSafeInteger(at) || typeof market !== "string" || (side !== "BUY" && side !== "SELL")) continue;
    if (newest == null || at > newest.at) newest = { at, market, side };
  }
  if (newest == null || newest.at > now + CLOCK_SKEW_MS || now - newest.at > RECENT_FILL_MS) return null;
  const clock = new Date(newest.at + KST_MS).toISOString().slice(11, 16);
  const buy = newest.side === "BUY", word = buy ? "매수" : "매도", name = NAMES[newest.market];
  return Object.freeze({
    headline: name == null ? `방금 ${newest.market.replace(/^KRW-/, "")} ${word}가 체결됐어요` : `방금 ${name} ${buy ? "샀어요" : "팔았어요"}`,
    sub: `${clock} 모의 ${word} 체결 · 실제 돈은 쓰지 않아요`,
    expiresAt: newest.at + RECENT_FILL_MS,
  });
}
