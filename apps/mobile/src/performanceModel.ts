/**
 * More → 성과: plain rows from the PAPER performance the app already derives from server events.
 * Import-free. Rows appear only for a server-sourced projection; anything else is not evidence.
 */
export interface PerformanceInput {
  readonly realizedPnL: number; readonly unrealizedPnL: number; readonly fees: number; readonly turnover: number;
  readonly completedCycles: number; readonly filledCycles: number;
  readonly winRate: number | null; readonly expectancy: number | null; /** A ratio of the peak account value (0.05 = 5%), not an amount in KRW. */ readonly maxDrawdown: number;
}
export interface PerformanceRow { readonly label: string; readonly value: string; readonly tone: "neutral" | "pos" | "neg" }
export type HourDotState = "up" | "down" | "flat" | "empty";
export interface PerformanceScreen { /** 24 hourly dots, oldest first (구체B): an hour with no recorded account value is "empty", never a made-up 0. */ readonly hours: readonly HourDotState[]; readonly available: boolean; readonly headline: string; readonly rows: readonly PerformanceRow[]; /** Daily, weekly and monthly change of the account value; each row is honest about missing history. */ readonly periods: readonly PerformanceRow[]; /** One row per strategy that appears in the server events; empty only when there are no events. */ readonly strategies: readonly PerformanceRow[] }

const won = (v: number) => `${v < 0 ? "−" : v > 0 ? "+" : ""}₩${Math.abs(Math.round(v)).toLocaleString("ko-KR")}`;
const plain = (v: number) => `₩${Math.round(v).toLocaleString("ko-KR")}`;
const tone = (v: number): PerformanceRow["tone"] => (v > 0 ? "pos" : v < 0 ? "neg" : "neutral");

export function buildPerformanceScreen(performance: PerformanceInput, serverSourced: boolean, equity: readonly EquityPoint[] = [], nowMs: number = 0, events: readonly StrategyEventInput[] = []): PerformanceScreen {
  if (!serverSourced) return Object.freeze({ available: false, hours: buildHourDots([], nowMs), headline: "서버 PAPER 기록이 연결되면 성과를 표시합니다.", rows: Object.freeze([]), periods: Object.freeze([]), strategies: Object.freeze([]) });
  const total = performance.realizedPnL + performance.unrealizedPnL;
  // No event carries the account (or no event was given at all): profit, drawdown and cycle counts were never measured, so they are not 0.
  const unmeasured = events.every((event) => event.account == null);
  // Fees and turnover come from fills: without an account or a fill nothing measured them either (same rule as paperPerformanceKnown).
  const noTrades = unmeasured && events.every((event) => event.fill == null);
  const unknown = (label: string): PerformanceRow => ({ label, value: "알 수 없음", tone: "neutral" });
  const rows: PerformanceRow[] = [
    unmeasured ? unknown("총 손익") : { label: "총 손익", value: won(total), tone: tone(total) },
    unmeasured ? unknown("실현 손익") : { label: "실현 손익", value: won(performance.realizedPnL), tone: tone(performance.realizedPnL) },
    unmeasured ? unknown("평가 손익") : { label: "평가 손익", value: won(performance.unrealizedPnL), tone: tone(performance.unrealizedPnL) },
    { label: "승률", value: performance.winRate == null ? "아직 없음" : `${Math.round(performance.winRate * 100)}%`, tone: "neutral" },
    { label: "거래당 기대값", value: performance.expectancy == null ? "아직 없음" : won(performance.expectancy), tone: performance.expectancy == null ? "neutral" : tone(performance.expectancy) },
    unmeasured ? unknown("최대 낙폭") : { label: "최대 낙폭", value: performance.maxDrawdown === 0 ? "없음" : `−${(Math.abs(performance.maxDrawdown) * 100).toFixed(2)}%`, tone: performance.maxDrawdown === 0 ? "neutral" : "neg" },
    noTrades ? unknown("수수료") : { label: "수수료", value: plain(performance.fees), tone: "neutral" },
    noTrades ? unknown("거래 대금") : { label: "거래 대금", value: plain(performance.turnover), tone: "neutral" },
    unmeasured ? unknown("체결 사이클 / 전체") : { label: "체결 사이클 / 전체", value: `${performance.filledCycles.toLocaleString("ko-KR")} / ${performance.completedCycles.toLocaleString("ko-KR")}`, tone: "neutral" },
  ];
  const headline = unmeasured ? "계좌 기록이 아직 없어 성과를 알 수 없습니다." : performance.filledCycles === 0 ? (performance.realizedPnL !== 0 || performance.unrealizedPnL !== 0 ? "아직 체결이 없어 성과를 판단하기 이릅니다. 손익은 계좌 누적 기준이고, 수수료·거래 대금·체결 수는 최근 기록 기준이에요." : "아직 체결이 없어 성과를 판단하기 이릅니다.") : `체결 사이클 ${performance.filledCycles}개 기준 PAPER 성과입니다.`;
  return Object.freeze({ available: true, hours: buildHourDots(recordedEquity(events) ?? equity, nowMs), headline, rows: Object.freeze(rows.map((row) => Object.freeze(row))), periods: buildPeriodPerformance(equity, nowMs), strategies: buildStrategyPerformance(events) });
}

