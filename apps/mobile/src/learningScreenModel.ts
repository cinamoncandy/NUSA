import type { PaperLearningScreenState } from "./paperLearningScreen";
import { knownPaperPerformance, UNKNOWN_VALUE } from "./paperPerformanceKnown";
import { calmDeltaTone, type CalmTone } from "./uiKitModel";

/**
 * "학습" screen model for the calm redesign: one sentence on where the PAPER loop is, the loop as a
 * short track built only from stages the server actually reported, and the measured results.
 * Missing data is "—" or "받지 못함", never zero or success.
 */
export type LoopStepState = "DONE" | "BLOCKED" | "NONE";
export interface LoopStep { readonly label: string; readonly state: LoopStepState }
export interface LearningRow { readonly label: string; readonly value: string; readonly tone: CalmTone }
export interface LearningScreenModel {
  readonly tone: CalmTone;
  readonly headline: string;
  readonly sub: string;
  readonly steps: readonly LoopStep[];
  readonly narrowest: string | null;
  /** The span the PAPER result rows were measured over, from the server's own account events (KST dates); never guessed. */
  readonly periodLabel: string | null;
  readonly rows: readonly LearningRow[];
}

export interface LearningScreenOptions {
  /** The server is healthy and has no order path (COLLECT_ONLY): a PAUSED loop is the designed state there, not a problem. */
  readonly collectOnly?: boolean;
}

const KST_OFFSET_MS = 9 * 3_600_000;
const kstDate = (ms: number): string => new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);

/** First and last account event of the timeline, as KST dates; null when the server reported no account event. */
export function resultPeriodLabel(state: PaperLearningScreenState): string | null {
  // The result rows come from account events (equity, P&L) and fill events (fees, turnover, cycles): the span covers both.
  let first = Infinity;
  let last = -Infinity;
  for (const event of state.timeline) {
    if ((event.account == null && event.fill == null) || !Number.isFinite(event.occurredAt)) continue;
    if (event.occurredAt < first) first = event.occurredAt;
    if (event.occurredAt > last) last = event.occurredAt;
  }
  if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
  const a = kstDate(first);
  const b = kstDate(last);
  return a === b ? `측정 기간 ${a}` : `측정 기간 ${a} ~ ${b}`;
}

const money = (value: number): string => `${value < 0 ? "−" : value > 0 ? "+" : ""}₩${Math.round(Math.abs(value)).toLocaleString("ko-KR")}`;

/** True only when nothing the server or the local fallback reported contains a decision, so "0건" is never said over older decisions. */
function noDecisionSeen(state: PaperLearningScreenState): boolean {
  return state.latestDecision == null && state.dataSource !== "LOCAL_FALLBACK" && state.timeline.every((event) => event.decision == null);
}

