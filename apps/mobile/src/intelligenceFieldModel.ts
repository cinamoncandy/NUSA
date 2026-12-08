/**
 * Maps real NUSA state to the Intelligence Field shown on HOME.
 *
 * The field only ever reflects canonical state: which subsystems are lit, which one needs
 * attention, and the one-line reading. It never invents activity, signals or PnL, and it holds
 * no authority -- it is a projection of values the app already receives.
 */
export type FieldSubsystem = "market" | "axiom" | "paper" | "governance" | "risk";
export type FieldTone = "dim" | "amber" | "blue" | "green" | "red";

export interface IntelligenceFieldInput {
  readonly checking: boolean;
  readonly disconnected: boolean;
  readonly recovering: boolean;
  readonly haltActive: boolean;
  /** Read-only error, non-HEALTHY snapshot or a runtime that is not READY/RUNNING. */
  readonly degraded: boolean;
  /** The server is healthy and has no order path (COLLECT_ONLY): worded as "no orders, collecting", never as a fault. */
  readonly collectOnly?: boolean;
  readonly feedStale: boolean;
  readonly readyForPaperOperations: boolean;
  readonly decisionCount: number | null;
  readonly paperOrderCount: number | null;
  /** Canonical runtime facts shown verbatim when execution is absent; never a guessed cause. */
  readonly pipelineStage?: string | null;
  readonly lastError?: string | null;
  /** Short Korean cause when the server reports HALTED (server fields only; never guessed). */
  readonly haltCause?: string | null;
}

export interface IntelligenceFieldModel {
  readonly phase: "LAUNCH" | "AUTHENTICATION" | "RECOVERING" | "CONNECTED" | "ATTENTION" | "DEGRADED" | "HALTED";
  readonly statusWord: string;
  readonly tone: FieldTone;
  readonly headline: string;
  readonly detail: string;
  readonly lit: readonly FieldSubsystem[];
  readonly focus: FieldSubsystem | null;
  readonly states: Readonly<Partial<Record<FieldSubsystem, string>>>;
  readonly coreLevel: number;
}

const ALL: readonly FieldSubsystem[] = ["governance", "market", "risk", "axiom", "paper"];

const STALE_NOTE = "시세 화면만 지연되었습니다. 서버 판단과는 별개입니다.";

export function buildIntelligenceField(input: IntelligenceFieldInput): IntelligenceFieldModel {
  const model = buildBase(input);
  // The phone's public quote feed is display-only; it says nothing about the server decision feed. It never replaces the
  // headline of a healthy state (that hid real information such as "no executions"); it adds a note and marks the market node.
  if (!input.feedStale || (model.phase !== "CONNECTED" && model.phase !== "ATTENTION")) return model;
  return freeze({ ...model, detail: `${model.detail}\n${STALE_NOTE}`, focus: "market", states: { ...model.states, market: "QUOTE STALE" }, coreLevel: Math.min(model.coreLevel, 0.85) });
}

