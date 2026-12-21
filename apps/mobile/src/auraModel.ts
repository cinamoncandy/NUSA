/**
 * Background aura (owner 2026-12-21, "배경 빛"). A soft light along the bottom and side edges of the home screen that answers each
 * event once and then fades. Pure model: which event happened, how strong the light is now, which token colour it uses.
 * Presentation only: it reads counters the heartbeat already carries and grants no trading permission.
 */

export type AuraKind = "TICK" | "STOP" | "PASS" | "FILL";

/** Peak level per event kind (mock values): the stronger event keeps its colour. */
export const AURA_PEAK: Readonly<Record<AuraKind, number>> = Object.freeze({ TICK: 0.22, STOP: 0.8, PASS: 0.7, FILL: 1 });
export const AURA_DECAY_MS = 1800;
/** Resting light when nothing is happening: faint white, faint amber while the flow is stopped. */
export const AURA_IDLE = 0.06;
export const AURA_IDLE_STOPPED = 0.1;

export interface AuraCounters {
  readonly lastMarketEventAt: number | null;
  readonly decisionCount: number | null;
  readonly fillCount: number | null;
}

export interface AuraPulse {
  readonly kind: AuraKind;
  readonly at: number;
}

const rose = (a: number | null, b: number | null): boolean => a != null && b != null && b > a;

/**
 * The strongest event between two counter readings, or null. The first reading (prev null) and any reading with a missing counter fire
 * nothing, so opening the screen or a stale heartbeat never flashes. A decision that rises while the flow is stopped is a STOP, otherwise a PASS.
 */
export function detectAuraEvent(prev: AuraCounters | null, next: AuraCounters, stopped: boolean): AuraKind | null {
  if (prev == null) return null;
  if (rose(prev.fillCount, next.fillCount)) return "FILL";
  if (rose(prev.decisionCount, next.decisionCount)) return stopped ? "STOP" : "PASS";
  if (rose(prev.lastMarketEventAt, next.lastMarketEventAt)) return "TICK";
  return null;
}

/** Keep the current pulse unless the new one is stronger or the current one has already faded. */
export function mergeAuraPulse(current: AuraPulse | null, incoming: AuraKind, now: number): AuraPulse {
  if (current == null) return { kind: incoming, at: now };
  const faded = auraPulseLevel(current, now) <= 0.001;
  if (faded || AURA_PEAK[incoming] >= auraPulseLevel(current, now)) return { kind: incoming, at: now };
  return current;
}

/** Pulse level 0..1 at `now`: peak right away, linear fade to zero over AURA_DECAY_MS. */
export function auraPulseLevel(pulse: AuraPulse | null, now: number): number {
  if (pulse == null) return 0;
  const age = now - pulse.at;
  if (!Number.isFinite(age) || age < 0 || age >= AURA_DECAY_MS) return 0;
  return AURA_PEAK[pulse.kind] * (1 - age / AURA_DECAY_MS);
}

/** True while a pulse is still visibly fading (the draw loop runs only then; at rest the aura is static). */
export function auraAnimating(pulse: AuraPulse | null, now: number): boolean {
  return auraPulseLevel(pulse, now) > 0.001;
}

/** "#RRGGBB" token to an rgba() string at `alpha` (0..1). Anything that is not a 6-digit hex is returned fully transparent. */
export function toRgba(token: string, alpha: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(token);
  const a = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 0));
  if (!m) return "rgba(0,0,0,0)";
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.round(a * 1000) / 1000})`;
}

/** Final light for a frame: the pulse colour at its level, or the idle light when the pulse is gone. */
export function auraFrame(pulse: AuraPulse | null, now: number, stopped: boolean, reducedMotion: boolean): { readonly kind: AuraKind | "IDLE"; readonly level: number } {
  const idle = stopped ? AURA_IDLE_STOPPED : AURA_IDLE;
  const level = reducedMotion ? 0 : auraPulseLevel(pulse, now);
  if (pulse == null || level <= idle) return { kind: "IDLE", level: idle };
  return { kind: pulse.kind, level };
}
