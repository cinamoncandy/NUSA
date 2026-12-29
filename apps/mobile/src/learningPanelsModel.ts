/**
 * Display-only model for the "학습" studies timeline. No I/O and no authority. The list mirrors the frozen pre-registrations
 * (docs/research-ledger): dates are the designs' first verdict print times, nothing here is a measurement.
 */
const DAY = 86_400_000;

export interface RegisteredStudy {
  readonly id: string;
  readonly name: string;
  readonly verdictAtMs: number;
  readonly frozen: boolean;
  /** The order-book study id whose result this row may show (server schedule); built-in rows fall back to RESULT_STUDY_ID_BY_ROW. */
  readonly resultStudyId?: string;
}

/**
 * The studies the host serves in the heartbeat (`studySchedule`, display only). The object is untrusted: anything that is not
 * exactly the shape (at most 16 rows, no unknown key, bounded text and time, unique ids) is ignored as a whole and the built-in list
 * is used, so a bad or missing value can only fall back, never invent a study.
 */
export function parseStudySchedule(raw: unknown): ReadonlyArray<RegisteredStudy> | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16) return null;
  const ids = new Set<string>();
  const out: RegisteredStudy[] = [];
  for (const row of raw) {
    if (row == null || typeof row !== "object" || Array.isArray(row)) return null;
    const r = row as Record<string, unknown>;
    if (Object.keys(r).some((k) => !["id", "name", "verdictAtMs", "frozen", "resultStudyId"].includes(k))) return null;
    if (typeof r.id !== "string" || !/^[0-9A-Za-z가-힣~_-]{1,24}$/u.test(r.id) || ids.has(r.id)) return null;
    ids.add(r.id);
    if (typeof r.name !== "string" || r.name.length < 1 || r.name.length > 40 || /[\u0000-\u001f<>]/.test(r.name)) return null;
    if (typeof r.verdictAtMs !== "number" || !Number.isSafeInteger(r.verdictAtMs) || r.verdictAtMs < Date.UTC(2026, 0, 1) || r.verdictAtMs > Date.UTC(2031, 0, 1)) return null;
    if (typeof r.frozen !== "boolean") return null;
    // A row may only name the result of its own study (the registered pair); anything else makes the whole schedule unusable.
    if (r.resultStudyId !== undefined && (typeof r.resultStudyId !== "string" || !Object.prototype.hasOwnProperty.call(RESULT_STUDY_ID_BY_ROW, r.id) || RESULT_STUDY_ID_BY_ROW[r.id] !== r.resultStudyId)) return null;
    out.push(Object.freeze({ id: r.id, name: r.name, verdictAtMs: r.verdictAtMs, frozen: r.frozen, ...(r.resultStudyId === undefined ? {} : { resultStudyId: r.resultStudyId }) }));
  }
  return Object.freeze(out);
}

/** Verdict times are the first print times of the registered designs (UTC). */
export const REGISTERED_STUDIES: ReadonlyArray<RegisteredStudy> = Object.freeze([
  Object.freeze({ id: "호가", name: "호가 연구(ML)", verdictAtMs: Date.parse("2026-10-29T02:00:00Z"), frozen: false }),
  Object.freeze({ id: "호가2", name: "호가 연구 2차(ML)", verdictAtMs: Date.parse("2026-11-18T02:00:00Z"), frozen: true }),
  Object.freeze({ id: "호가3", name: "호가 연구 3차(ML)", verdictAtMs: Date.parse("2026-12-10T02:00:00Z"), frozen: true }),
  Object.freeze({ id: "S2~S4", name: "긴 보유 · 지정가 · 일간 횡단면", verdictAtMs: Date.parse("2026-12-05T02:00:00Z"), frozen: true }),
  Object.freeze({ id: "S5", name: "호가 불균형 15분 신호", verdictAtMs: Date.parse("2026-12-20T02:00:00Z"), frozen: true }),
]);

/**
 * Registered looks that neither the served schedule nor the list above holds. Times are the registered earliest run times
 * (docs/RESEARCH_PREREG_AMENDMENT_2026-11-26_BREADTH_STAGED_LOOKS.md section 2, docs/RESEARCH_PREREG_2026-11-20_SIGNAL_SCREEN_60M_V2.md section 3).
 * Without them the timeline named a 2028 verdict as the next one.
 */
export const UPCOMING_LOOKS: ReadonlyArray<RegisteredStudy> = Object.freeze([
  Object.freeze({ id: "폭필터1", name: "폭 필터 1차 · 탈락만 확인", verdictAtMs: Date.parse("2027-01-05T03:00:00Z"), frozen: true }),
  Object.freeze({ id: "신호선별", name: "신호 선별 2차", verdictAtMs: Date.parse("2027-01-17T00:30:00Z"), frozen: true }),
  Object.freeze({ id: "폭필터3", name: "폭 필터 3차 · 첫 통과 판정", verdictAtMs: Date.parse("2027-03-07T03:00:00Z"), frozen: true }),
]);
/** The served (or built-in) studies plus the looks above; a row the server already sends under the same id is left to the server. */
export function withUpcomingLooks(studies: ReadonlyArray<RegisteredStudy> = REGISTERED_STUDIES): ReadonlyArray<RegisteredStudy> {
  const known = new Set(studies.map((s) => s.id));
  return Object.freeze([...studies, ...UPCOMING_LOOKS.filter((s) => !known.has(s.id))]);
}

