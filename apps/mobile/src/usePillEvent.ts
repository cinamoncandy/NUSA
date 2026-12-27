import { useEffect, useRef, useState } from "react";
import { nextPill, pillEvent, PILL_MS, type PillCounts, type PillEvent } from "./nowPillModel";
import type { PaperOrderReasonCategory } from "./paperOrderReason";

const EMPTY: PillCounts = Object.freeze({ decision: null, order: null, fill: null });

/** The event to show now. Without live data nothing is shown and the counts seen before are forgotten, so a reconnect is never an event. */
export function usePillEvent(live: boolean, counts: PillCounts, category: PaperOrderReasonCategory | null): PillEvent | null {
  const before = useRef<PillCounts>(EMPTY), lastDecision = useRef<number | null>(null);
  const [event, setEvent] = useState<PillEvent | null>(null);
  const { decision, order, fill } = counts;
  useEffect(() => {
    const now = Date.now(), after: PillCounts = live ? { decision, order, fill } : EMPTY;
    const found = pillEvent(before.current, after, category, now, lastDecision.current);
    before.current = after;
    if (found?.kind === "DECISION") lastDecision.current = now;
    setEvent((shown) => (live ? nextPill(shown, found, now) : null));
    // The outcome only words an event; a change of it alone is not one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, decision, order, fill]);
  useEffect(() => {
    if (event == null) return undefined;
    const timer = setTimeout(() => setEvent((shown) => (shown === event ? null : shown)), PILL_MS[event.kind]);
    return () => clearTimeout(timer);
  }, [event]);
  return event;
}
