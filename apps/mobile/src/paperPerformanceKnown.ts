import type { PaperLearningPerformance, PaperLearningScreenState } from "./paperLearningScreen";

export const UNKNOWN_VALUE = "알 수 없음";

/** The PAPER result as it may be shown: a value nobody reported is null, never the calculator's starting 0. */
export type KnownPaperPerformance = { readonly [K in keyof PaperLearningPerformance]: PaperLearningPerformance[K] | null };

/**
 * `performance` starts every sum at 0, so with no account event it reads as "손익 0" although nothing was measured. Profit, drawdown
 * and cycle counts are only derived from account events; fees and turnover only from events that were received at all.
 */
export function knownPaperPerformance(state: Pick<PaperLearningScreenState, "performance" | "latestAccount" | "timeline">): KnownPaperPerformance {
  const p = state.performance;
  const account = state.latestAccount != null;
  const events = account || state.timeline.length > 0;
  return Object.freeze({
    realizedPnL: account ? p.realizedPnL : null,
    unrealizedPnL: account ? p.unrealizedPnL : null,
    maxDrawdown: account ? p.maxDrawdown : null,
    completedCycles: account ? p.completedCycles : null,
    filledCycles: account ? p.filledCycles : null,
    winRate: p.winRate,
    expectancy: p.expectancy,
    fees: events ? p.fees : null,
    turnover: events ? p.turnover : null,
  });
}
