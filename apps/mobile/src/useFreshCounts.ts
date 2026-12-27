import { useEffect, useState } from "react";

/**
 * True while a rise of a server count may be shown as something that just happened. After the app was away (in the background, or without live
 * data) it stays false until a snapshot newer than the one held arrives: that one is the new starting point, so what happened meanwhile is never
 * shown as happening now. The caller hides its counts while this is false.
 */
export function useFreshCounts(present: boolean, snapshotAt: number | null): boolean {
  const [held, setHeld] = useState<{ readonly at: number | null } | null>(null);
  useEffect(() => {
    if (!present) setHeld((was) => (was != null && was.at === snapshotAt ? was : { at: snapshotAt }));
    else setHeld((was) => (was != null && was.at !== snapshotAt ? null : was));
  }, [present, snapshotAt]);
  return present && held == null;
}