export function buildLearningScreen(state: PaperLearningScreenState, options: LearningScreenOptions = {}): LearningScreenModel {
  const connected = state.dataSource !== "NOT_CONFIGURED" && state.dataSource !== "UNAVAILABLE" && state.dataSource !== "PROJECTION_ABSENT";
  const riskBlocked = state.latestRisk?.status === "FAIL";
  const steps: LoopStep[] = [
    { label: "관찰", state: state.latestMarket != null ? "DONE" : "NONE" },
    { label: "신호", state: state.latestSignal != null ? "DONE" : "NONE" },
    { label: "판단", state: state.latestDecision != null ? "DONE" : "NONE" },
    { label: "안전", state: state.latestRisk == null ? "NONE" : riskBlocked ? "BLOCKED" : "DONE" },
    { label: "체결", state: state.latestFill != null ? "DONE" : "NONE" },
    { label: "평가", state: state.latestEvidence?.outcome != null ? "DONE" : "NONE" },
  ];
  // COLLECT_ONLY has no order path, so the loop is paused by design: neutral wording and colour, never an alarm. A halt, an error
  // or a risk block still wins, and missing data is still shown as missing.
  const collectOnlyPause = connected && options.collectOnly === true && state.status === "PAUSED" && !riskBlocked && state.halt == null;
  // Records kept on this phone, or no record at all, say nothing about whether the server is running. A server halt or error still comes first.
  const localOnly = state.dataSource === "LOCAL_FALLBACK", noRecord = state.dataSource === "PROJECTION_EMPTY";
  const tone: CalmTone = !connected ? "ATTENTION" : state.status === "HALTED" || state.status === "ERROR" ? "LOSS" : collectOnlyPause ? "NORMAL" : localOnly || noRecord || state.status === "PAUSED" || riskBlocked ? "ATTENTION" : "NORMAL";
  const headline = !connected ? "Lab 정보를 받지 못했어요"
    : state.status === "HALTED" ? "PAPER 연계가 멈춰 있어요"
    : state.status === "ERROR" ? "PAPER 연계에 오류가 있어요"
    : collectOnlyPause ? "수집 전용이라 판단은 쉬어요"
    : localOnly ? "이 휴대폰의 기록만 보여요"
    : noRecord ? "아직 서버 기록이 없어요"
    : state.status === "PAUSED" ? "PAPER 연계가 잠시 쉬고 있어요"
    : "모의투자 연계가 돌고 있어요";
  const sub = !connected ? "빈 값은 결과가 없다는 뜻이 아니에요"
    : collectOnlyPause ? (noDecisionSeen(state) ? "주문이 꺼져 있어서 판단은 0건이에요 · 연구는 데이터를 모으는 중이에요" : "주문이 꺼져 있어서 지금은 판단하지 않아요 · 연구는 데이터를 모으는 중이에요")
    : state.halt != null ? "멈춘 이유는 아래 자세히 보기에 있어요"
    : localOnly ? "서버의 모의투자 기록을 받지 못했어요. 서버가 돌고 있는지는 여기서 알 수 없어요"
    : noRecord ? "기록이 들어오면 여기에 보여드려요"
    : state.latestEvidence?.outcome == null ? "아직 평가 결론은 없어요" : "최근 평가 결론이 있어요";
  const narrowest = riskBlocked ? `가장 좁아지는 곳: 안전 (${state.latestRisk!.reason})` : null;
  const p = knownPaperPerformance(state);
  const rows: LearningRow[] = connected ? [
    { label: "실현 손익", value: p.realizedPnL == null ? UNKNOWN_VALUE : money(p.realizedPnL), tone: p.realizedPnL == null ? "MUTED" : calmDeltaTone(p.realizedPnL) },
    { label: "수수료", value: p.fees == null ? UNKNOWN_VALUE : `₩${Math.round(p.fees).toLocaleString("ko-KR")}`, tone: "NORMAL" },
    { label: "체결된 사이클", value: p.filledCycles == null || p.completedCycles == null ? UNKNOWN_VALUE : `${p.filledCycles} / ${p.completedCycles}`, tone: "NORMAL" },
    { label: "승률", value: p.winRate == null ? "—" : `${Math.round(p.winRate * 100)}%`, tone: "NORMAL" },
    { label: "최대 낙폭", value: p.maxDrawdown == null ? UNKNOWN_VALUE : `${(p.maxDrawdown * 100).toFixed(1)}%`, tone: p.maxDrawdown != null && p.maxDrawdown > 0 ? "LOSS" : "MUTED" },
  ] : [];
  const periodLabel = connected ? (resultPeriodLabel(state) ?? "측정 기간을 알 수 없어요 · 0은 기록이 없다는 뜻일 수 있어요") : null;
  return Object.freeze({ tone, headline, sub, steps: Object.freeze(steps), narrowest, periodLabel, rows: Object.freeze(rows) });
}

/**
 * Splits a long Korean hero sentence at the space nearest its middle so Android never breaks a word mid-syllable
 * (it wrapped "배우는" as "배우 / 는"). Short text stays on one line. The words are unchanged; only the line split differs.
 */
export function splitHeroLines(text: string): readonly string[] {
  const letters = Array.from(text).filter((ch) => !/\s/.test(ch)).length;
  if (letters <= 6) return Object.freeze([text]);
  const chars = Array.from(text);
  const half = letters / 2;
  let seen = 0;
  let best = -1;
  let bestGap = Number.POSITIVE_INFINITY;
  chars.forEach((ch, i) => {
    if (/\s/.test(ch)) {
      const gap = Math.abs(seen - half);
      if (seen > 0 && seen < letters && gap < bestGap) { best = i; bestGap = gap; }
    } else seen += 1;
  });
  if (best < 0) return Object.freeze([text]);
  return Object.freeze([chars.slice(0, best).join("").trim(), chars.slice(best + 1).join("").trim()].filter((line) => line !== ""));
}

/** The hero type as designed (UI v9): 40 px with -1.5 px tracking, so the statement no longer takes a third of the screen. */
export const HERO_FONT_SIZE = 40;
const HERO_MIN_FONT_SIZE = 30;

/**
 * One font size for every hero line so the widest line fits the given width on one line (a 7-glyph Korean line at the old 54 px is
 * wider than a 390 px phone and used to drop its last syllable onto a line of its own). Never grows above the designed size
 * and never shrinks below 36 px; below that the line may wrap. Widths are estimated: a full-width glyph is 1 em, an ASCII
 * glyph 0.62 em, a space 0.3 em, each with the designed tracking (-2 px at 54 px, scaled).
 */
export function heroFontSize(lines: readonly string[], availableWidth: number): number {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return HERO_FONT_SIZE;
  let widestEm = 0;
  for (const line of lines) {
    let em = 0;
    for (const ch of Array.from(line)) em += (/\s/.test(ch) ? 0.3 : ch.charCodeAt(0) < 0x80 && ch.length === 1 ? 0.62 : 1) - 1.5 / HERO_FONT_SIZE;
    if (em > widestEm) widestEm = em;
  }
  if (widestEm <= 0) return HERO_FONT_SIZE;
  return Math.max(HERO_MIN_FONT_SIZE, Math.min(HERO_FONT_SIZE, Math.floor(availableWidth / widestEm)));
}
