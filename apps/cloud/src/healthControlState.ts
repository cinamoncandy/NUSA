/**
 * Read-only control state projection for /health (fixed codes only, no free text). It says whether the dashboard the app reads is under
 * the control veto and why, so a halted-looking app can be told apart: emergency stop, paused, fault or unverifiable control record,
 * or simply no market data on that refresh. It carries no price, order, limit or authority field and can never grant permission.
 */
export const HEALTH_CONTROL_MODES = Object.freeze(["PAPER", "STOPPED", "FAULTED"] as const);
export const HEALTH_CONTROL_REASONS = Object.freeze([
  "NONE", "CONTROL_EMERGENCY_STOP", "CONTROL_PAUSED", "CONTROL_FAULT", "CONTROL_UNVERIFIABLE", "MARKET_DATA_UNAVAILABLE", "OTHER",
] as const);
/**
 * Where the last "control unverifiable" happened, as a fixed code (observation only; it changes no decision). NONE means the control record
 * has verified since the process started, or never failed.
 */
export const CONTROL_UNVERIFIABLE_STAGES = Object.freeze([
  "NONE", "REVISION_READ", "TABLE_QUERY", "TABLES_MISSING", "IN_TRANSACTION", "VERIFY_PERSISTED_STATE", "CONCURRENT_CHANGE",
] as const);
export type ControlUnverifiableStage = (typeof CONTROL_UNVERIFIABLE_STAGES)[number];
export type HealthControlMode = (typeof HEALTH_CONTROL_MODES)[number];
export type HealthControlReason = (typeof HEALTH_CONTROL_REASONS)[number];
export interface HealthControlState {
  readonly mode: HealthControlMode;
  readonly killSwitchActive: boolean;
  readonly reason: HealthControlReason;
  /** Where the control record failed to verify (only meaningful with reason CONTROL_UNVERIFIABLE; NONE otherwise). */
  readonly stage: ControlUnverifiableStage;
}

const CONTROL_HEADLINES: ReadonlySet<string> = new Set(["CONTROL_EMERGENCY_STOP", "CONTROL_PAUSED", "CONTROL_FAULT", "CONTROL_UNVERIFIABLE"]);

/** Maps the controlled dashboard state to fixed codes. Anything it does not recognise reads OTHER, never free text. */
export function healthControlStateOf(state: { readonly mode?: unknown; readonly killSwitchActive?: unknown; readonly headline?: unknown; readonly issues?: unknown } | null | undefined, stage: unknown = "NONE"): HealthControlState | undefined {
  if (state == null || typeof state !== "object") return undefined;
  const mode = (HEALTH_CONTROL_MODES as readonly unknown[]).includes(state.mode) ? (state.mode as HealthControlMode) : undefined;
  if (mode === undefined || typeof state.killSwitchActive !== "boolean") return undefined;
  const headline = typeof state.headline === "string" ? state.headline : "";
  const issues = Array.isArray(state.issues) ? state.issues : [];
  let reason: HealthControlReason;
  if (CONTROL_HEADLINES.has(headline)) reason = headline as HealthControlReason;
  else if (issues.includes("Market data unavailable")) reason = "MARKET_DATA_UNAVAILABLE";
  else reason = state.killSwitchActive || mode !== "PAPER" ? "OTHER" : "NONE";
  const knownStage = (CONTROL_UNVERIFIABLE_STAGES as readonly unknown[]).includes(stage) ? (stage as ControlUnverifiableStage) : "NONE";
  return Object.freeze({ mode, killSwitchActive: state.killSwitchActive, reason, stage: reason === "CONTROL_UNVERIFIABLE" ? knownStage : "NONE" });
}

/** Validates an untrusted value (the health source) back into the same shape; anything else is dropped. */
export function sanitizeHealthControlState(raw: unknown): HealthControlState | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (!(HEALTH_CONTROL_MODES as readonly unknown[]).includes(r.mode) || typeof r.killSwitchActive !== "boolean" || !(HEALTH_CONTROL_REASONS as readonly unknown[]).includes(r.reason)) return undefined;
  const stage = (CONTROL_UNVERIFIABLE_STAGES as readonly unknown[]).includes(r.stage) ? (r.stage as ControlUnverifiableStage) : "NONE";
  return Object.freeze({ mode: r.mode as HealthControlMode, killSwitchActive: r.killSwitchActive, reason: r.reason as HealthControlReason, stage });
}