function buildBase(input: IntelligenceFieldInput): IntelligenceFieldModel {
  if (input.checking) {
    return freeze({ phase: "LAUNCH", statusWord: "STARTING", tone: "dim", headline: "NUSA를 깨우는 중", detail: "로컬 상태를 확인합니다.", lit: [], focus: null, states: {}, coreLevel: 0.25 });
  }
  if (input.disconnected && input.recovering) {
    return freeze({ phase: "RECOVERING", statusWord: "RECOVERING", tone: "amber", headline: "서버 세션 재연결", detail: "기기 인증은 유지됩니다. 조작 없이 자동으로 복구합니다.", lit: ["governance"], focus: null, states: { governance: "VERIFIED", market: "SYNCING" }, coreLevel: 0.55 });
  }
  if (input.disconnected) {
    return freeze({ phase: "AUTHENTICATION", statusWord: "OFFLINE", tone: "amber", headline: "PAPER 서버 연결 필요", detail: "설정에서 서버 연결을 확인해 주세요.", lit: ["governance"], focus: "governance", states: { governance: "REQUIRED" }, coreLevel: 0.35 });
  }
  if (input.haltActive) {
    return freeze({ phase: "HALTED", statusWord: "HALTED", tone: "red", headline: "안전 정지 중", detail: input.haltCause ? `리스크 경계가 새 판단을 멈췄습니다. 원장은 보존됩니다. 사유: ${input.haltCause}` : "리스크 경계가 새 판단을 멈췄습니다. 원장은 보존됩니다.", lit: ALL, focus: "risk", states: { governance: "ONLINE", market: "ONLINE", risk: "HALT", axiom: "PAUSED", paper: "PAUSED" }, coreLevel: 0.7 });
  }
  if (input.collectOnly === true && !input.degraded) {
    return freeze({ phase: "CONNECTED", statusWord: "COLLECT ONLY", tone: "blue", headline: "수집 전용\n주문 꺼짐", detail: "주문 없이 시세와 데이터를 관찰합니다. PAPER 주문은 발생하지 않습니다.", lit: ["governance", "market"], focus: "paper", states: { governance: "ONLINE", market: "ONLINE", paper: "ORDERS OFF" }, coreLevel: 0.8 });
  }
  if (input.degraded) {
    return freeze({ phase: "DEGRADED", statusWord: "DEGRADED", tone: "amber", headline: "PAPER 상태 확인 필요", detail: "서버 상태가 정상으로 확인되지 않았습니다. 아래 안내를 확인해 주세요.", lit: ["governance"], focus: "governance", states: { governance: "DEGRADED" }, coreLevel: 0.5 });
  }
  const deciding = (input.decisionCount ?? 0) > 0;
  const noOrders = input.paperOrderCount === 0;
  if (input.readyForPaperOperations && deciding && noOrders) {
    // External fields are untrusted: only non-empty strings are shown, verbatim.
    const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
    const stage = text(input.pipelineStage);
    // lastError is latched by the runtime until reconnect, so it is shown as a record, not a live warning.
    const error = text(input.lastError);
    const facts = [stage ? `현재 단계: ${stageLabel(stage)}` : null, error ? `마지막 기록 오류: ${error}` : null].filter(Boolean).join(" · ");
    return freeze({ phase: "ATTENTION", statusWord: "ONLINE", tone: "green", headline: "판단은 돌지만\n실행이 없습니다", detail: facts ? `PAPER 주문 0건 · ${facts}` : "판단은 기록되지만 PAPER 주문은 0건입니다. 원인은 PAPER 화면에서 확인하세요.", lit: ALL, focus: "paper", states: { governance: "ONLINE", market: "ONLINE", risk: "MONITORING", axiom: "DECIDING", paper: "NO ORDERS" }, coreLevel: 1 });
  }
  return freeze({ phase: "CONNECTED", statusWord: "ONLINE", tone: "green", headline: "시스템이 정상 작동 중", detail: "모든 서브시스템이 연결됐습니다.", lit: ALL, focus: null, states: { governance: "ONLINE", market: "ONLINE", risk: "MONITORING", axiom: "ONLINE", paper: input.readyForPaperOperations ? "ACTIVE" : "OBSERVING" }, coreLevel: 1 });
}

/** Plain Korean for the two server stage codes we know the meaning of; any other code is shown verbatim (never guessed). */
const KNOWN_STAGE_LABELS: Readonly<Record<string, string>> = Object.freeze({ PAPER_EXECUTION_LOOP: "PAPER 실행 루프", READ_ONLY_DASHBOARD: "읽기 전용 대시보드" });
export function stageLabel(stage: string): string {
  return Object.prototype.hasOwnProperty.call(KNOWN_STAGE_LABELS, stage) ? KNOWN_STAGE_LABELS[stage]! : stage;
}

function freeze(model: IntelligenceFieldModel): IntelligenceFieldModel {
  return Object.freeze({ ...model, lit: Object.freeze([...model.lit]), states: Object.freeze({ ...model.states }) });
}

/**
 * Physical pose of the particle field for a phase. `spread` scales the nebula around the core
 * (HALTED collapses inward), `presence` fades it. Unverified phases scatter and fade so an
 * uncertain state never looks like a healthy one.
 */
export interface FieldPose { readonly spread: number; readonly presence: number }

export function fieldPose(phase: IntelligenceFieldModel["phase"]): FieldPose {
  switch (phase) {
    case "HALTED": return Object.freeze({ spread: 0.3, presence: 1 });
    case "LAUNCH":
    case "AUTHENTICATION":
    case "DEGRADED": return Object.freeze({ spread: 1.12, presence: 0.45 });
    case "RECOVERING": return Object.freeze({ spread: 0.85, presence: 0.7 });
    default: return Object.freeze({ spread: 1, presence: 1 });
  }
}

/**
 * Evidence row under the HOME headline, in the same grammar as the tab headers. Values are the
 * canonical counters verbatim; an unknown value is an em dash, never a guessed zero.
 */
export function buildHomeFieldFacts(input: IntelligenceFieldInput): readonly { readonly label: string; readonly value: string }[] {
  const count = (value: number | null) => (value != null && Number.isFinite(value) ? Math.max(0, Math.trunc(value)).toLocaleString("en-US") : "—");
  const stage = typeof input.pipelineStage === "string" && input.pipelineStage.trim() !== "" ? input.pipelineStage.trim().replace(/_/g, " ") : "—";
  return Object.freeze([
    Object.freeze({ label: "DECISIONS", value: count(input.decisionCount) }),
    Object.freeze({ label: "PAPER ORDERS", value: count(input.paperOrderCount) }),
    Object.freeze({ label: "STAGE", value: stage }),
  ]);
}
