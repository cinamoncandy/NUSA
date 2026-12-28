/**
 * Motion of the big "지금" sphere (owner 2026-12-28). Pure geometry on the sphere's own dots: no random source, no clock, no value of its own.
 *  1. gather: the dots lie on the water under the sphere, lift off turning, and build the sphere from the bottom up. Played when the screen opens;
 *     it says nothing about the market. It turns the way the finished sphere turns and slows into that speed, so there is no stop in between.
 *  2. swell: while market events are recent the surface breathes, a few percent, like a liquid.
 *  3. push: a real market tick dents the surface where it lands and a real fill lifts it, both along the light wave that already exists.
 */
import { REST_YAW, TICK_RING_S, dot, fillWave, type V3 } from "./dotSphereModel";

export const GATHER_S = 1.9;
/** Coming back to the tab within this time does not play it again. */
export const GATHER_GAP_MS = 60_000;
const GATHER_RISE_S = 1.25;
const WATER_Y = -1.12;
const TURN = 2.4;

/** The sphere turns and breathes only this long after the last market event (independent review of #3752: a known decision count is not market activity). */
export const MARKET_RECENT_MS = 60_000;
/** True while the server's last market event is recent, both times from the server so the phone clock plays no part. Unknown is never recent. */
export function marketRecent(lastMarketEventAt: number | null, snapshotAt: number | null): boolean {
  if (lastMarketEventAt == null || snapshotAt == null || !Number.isFinite(lastMarketEventAt) || !Number.isFinite(snapshotAt)) return false;
  return Math.abs(snapshotAt - lastMarketEventAt) <= MARKET_RECENT_MS;
}

export const gathering = (seconds: number | null): boolean => seconds != null && seconds < GATHER_S;
export function gatherDue(lastMs: number | null, nowMs: number): boolean {
  return lastMs == null || !Number.isFinite(lastMs) || nowMs - lastMs >= GATHER_GAP_MS || nowMs < lastMs;
}

/** How far one dot has come, 0 on the water and 1 in place. The lowest dots leave first, the top closes last. */
export function gatherProgress(d: V3, seconds: number): number {
  const delay = (GATHER_S - GATHER_RISE_S) * (d[1] + 1) / 2;
  const u = Math.max(0, Math.min(1, (seconds - delay) / GATHER_RISE_S));
  return u < 0.4 ? 2.5 * u * u : 1 - Math.pow(1 - u, 2) * (0.6 / 0.36);
}
/** Where one dot is on its way from the water to its place on the sphere. */
export function gatherPoint(d: V3, progress: number): V3 {
  if (progress >= 1) return d;
  const far = Math.hypot(d[0], d[2]), angle = Math.atan2(d[2], d[0]) + TURN * (1 - progress);
  const flat = 0.12 + 0.7 * Math.sqrt((d[1] + 1) / 2), radius = flat + (far - flat) * progress;
  return [Math.cos(angle) * radius, WATER_Y + (d[1] - WATER_Y) * progress, Math.sin(angle) * radius];
}
/** The dark ball and its rim appear in the second half, once there is something to hold together. */
export const gatherBody = (seconds: number): number => Math.max(0, Math.min(1, (seconds - GATHER_S * 0.45) / (GATHER_S * 0.55)));

/** Speed of the finished sphere (radians per second). A growing yaw moves the front dots the way the gathering dots come in. */
export const TURN_SPEED = 0.14;
/** The entrance keeps the sphere turning this long (s), so a server answer that comes a moment later finds it moving. */
export const ENTRANCE_S = GATHER_S + 1.5;
/** Time constant (s) of every change between moving and still. */
const EASE_S = 0.7;
const MAX_STEP_S = 0.1;
/** `wake` 0 still to 1 full idle motion, `glow` 0 no live data to 1 live; both only ever ease, and the yaw is summed up, never computed from the clock. */
export interface TurnState { readonly yaw: number; readonly wake: number; readonly glow: number; readonly at: number | null }
export const RESTING: TurnState = Object.freeze({ yaw: REST_YAW, wake: 0, glow: 0, at: null });
/** The turn at `nowMs`. The first call starts in the asked state; later ones ease towards it. A time that did not pass changes nothing,
 * and a gap without frames (at rest, app in the background) counts as one short step: the sphere goes on from where it stood. */