/** Equity points from server PAPER events that carry an account snapshot, oldest first, last 7 days. */
export interface EquityEventInput { readonly occurredAt: number; readonly account?: { readonly equity: number } }
export interface EquityPoint { readonly at: number; readonly equity: number }
export function buildEquitySeries(events: readonly EquityEventInput[], nowMs: number, days = 7): readonly EquityPoint[] {
  const from = nowMs - days * 24 * 60 * 60 * 1000;
  const points = events
    .filter((event) => event.account != null && Number.isFinite(event.account.equity) && event.occurredAt >= from && event.occurredAt <= nowMs)
    .map((event) => ({ at: event.occurredAt, equity: (event.account as { equity: number }).equity }))
    .sort((a, b) => a.at - b.at);
  // One point per distinct equity change keeps the line honest and light.
  const out: EquityPoint[] = [];
  for (const point of points) if (out.length === 0 || out[out.length - 1].equity !== point.equity) out.push(Object.freeze(point));
  return Object.freeze(out);
}

/**
 * Daily, weekly and monthly change of the PAPER account value (equity), from the same server equity points as the chart.
 * A window is shown only when the history reaches back to its start (a point at or before it exists); otherwise the row says
 * how much history there is instead of guessing. This is the account-value change, not a per-strategy figure.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
export const PERIOD_WINDOWS: readonly { readonly label: string; readonly days: number }[] = Object.freeze([
  Object.freeze({ label: "일간", days: 1 }), Object.freeze({ label: "주간", days: 7 }), Object.freeze({ label: "월간", days: 30 }),
]);
export function buildPeriodPerformance(points: readonly EquityPoint[], nowMs: number): readonly PerformanceRow[] {
  const valid = points.filter((point) => Number.isFinite(point.at) && Number.isFinite(point.equity) && point.at <= nowMs).sort((a, b) => a.at - b.at);
  return Object.freeze(PERIOD_WINDOWS.map(({ label, days }) => {
    const name = `${label} (계좌 평가액 변화)`;
    if (!Number.isFinite(nowMs) || nowMs <= 0 || valid.length === 0) return Object.freeze({ label: name, value: "기록 없음", tone: "neutral" as const });
    const start = nowMs - days * DAY_MS;
    let baseline: EquityPoint | null = null;
    for (const point of valid) if (point.at <= start) baseline = point;
    if (baseline == null) {
      const covered = Math.max(0, Math.floor((nowMs - valid[0].at) / DAY_MS));
      return Object.freeze({ label: name, value: covered < 1 ? "기록 1일 미만" : `기록 ${covered}일치만 있어요`, tone: "neutral" as const });
    }
    const delta = valid[valid.length - 1].equity - baseline.equity;
    const pct = baseline.equity > 0 ? ` (${delta >= 0 ? "+" : "−"}${Math.abs((delta / baseline.equity) * 100).toFixed(2)}%)` : "";
    return Object.freeze({ label: name, value: `${won(delta)}${pct}`, tone: tone(delta) });
  }));
}

/**
 * Per-strategy figures from the same server events: realized change between consecutive observed cycles is credited to the
 * strategy of the later cycle, fills and fees come from the fill events. The first observed cycle is only the baseline (its
 * earlier history is not in the events), so it adds no realized change;
 * a strategy with no later cycle reads unknown, not 0. Events without a strategy id are grouped as "미지정".
 */
