/**
 * "Where did the flow stop?" for the Now screen (redesign 2026-10-19). When the server's consecutive-loss limit has stopped new
 * buys today, the honest reading is not "no execution" but "decisions run, buys are turned down at the risk gate". Read-only presentation:
 * it never decides, resets or hides the limit, and shows only counters the server sent (an unknown count is null, never 0).
 */
export interface RiskGateInput {
  /** From buildLossLimitLine: "STOPPED" only when today's consecutive losses reached the server's limit. */
  readonly lossLimitState: "STOPPED" | "WARNING" | "DISABLED" | null;
  readonly decisionCount: number | null;
  readonly paperOrderCount: number | null;
  readonly buySignalCount?: unknown;
  readonly buyBlockedCount?: unknown;
  /** From the server's lossLimit: today's consecutive losses and the limit, for the streak cells. */
  readonly consecutiveLossCount?: unknown;
  readonly maxConsecutiveLosses?: unknown;
  /** From the server's lossLimit: start of the KST day and the fill time of the loss that reached the limit. */
  readonly periodStartedAt?: unknown;
  readonly limitReachedAt?: unknown;
  readonly now?: number;
}

export interface RiskGateModel {
  readonly headline: string;
  readonly detail: string;
  /** Buy signals the risk checks or the order path turned down since 09:00 KST (they are dropped, not kept for later); null when the server did not report it. */
  readonly blocked: number | null;
  readonly signals: number | null;
  /** Decisions since 09:00 KST (always known when the gate shows). */
  readonly decisions: number;
  /** Consecutive losses against the limit; null unless both are valid integers and the count reached the limit. */
  readonly streak: { readonly count: number; readonly max: number } | null;
  /** Today's ruler: day start, the moment buys stopped (the limit-reaching loss) and now. Null unless the server sent both markers in order. */
  readonly day: { readonly start: number; readonly stop: number; readonly now: number } | null;
}

const count = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

export function buildRiskGate(input: RiskGateInput): RiskGateModel | null {
  if (input.lossLimitState !== "STOPPED") return null;
  const decisions = count(input.decisionCount);
  if (decisions == null || decisions === 0 || count(input.paperOrderCount) !== 0) return null;
  const signals = count(input.buySignalCount);
  const blocked = count(input.buyBlockedCount);
  const lossCount = count(input.consecutiveLossCount);
  const lossMax = count(input.maxConsecutiveLosses);
  const streak = lossCount != null && lossMax != null && lossMax >= 1 && lossMax <= 20 && lossCount >= lossMax ? Object.freeze({ count: lossCount, max: lossMax }) : null;
  const start = count(input.periodStartedAt), stop = count(input.limitReachedAt), now = input.now;
  const day = streak != null && start != null && stop != null && typeof now === "number" && Number.isFinite(now) && start <= stop && stop <= now && now - start <= 86_400_000 ? Object.freeze({ start, stop, now }) : null;
  const fmt = (n: number) => n.toLocaleString("en-US");
  return Object.freeze({
    headline: "새 매수를 멈췄어요",
    detail: blocked != null && blocked > 0 ? `매수 신호 ${fmt(blocked)}번이 위험 검사에서 막혔어요` : `판단 ${fmt(decisions)}번 · 새 주문 0건`,
    blocked,
    signals,
    decisions,
    streak,
    day,
  });
}