export interface StudyRow {
  readonly id: string;
  readonly name: string;
  readonly dateLabel: string;
  readonly status: string;
  readonly tone: "ORDER" | "ATTENTION" | "MUTED";
  readonly next: boolean;
}

/** The registered studies whose result the host Research service reports (server heartbeat `orderBookStudy`); each row matches its own study id exactly. */
const RESULT_STUDY_ID_BY_ROW: Readonly<Record<string, string>> = Object.freeze({ "호가": "ML_ORDERBOOK_60M_20261029", "호가2": "ML_ORDERBOOK_60M_20261111", "호가3": "ML_ORDERBOOK_60M_20261126" });

export interface StudyResultView {
  readonly status: "HOLDOUT_PASS" | "HOLDOUT_FAIL";
  readonly eligible: number;
}

/**
 * Parses the server's `orderBookStudy` object for the study with `studyId`. Anything that is not exactly the versioned shape
 * (wrong version or id, unknown status, non-integer or negative count, non-boolean, extra keys) is treated as absent.
 */
export function parseStudyResult(raw: unknown, studyId: string): StudyResultView | null {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (Object.keys(v).some((k) => !["schemaVersion", "studyId", "status", "eligible", "discoveryPass", "resultFileMtimeMs"].includes(k))) return null;
  if (v.schemaVersion !== 1 || v.studyId !== studyId) return null;
  if (v.status !== "HOLDOUT_PASS" && v.status !== "HOLDOUT_FAIL") return null;
  if (typeof v.discoveryPass !== "boolean") return null;
  if (typeof v.eligible !== "number" || !Number.isSafeInteger(v.eligible) || v.eligible < 0 || v.eligible > 1_000_000) return null;
  if (v.resultFileMtimeMs !== undefined && !(typeof v.resultFileMtimeMs === "number" && Number.isSafeInteger(v.resultFileMtimeMs) && v.resultFileMtimeMs >= 0)) return null;
  return Object.freeze({ status: v.status, eligible: v.eligible });
}

/** The Korean calendar day of a verdict; the year is written when it is not the current one, so a 2028 date never reads as this spring. */
function kstDayLabel(atMs: number, nowMs: number): string {
  const day = (ms: number): string => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
  const label = day(atMs);
  return label.slice(0, 4) === day(nowMs).slice(0, 4) ? label.slice(5) : label;
}

/** `orderBookStudy` is the untrusted server object; pass it as received. Pass/fail is only ever claimed from a valid one. */
export function buildStudyTimeline(nowMs: number, studies: ReadonlyArray<RegisteredStudy> = REGISTERED_STUDIES, orderBookStudy?: unknown): ReadonlyArray<StudyRow> {
  const sorted = [...studies].sort((a, b) => a.verdictAtMs - b.verdictAtMs);
  const nextIndex = sorted.findIndex((s) => s.verdictAtMs > nowMs);
  return Object.freeze(sorted.map((s, i) => {
    const left = Math.ceil((s.verdictAtMs - nowMs) / DAY);
    const dateLabel = kstDayLabel(s.verdictAtMs, nowMs);
    const past = s.verdictAtMs <= nowMs;
    const resultStudyId = s.resultStudyId ?? (Object.prototype.hasOwnProperty.call(RESULT_STUDY_ID_BY_ROW, s.id) ? RESULT_STUDY_ID_BY_ROW[s.id] : undefined);
    const result = past && resultStudyId !== undefined ? parseStudyResult(orderBookStudy, resultStudyId) : null;
    if (past && resultStudyId !== undefined) {
      const markets = result == null ? "" : ` · 대상 시장 ${result.eligible}개`;
      if (result?.status === "HOLDOUT_PASS") return Object.freeze({ id: s.id, name: s.name, dateLabel, status: `합격 · 앞으로 모의로만 검증할 후보예요 (실전 아님)${markets}`, tone: "ORDER" as const, next: i === nextIndex });
      if (result?.status === "HOLDOUT_FAIL") return Object.freeze({ id: s.id, name: s.name, dateLabel, status: `불합격 · 그대로 기록해요${markets}`, tone: "ATTENTION" as const, next: i === nextIndex });
      // True with no connection, with an old snapshot and with a live one: it says what this app has, not what the server did.
      return Object.freeze({ id: s.id, name: s.name, dateLabel, status: "판정 시점이 지났어요 · 결과를 아직 받지 못했어요", tone: "ATTENTION" as const, next: i === nextIndex });
    }
    const status = past ? "판정 시점이 지났어요 · 앱에 아직 결과가 없어요" : `${s.frozen ? "설계 고정됨" : "결과 대기"} · ${left}일 남음`;
    return Object.freeze({ id: s.id, name: s.name, dateLabel, status, tone: past ? "ATTENTION" as const : s.frozen ? "MUTED" as const : "ATTENTION" as const, next: i === nextIndex });
  }));
}
