import { useEffect, useState } from "react";
import { RECENT_FILL_MS, recentFillText, type FillEventInput, type RecentFillText } from "./recentFillModel";

/** Longest single wait; a clock that is off never leaves the text waiting for much longer than its own window. */
const MAX_WAIT_MS = RECENT_FILL_MS + 61_000;

/** "방금 …샀어요" that also ends by itself: one timer redraws the screen when the text expires, even when no new server data arrives. */
export function useRecentFill(events: readonly FillEventInput[] | null | undefined): RecentFillText | null {
  const [tick, setTick] = useState(0);
  const text = recentFillText(events, Date.now());
  const expiresAt = text?.expiresAt ?? null;
  useEffect(() => {
    if (expiresAt == null) return undefined;
    // One more millisecond: at the exact end the text still counts as recent. The tick re-arms the timer if it fired early.
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(MAX_WAIT_MS, Math.max(1, expiresAt - Date.now() + 1)));
    return () => clearTimeout(timer);
  }, [expiresAt, tick]);
  return text;
}
