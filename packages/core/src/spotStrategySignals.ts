/**
 * The registered spot rules that hold whole coins for a day or longer, as signals an order planner can read: RET48, the market-breadth filter and the three
 * ranking rules. Each answers for completed closes only, sends nothing and knows nothing of cash, limits or other strategies.
 *
 * NONE OF THEM HAS PASSED A STUDY. The rules are those of the registrations, compared in tests with the scripts that will score them, and nothing is added: no
 * stop, no filter, no other number. Without a stop the planner allows no buy.
 *
 * Their registrations forbid anyone to compute a signal on the prices being judged before the date of the decision. So each function refuses a time inside
 * that span; it cannot be switched off.
 */
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** closes by the time they were made: the full hour for hourly ones, 00:00 UTC of the candle's own day for daily ones, as in the studies. */
export type Closes = ReadonlyMap<number, number>;
export type RuleSignal =
  | { readonly action: "BUY"; readonly signalAtMs: number; readonly entryFromMs: number; readonly stop: null; readonly holdUntilMs: number }
  | { readonly action: "TARGET"; readonly signalAtMs: number; readonly targetRaw: bigint }
  | { readonly action: "HOLD" | "WAIT"; readonly signalAtMs: number };

const good = (price: number | undefined): price is number => price !== undefined && Number.isFinite(price) && price > 0;
function refuse(nowMs: number, fromMs: number, untilMs: number, rule: string): void {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error("SPOT_RULE_TIME_INVALID");
  if (nowMs >= fromMs && nowMs < untilMs) throw new Error(`SPOT_RULE_BLIND_UNTIL_ITS_DECISION:${rule}:${new Date(untilMs).toISOString()}`);
}

/** docs/RESEARCH_PREREG_2026-11-24_FORWARD_CONFIRMATION_RET48_H24.md. Every Q90 signal is a Q80 signal too: two readings of one rule, not two strategies. */
export const RET48_RULE = Object.freeze({ lookbackHours: 48, holdHours: 24, minReturn: Object.freeze({ Q90: 0.06434783, Q80: 0.03293838 }), blindFromMs: Date.UTC(2026, 11, 11), decidedAtMs: Date.UTC(2028, 2, 31) });

/** Decided at a full hour, bought from the next one on, sold 24 hours after that. */
export function ret48Signal(closes: Closes, nowMs: number, reading: "Q90" | "Q80"): RuleSignal {
  refuse(nowMs, RET48_RULE.blindFromMs, RET48_RULE.decidedAtMs, "RET48");
  const signalAtMs = Math.floor(nowMs / HOUR) * HOUR - HOUR, last = closes.get(signalAtMs), first = closes.get(signalAtMs - RET48_RULE.lookbackHours * HOUR);
  if (!good(last) || !good(first)) return Object.freeze({ action: "WAIT", signalAtMs });
  if (last / first - 1 < RET48_RULE.minReturn[reading]) return Object.freeze({ action: "HOLD", signalAtMs });
  return Object.freeze({ action: "BUY", signalAtMs, entryFromMs: signalAtMs + HOUR, stop: null, holdUntilMs: signalAtMs + (1 + RET48_RULE.holdHours) * HOUR });
}

export interface DailyRuleInput {
  readonly markets: readonly string[];
  readonly closes: ReadonlyMap<string, Closes>;
  /** The last day for which the caller is sure to have every candle there is. Otherwise a failed download would look like a market without trades. */
  readonly completeThroughDayMs: number;
  readonly nowMs: number;
  readonly capitalRaw: bigint;
}
const lastDay = (nowMs: number): number => Math.floor(nowMs / DAY) * DAY - DAY;
const everyMarket = (markets: readonly string[], signal: (market: string) => RuleSignal): ReadonlyMap<string, RuleSignal> => new Map(markets.map((market) => [market, Object.freeze(signal(market))]));
/** The same amount for every chosen market and nothing for the others. */
const equalParts = (input: DailyRuleInput, chosen: ReadonlySet<string>, signalAtMs: number): ReadonlyMap<string, RuleSignal> =>
  everyMarket(input.markets, (market) => ({ action: "TARGET", signalAtMs, targetRaw: chosen.has(market) ? input.capitalRaw / BigInt(chosen.size) : 0n }));
function checkDaily({ markets, capitalRaw }: DailyRuleInput): void {
  if (new Set(markets).size !== markets.length || typeof capitalRaw !== "bigint" || capitalRaw < 0n) throw new Error("SPOT_RULE_INPUT_INVALID");
}

/** docs/RESEARCH_PREREG_BREADTH_FILTER_2026-11-25.md. It was written for its own basket of 56 markets. Whether it helps another strategy has never been tested. */
export const BREADTH_RULE = Object.freeze({ averageDays: 50, historyDays: 90, minMarkets: 10, minShare: 0.5, blindFromMs: Date.UTC(2026, 11, 5), decidedAtMs: Date.UTC(2027, 5, 7, 3) });