export function turnTo(from: TurnState, nowMs: number, wake: 0 | 1, glow: 0 | 1): TurnState {
  if (from.at == null) return { yaw: from.yaw, wake, glow, at: nowMs };
  const dt = Math.min(MAX_STEP_S, (nowMs - from.at) / 1000);
  if (!(dt > 0)) return from;
  const left = Math.exp(-dt / EASE_S);
  const ease = (value: number, goal: number): number => { const next = goal + (value - goal) * left; return Math.abs(next - goal) < 0.01 ? goal : next; };
  return { yaw: from.yaw + TURN_SPEED * (wake * dt + (from.wake - wake) * EASE_S * (1 - left)), wake: ease(from.wake, wake), glow: ease(from.glow, glow), at: nowMs };
}
/** The yaw a moment after the last step, for something drawn over the sphere between its frames. */
export const yawAt = (turn: TurnState, nowMs: number): number => turn.at == null ? turn.yaw : turn.yaw + TURN_SPEED * turn.wake * Math.max(0, Math.min(MAX_STEP_S, (nowMs - turn.at) / 1000));
/** The breathing, the light band and the hourly relief grow in from the middle of the gathering, 0 to 1 without an edge at either end. */
export function calmAt(seconds: number | null): number {
  if (seconds == null) return 1;
  const u = Math.max(0, Math.min(1, (seconds - GATHER_S * 0.55) / 1.8));
  return u * u * (3 - 2 * u);
}

/** What the sphere shows in one frame, in its own square, so that something else on the screen can mirror it exactly. */
export interface DrawnDot { readonly x: number; readonly y: number; readonly color: string; readonly opacity: number }
export interface DrawnSphere { readonly dots: readonly DrawnDot[]; /** Turn of the bright rim (radians). */ readonly rim: number; readonly body: number; readonly wake: number; readonly glow: number }
/** The newest frame, and who wants to hear about it. */
export interface SphereFeed { current: DrawnSphere | null; listener: (() => void) | null }

export const SWELL = 0.026;
/** Slow uneven breathing of the surface, at most SWELL either way. */
export function swell(d: V3, seconds: number): number {
  return SWELL * 0.5 * (Math.sin(2.1 * d[0] + 1.7 * d[1] + seconds * 0.9) + Math.sin(2.6 * d[2] - 1.4 * d[1] - seconds * 0.7));
}

const angleTo = (d: V3, target: V3): number => Math.acos(Math.max(-1, Math.min(1, dot(d, target))));
export const TICK_DENT = 0.1;
export const TICK_LIFT = 0.045;
/** A market tick `ageS` seconds after it touched: a small dent that springs back, and a low swell running outward. */
export function tickPush(d: V3, target: V3, ageS: number): number {
  if (!(ageS >= 0) || ageS >= TICK_RING_S) return 0;
  const ang = angleTo(d, target), fade = 1 - ageS / TICK_RING_S;
  const dent = -TICK_DENT * Math.exp(-(ang * ang) / 0.035) * Math.exp(-ageS * 3.2) * Math.cos(ageS * 9);
  const ring = TICK_LIFT * Math.exp(-((ang - ageS * 1.5) ** 2) / 0.03) * fade * Math.min(1, ageS / 0.15);
  return dent + ring;
}
export const FILL_LIFT = 0.13;
/** A real fill `burstS` seconds after impact: a stronger swell over the whole sphere. */
export const fillPush = (d: V3, target: V3, burstS: number): number => FILL_LIFT * fillWave(d, target, burstS);
export const pushed = (d: V3, by: number): V3 => (by === 0 ? d : [d[0] * (1 + by), d[1] * (1 + by), d[2] * (1 + by)]);
