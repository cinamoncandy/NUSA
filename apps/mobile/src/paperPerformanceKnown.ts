import type { PaperLearningPerformance, PaperLearningScreenState } from "./paperLearningScreen";

export const UNKNOWN_VALUE = "알 수 없음";

/** The PAPER result as it may be shown: a value nobody reported is null, never the calculator's starting 0. */
export type KnownPaperPerformance = { readonly [K in keyof PaperLearningPerformance]: PaperLearningPerformance[K] | null };

/**
 * `performance` starts every sum at 0, so with no account event it reads as "손익 0" although nothing was measured. Profit, drawdown
 * and cycle counts are only derived from account events; fees and turnover only from fills, so without an account or a
 * fill event (for example only market or decision events) they are unknown too.
 */
export function knownPaperPerformance(state: Pick<PaperLearningScreenState, "performance" | "latestAccount" | "timeline">): KnownPaperPerformance {
  const p = state.performance;
  const account = state.latestAccount != null;
  const trades = account || state.timeline.some((event) => event.fill != null);
  return Object.freeze({
    realizedPnL: account ? p.realizedPnL : null,
    unrealizedPnL: account ? p.unrealizedPnL : null,
    maxDrawdown: account ? p.maxDrawdown : null,
    completedCycles: account ? p.completedCycles : null,
    filledCycles: account ? p.filledCycles : null,
    winRate: p.winRate,
    expectancy: p.expectancy,
    fees: trades ? p.fees : null,
    turnover: trades ? p.turnover : null,
  });
}