/** `dropped`: markets that had no candle on a day they were held; the registration leaves them out from then on, and the caller keeps the list. */
export function breadthSignals(input: DailyRuleInput, dropped: ReadonlySet<string>): ReadonlyMap<string, RuleSignal> {
  refuse(input.nowMs, BREADTH_RULE.blindFromMs, BREADTH_RULE.decidedAtMs, "BREADTH"); checkDaily(input);
  const day = lastDay(input.nowMs), signalAtMs = day + DAY;
  if (input.completeThroughDayMs !== day) return everyMarket(input.markets, () => ({ action: "WAIT", signalAtMs }));
  const eligible: { readonly market: string; readonly above: boolean }[] = [];
  for (const market of input.markets) {
    const closes = input.closes.get(market); if (dropped.has(market) || closes === undefined) continue;
    let history = 0; for (const at of closes.keys()) if (at <= day) history += 1;
    let sum = 0, complete = history >= BREADTH_RULE.historyDays;
    // From the oldest day on, as the study adds them up: another order can round to another average.
    for (let k = BREADTH_RULE.averageDays - 1; complete && k >= 0; k -= 1) { const close = closes.get(day - k * DAY); if (good(close)) sum += close; else complete = false; }
    if (complete) eligible.push({ market, above: closes.get(day)! > sum / BREADTH_RULE.averageDays });
  }
  const invested = eligible.length >= BREADTH_RULE.minMarkets && eligible.filter((m) => m.above).length / eligible.length >= BREADTH_RULE.minShare;
  return equalParts(input, new Set(invested ? eligible.map((m) => m.market) : []), signalAtMs);
}

/** docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md: the best third by the signal, in equal parts, chosen again every `holdDays`. Its recorder stopped without a row. */
export const RANKING_RULES = Object.freeze({
  LOW_VOLATILITY_20D: Object.freeze({ holdDays: 20 }), REVERSAL_28D: Object.freeze({ holdDays: 20 }), REVERSAL_1D: Object.freeze({ holdDays: 5 }),
});
export type RankingRule = keyof typeof RANKING_RULES;
const RANKING_MIN_MARKETS = 20;

function rankingValue(rule: RankingRule, closes: Closes, day: number): number | null {
  const now = closes.get(day); if (!good(now)) return null;
  if (rule !== "LOW_VOLATILITY_20D") { const before = closes.get(day - (rule === "REVERSAL_28D" ? 28 : 1) * DAY); return good(before) ? -(now / before - 1) : null; }
  const moves: number[] = [];
  for (let k = 0; k < 20; k += 1) { const a = closes.get(day - k * DAY), b = closes.get(day - (k + 1) * DAY); if (!good(a) || !good(b)) return null; moves.push(Math.log(a / b)); }
  const mean = moves.reduce((x, y) => x + y, 0) / moves.length;
  return -Math.sqrt(moves.reduce((x, y) => x + (y - mean) ** 2, 0) / (moves.length - 1));
}

/**
 * `chosenDayMs`: the day of the last choice, null before the first. The caller keeps the returned one. On every other day nothing is changed; with too few
 * markets the old choice stays and it is asked again the next day, both as registered.
 */
export function rankingSignals(rule: RankingRule, input: DailyRuleInput, chosenDayMs: number | null): { readonly signals: ReadonlyMap<string, RuleSignal>; readonly chosenDayMs: number | null } {
  // The same 56 markets as the breadth study, whose prices nobody may read before its decision.
  refuse(input.nowMs, BREADTH_RULE.blindFromMs, BREADTH_RULE.decidedAtMs, rule); checkDaily(input);
  const day = lastDay(input.nowMs), signalAtMs = day + DAY, keep = (action: "HOLD" | "WAIT") => Object.freeze({ signals: everyMarket(input.markets, () => ({ action, signalAtMs })), chosenDayMs });
  if (chosenDayMs !== null && (!Number.isSafeInteger(chosenDayMs) || chosenDayMs % DAY !== 0 || chosenDayMs > day)) throw new Error("SPOT_RULE_INPUT_INVALID");
  if (chosenDayMs !== null && chosenDayMs !== day && day - chosenDayMs < RANKING_RULES[rule].holdDays * DAY) return keep("HOLD");
  if (input.completeThroughDayMs !== day) return keep("WAIT");
  const scored: { readonly market: string; readonly value: number }[] = [];
  for (const market of input.markets) { const closes = input.closes.get(market), value = closes === undefined ? null : rankingValue(rule, closes, day); if (value !== null && Number.isFinite(value)) scored.push({ market, value }); }
  if (scored.length < RANKING_MIN_MARKETS) return keep("HOLD");
  scored.sort((a, b) => b.value - a.value || (a.market < b.market ? -1 : 1));
  return Object.freeze({ signals: equalParts(input, new Set(scored.slice(0, Math.round(scored.length / 3)).map((s) => s.market)), signalAtMs), chosenDayMs: day });
}