export interface StrategyEventInput {
  readonly cycleId: string; readonly occurredAt: number; readonly strategyId?: string;
  readonly fill?: { readonly fee: number }; readonly account?: { readonly realizedPnL: number; readonly equity?: number };
}
export function buildStrategyPerformance(events: readonly StrategyEventInput[]): readonly PerformanceRow[] {
  const cycles = new Map<string, { strategy: string | null; fills: number; fees: number; realized: number | null; realizedAt: number }>();
  for (const event of events) {
    if (typeof event.cycleId !== "string" || !Number.isFinite(event.occurredAt)) continue;
    const cycle = cycles.get(event.cycleId) ?? { strategy: null, fills: 0, fees: 0, realized: null, realizedAt: -1 };
    if (cycle.strategy == null && typeof event.strategyId === "string" && event.strategyId.length > 0) cycle.strategy = event.strategyId;
    if (event.fill != null && Number.isFinite(event.fill.fee)) { cycle.fills += 1; cycle.fees += event.fill.fee; }
    if (event.account != null && Number.isFinite(event.account.realizedPnL) && event.occurredAt >= cycle.realizedAt) { cycle.realized = event.account.realizedPnL; cycle.realizedAt = event.occurredAt; }
    cycles.set(event.cycleId, cycle);
  }
  const ordered = [...cycles.values()].filter((cycle) => cycle.realized != null).sort((a, b) => a.realizedAt - b.realizedAt);
  const byStrategy = new Map<string, { cycles: number; fills: number; fees: number; measured: boolean; realized: number | null }>();
  const entry = (name: string) => { const e = byStrategy.get(name) ?? { cycles: 0, fills: 0, fees: 0, measured: false, realized: null }; byStrategy.set(name, e); return e; };
  for (const cycle of cycles.values()) { const e = entry(cycle.strategy ?? "미지정"); e.cycles += 1; e.fills += cycle.fills; e.fees += cycle.fees; e.measured ||= cycle.realized != null || cycle.fills > 0; }
  for (let i = 1; i < ordered.length; i += 1) { const e = entry(ordered[i].strategy ?? "미지정"); e.realized = (e.realized ?? 0) + (ordered[i].realized as number) - (ordered[i - 1].realized as number); }
  return Object.freeze([...byStrategy.entries()].sort((a, b) => b[1].cycles - a[1].cycles || a[0].localeCompare(b[0])).slice(0, 6).map(([name, e]) =>
    Object.freeze({ label: `전략 ${name}`, value: `실현 ${e.realized == null ? "알 수 없음" : won(e.realized)} · ${e.measured ? `체결 ${e.fills.toLocaleString("ko-KR")}회 · 수수료 ${plain(e.fees)}` : "체결·수수료 알 수 없음"}`, tone: e.realized == null ? "neutral" : tone(e.realized) })));
}

const HOUR_MS = 60 * 60 * 1000;
/** Every recorded account value, also the ones that did not change: the equity series leaves those out, and an unchanged hour is not an hour without a record. */
function recordedEquity(events: readonly StrategyEventInput[]): readonly EquityPoint[] | null {
  const points = events.flatMap((event) => (event.account?.equity != null && Number.isFinite(event.account.equity) && Number.isFinite(event.occurredAt) ? [{ at: event.occurredAt, equity: event.account.equity }] : []));
  return points.length === 0 ? null : points.sort((a, b) => a.at - b.at);
}
/** 24 hourly dots ending at nowMs. A dot compares the last recorded account value inside the hour with the previous recorded value; no point in the hour means "empty". */
export function buildHourDots(points: readonly EquityPoint[], nowMs: number): readonly HourDotState[] {
  const out: HourDotState[] = [];
  const start = nowMs - 24 * HOUR_MS;
  let previous: number | null = null;
  for (const point of points) if (point.at < start) previous = point.equity;
  for (let i = 0; i < 24; i += 1) {
    const from = start + i * HOUR_MS;
    const inHour = points.filter((point) => point.at >= from && point.at < from + HOUR_MS);
    if (inHour.length === 0) { out.push("empty"); continue; }
    const last = inHour[inHour.length - 1].equity;
    out.push(previous == null || last === previous ? "flat" : last > previous ? "up" : "down");
    previous = last;
  }
  return Object.freeze(out);
}
