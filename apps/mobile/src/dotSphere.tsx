import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, Text, Vibration, View } from "react-native";
import { Canvas, Circle, Group, Path, Points, RadialGradient, Skia, SweepGradient, vec } from "@shopify/react-native-skia";
import { calmPalette, latticePalette, spherePalette } from "./designSystem";
import { FILL_LOCK_S, TICK_DROP_S, TICK_RING_S, REST_YAW, apparentRadius, dot, fibonacciDots, fillAdvanced, fillFor, fillPhase, fillWave, marketTickAdvanced, project, pushFill, pushTick, scanLight, tickFor, tickPhase, twinkle, waveLight, waveTone, type FillFx, type Tick, type V3, sectorOf, type ReliefSectors, DOT_SHADE_OPACITY, DOT_SHADE_STEPS, DOT_SHADE_WIDTH, dotShade, minuteDial, minuteOfHour, shadeStep } from "./dotSphereModel";
import { ENTRANCE_S, RESTING, TURN_SPEED, calmAt, fillPush, gatherBody, gatherDue, gatherPoint, gatherProgress, gathering, pushed, swell, tickPush, turnTo, type DrawnDot, type SphereFeed, type TurnState } from "./sphereMotionModel";

const DOTS = fibonacciDots();

/**
 * The dot sphere of "지금" (구체B, owner-named 2026-12-12). Idle motion (turning, dim twinkle, a thin scan band) runs only while market events
 * are recent and the OS allows motion; it always eases in and out (TurnState), so the sphere never stops short or jumps to another side. Two events, both tied to real server values: a market tick when the last-market-event timestamp
 * advances (a lime dot lands, a ring spreads, nearby dots light), and a fill effect when the PAPER fill count rises (mint, strong).
 * No event, no effect. With `alive` (the big 지금 sphere) the dots also gather from the water when the screen opens, the surface breathes while live,
 * and the two events move the surface itself (sphereMotionModel). Under reduce-motion nothing moves. Presentation only: it reads no data of its own and invents no values.
 */
export function DotSphere({ live, lastMarketEventAt, fillCount = null, relief = null, width, reducedMotion, testID = "now-sphere", epoch, turn, feed, showChip = true, alive = false, idle = true }: {
  readonly live: boolean;
  readonly lastMarketEventAt: number | null;
  readonly fillCount?: number | null;
  /** Hourly counts as heights (구체B, reference image): dots in an hour with decisions rise off the surface in ice, in an hour with orders in pink. Null or flat data lifts nothing. */
  readonly relief?: ReliefSectors | null;
  readonly width: number;
  readonly reducedMotion: boolean | null;
  readonly testID?: string;
  /** Shared starting time (ms), so something drawn over the sphere can turn with it. */
  readonly epoch?: number;
  /** Where the turn is kept, shared with something drawn over the sphere so both show the same side. */
  readonly turn?: { current: TurnState };
  /** Gets every drawn frame, so the screen can mirror the sphere as it is. */
  readonly feed?: SphereFeed;
  /** False where the screen itself says "체결 n건". */
  readonly showChip?: boolean;
  /** The big sphere: gathers when the screen opens, breathes while live, and gives way under a real event. */
  readonly alive?: boolean;
  /** False while no market event is recent: no turning or breathing. A real fill or tick still plays, then the sphere is still again. */
  readonly idle?: boolean;
}) {
  const size = Math.max(0, Math.min(width, 360));
  const moving = reducedMotion === false;
  const animate = moving && live;
  const ambient = animate && idle;
  const ticks = useRef<readonly Tick[]>([]);
  const fills = useRef<readonly FillFx[]>([]);
  const previousMarket = useRef<number | null>(lastMarketEventAt);
  const previousFill = useRef<number | null>(fillCount);
  const startedAt = useRef(epoch ?? Date.now());
  const ownTurn = useRef<TurnState>(RESTING);
  const turning = turn ?? ownTurn;
  const [frame, setFrame] = useState(0);
  const [kick, setKick] = useState(0);
  const [chip, setChip] = useState<number | null>(null);
  // When the dots began to gather (ms); null when there is nothing to play. Until the OS answers about motion for the first time nothing is drawn, so
  // neither the finished sphere nor the dots on the water flash. Later mounts know the last answer: with motion reduced they are finished at once.
  const gatherFrom = useRef<number | null>(null);
  // False on a remount within a minute: gatherFrom is null then, and null draws the finished sphere, so a cut-off entrance never stays on the water.
  const waiting = useRef(alive && !motionReduced && reducedMotion !== true && gatherDue(lastGatherAt, Date.now()));
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (reducedMotion != null) motionReduced = reducedMotion;
    if (!waiting.current || reducedMotion == null) return;
    waiting.current = false;
    if (!moving) { setFrame((n) => n + 1); return; }
    lastGatherAt = Date.now();
    gatherFrom.current = lastGatherAt;
    setKick((n) => n + 1);
  }, [moving, reducedMotion]);
  // A real new market event starts one tick. The first value seen, and a value that did not advance, never does.
  useEffect(() => {
    const advanced = marketTickAdvanced(previousMarket.current, lastMarketEventAt);
    previousMarket.current = lastMarketEventAt;
    if (!advanced || !animate || lastMarketEventAt == null) return;
    ticks.current = pushTick(ticks.current, tickFor(lastMarketEventAt, Date.now()));
    setKick((n) => n + 1);
  }, [lastMarketEventAt, animate]);
  // A real rise of the PAPER fill count starts the fill effect.
  useEffect(() => {
    const rose = fillAdvanced(previousFill.current, fillCount);
    previousFill.current = fillCount;
    // The fill chip (구체B step 6) names a real rise of the fill count for a few seconds, also when motion is reduced.
    if (rose && fillCount != null) setChip(fillCount);
    // One short tap for a real fill, only when the OS allows motion (reduced motion = no haptics).
    if (rose && moving) Vibration.vibrate(FILL_HAPTIC_MS);
    if (!rose || !animate) return;
    fills.current = pushFill(fills.current, fillFor(Date.now()));
    setKick((n) => n + 1);
  }, [fillCount, animate, moving]);
  useEffect(() => {
    if (chip == null) return undefined;
    const timer = setTimeout(() => setChip(null), FILL_CHIP_MS);
    return () => clearTimeout(timer);
  }, [chip]);
  useEffect(() => {
    const entering = (): boolean => moving && gatherFrom.current != null && (Date.now() - gatherFrom.current) / 1000 < ENTRANCE_S;
    // Easing to a stop, or into live colours, also needs its frames; at rest it asks for none.
    const easing = (): boolean => moving && turning.current.at != null && (turning.current.wake !== (ambient ? 1 : 0) || turning.current.glow !== (live ? 1 : 0));
    // Without a recent market event only a real tick or fill asks for frames, and only until it is over.
    const playing = (): boolean => animate && (idle || ticks.current.some((t) => tickPhase(t, Date.now()) != null) || fills.current.some((x) => fillPhase(x, Date.now()) != null));
    // Drawn for this moment at once, so coming back to the app never shows the picture from before.
    setFrame((n) => n + 1);
    if (!active || (!playing() && !entering() && !easing())) return undefined;
    let running = true, handle = 0, last = 0;
    const loop = (ts: number) => {
      if (!running) return;
      if (ts - last >= 33) { last = ts; setFrame((n) => n + 1); }
      // Without live data only the entrance moves; it runs out into the still sphere.
      if (!entering()) gatherFrom.current = null;
      if (playing() || entering() || easing()) handle = requestAnimationFrame(loop);
      else setFrame((n) => n + 1);
    };
    handle = requestAnimationFrame(loop);
    return () => { running = false; cancelAnimationFrame(handle); };
  }, [active, ambient, animate, idle, live, moving, kick, turning]);

  const scene = useMemo(() => {
    const now = Date.now();
    const seconds = (now - startedAt.current) / 1000;
    const cx = size / 2, cy = size / 2, S = size * 0.33, Rs = apparentRadius(S);
    const tickState = ticks.current.map((t) => ({ t, p: tickPhase(t, now) })).filter((x) => x.p != null);
    const fillState = fills.current.map((f) => ({ f, p: fillPhase(f, now) })).filter((x) => x.p != null);
    const unanswered = waiting.current;
    const since = moving && gatherFrom.current != null ? (now - gatherFrom.current) / 1000 : null;
    const entering = gathering(since), body = unanswered ? 0 : entering ? gatherBody(since!) : 1;
    // The entrance itself turns the sphere; after it only recent market events do. Every change eases.
    if (moving && !unanswered) turning.current = turnTo(turning.current, now, ambient || (since != null && since < ENTRANCE_S) ? 1 : 0, live ? 1 : 0);
    const { yaw, wake, glow } = moving ? turning.current : { yaw: REST_YAW, wake: 0, glow: live ? 1 : 0 };
    const calm = calmAt(since), breath = calm * wake;
    const mist: { x: number; y: number }[] = [];
    // Front dots are drawn in DOT_SHADE_STEPS batches, brighter and larger where the light falls (구체B refinement, owner 2026-12-21).
    const groups: { x: number; y: number }[][] = Array.from({ length: DOT_SHADE_STEPS }, () => []);
    const lit: { x: number; y: number; r: number; a: number; c: string }[] = [];
    if (!unanswered) DOTS.forEach((d, i) => {
      const sector = relief == null ? -1 : sectorOf(d);
      const hOrder = relief == null ? 0 : relief.order[sector] ?? 0, hDecision = relief == null ? 0 : relief.decision[sector] ?? 0;
      const rise = Math.max(hOrder, hDecision);
      const g = entering ? gatherProgress(d, since!) : 1;
      if (g < 1) {
        const p = project(pushed(gatherPoint(d, g), g * (0.16 * rise * calm + (alive ? swell(d, seconds) * breath : 0))), yaw, cx, cy, S);
        // On the way every dot is seen; the ones that end up behind the sphere fade as they arrive.
        if (p.z < 0) { if (g < 0.92) mist.push({ x: p.x, y: p.y }); } else if (p.z >= 0) { if (g < 0.35) mist.push({ x: p.x, y: p.y }); else groups[shadeStep(dotShade(p).brightness)]!.push({ x: p.x, y: p.y }); }
        return;
      }
      let by = 0.16 * rise * calm;
      if (alive) by += swell(d, seconds) * breath;
      if (alive && animate) {
        for (const { t, p } of tickState) if (p!.kind === "ring") by += tickPush(d, t.target, p!.t * TICK_RING_S);
        for (const { f, p } of fillState) if (p!.kind === "burst") by += fillPush(d, f.target, p!.t);
      }
      const q = project(pushed(d, by), yaw, cx, cy, S);
      let fw = 0, mw = 0, tone: -1 | 0 | 1 = 0;
      for (const { f, p } of fillState) if (p!.kind === "burst") fw = Math.max(fw, fillWave(d, f.target, p!.t));
      for (const { t, p } of tickState) if (p!.kind === "ring") { const w = waveLight(d, t.target, p!.t * TICK_RING_S); if (w > mw) { mw = w; tone = waveTone(d, t.target, p!.t * TICK_RING_S); } }
      const sc = breath > 0 ? scanLight(q.ry, seconds) : 0;
      if (fw > 0.08) { lit.push({ x: q.x, y: q.y, r: 1.6 * q.k, a: 0.35 + 0.65 * fw, c: latticePalette.fill }); return; }
      if (mw > 0.08) { lit.push({ x: q.x, y: q.y, r: 1.5 * q.k, a: 0.3 + 0.7 * mw, c: tone > 0 ? spherePalette.aqua : tone < 0 ? spherePalette.white : spherePalette.lime }); return; }
      if (q.z < 0) return; // the icon shows the front face only
      const plain = groups[shadeStep(dotShade(q).brightness)]!;
      // While they grow in, the coloured dots lie over the plain ones, so none changes from one frame to the next.
      if (rise > 0 && (i % 3) !== 0) { if (calm < 1) plain.push({ x: q.x, y: q.y }); if (calm > 0) lit.push({ x: q.x, y: q.y, r: (1.1 + 0.9 * rise) * q.k, a: (0.35 + 0.55 * rise) * q.z * calm, c: hOrder >= hDecision ? calmPalette.order : latticePalette.ice }); return; }
      if (sc > 0.25 && q.z > 0) { if (breath < 1) plain.push({ x: q.x, y: q.y }); lit.push({ x: q.x, y: q.y, r: 1.3 * q.k, a: Math.min(0.9, 0.3 + sc * 0.6) * q.z * breath, c: spherePalette.dotFront }); return; }
      plain.push({ x: q.x, y: q.y });
    });
    // Market ticks: only the dropping dot and the nearby dots it lights (the lit list above). The landing circles (ring, echo ring, reticle ticks,
    // arcs and the triangle) were removed on the owner's request (2026-12-23, "구체에 닿아서 생기는 서클 효과는 삭제").
    const drops: { x: number; y: number; a: number }[] = [];
    for (const { t, p } of tickState) {
      if (p!.kind !== "drop") continue;
      const e = p!.t * p!.t, q = project([t.target[0] * (1 + 0.35 * (1 - e)), t.target[1] * (1 + 0.35 * (1 - e)), t.target[2] * (1 + 0.35 * (1 - e))], yaw, cx, cy, S);
      if (q.z >= 0) drops.push({ x: q.x, y: q.y, a: 0.3 + 0.7 * p!.t });
    }
    // Fill effect: lock-on ring and converging dots, flash, three shockwaves, check marker.
    const fx: { x: number; y: number; k: "lock" | "burst"; t: number; k3: number; a: number }[] = [];
    for (const { f, p } of fillState) {
      const q = project(f.target, yaw, cx, cy, S);
      fx.push({ x: q.x, y: q.y, k: p!.kind, t: p!.t, k3: q.k, a: q.z > 0 ? 1 : 0 });
    }
    const flash = fillState.some(({ p }) => p!.kind === "burst" && p!.t < 0.6);
    return { cx, cy, Rs, rimRot: ((yaw - REST_YAW) / TURN_SPEED) * 0.5, wake, glow, groups, lit, drops, fx, flash, seconds, mist, body };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, size, live, moving, animate, idle, relief, alive]);

  useEffect(() => {
    if (feed == null) return;
    const color = spherePalette.dotFront, dots: DrawnDot[] = scene.mist.map((p) => ({ x: p.x, y: p.y, color, opacity: 0.4 }));
    scene.groups.forEach((group, g) => { for (const p of group) dots.push({ x: p.x, y: p.y, color, opacity: DOT_SHADE_OPACITY[g]! }); });
    for (const d of scene.lit) dots.push({ x: d.x, y: d.y, color: d.c, opacity: d.a });
    feed.current = { dots, rim: scene.rimRot, body: scene.body, wake: scene.wake, glow: scene.glow };
    feed.listener?.();
  }, [feed, scene]);

  // The 60 tick minute dial (구체B refinement). Only the minute of the last real market event is lime; with no timestamp nothing is.
  const dial = useMemo(() => {
    const R3 = apparentRadius(size * 0.33) * 1.16, c = size / 2;
    const short = Skia.Path.Make(), long = Skia.Path.Make(), hot: { path: ReturnType<typeof Skia.Path.Make>; hot: number }[] = [];
    for (const t of minuteDial(minuteOfHour(lastMarketEventAt))) {
      const len = t.hot > 0 ? 7 : t.kind === "long" ? 4.5 : 2.5, x0 = c + Math.cos(t.angle) * R3, y0 = c + Math.sin(t.angle) * R3;
      const seg = t.hot > 0 ? Skia.Path.Make() : t.kind === "long" ? long : short;
      seg.moveTo(x0, y0); seg.lineTo(c + Math.cos(t.angle) * (R3 + len), c + Math.sin(t.angle) * (R3 + len));
      if (t.hot > 0) hot.push({ path: seg, hot: t.hot });
    }
    return { short, long, hot };
  }, [size, lastMarketEventAt]);
  // A real fill plays also while no new price arrives, so for those seconds the name says the fill, not that the sphere stands still.
  const label = chip != null ? `점 구체. 방금 체결이 생겼어요. 모두 ${chip.toLocaleString("ko-KR")}건이에요` : live && idle ? "점 구체. 서버 시세가 들어오면 연두 점이 내려앉고, 체결이 생기면 민트빛이 퍼져요" : "점 구체. 새 시세를 확인하지 못해 멈춰 있어요";
  return <View style={{ width: size, height: size, alignSelf: "center" }} testID={testID} accessible accessibilityLabel={label}>
    <Canvas style={{ width: size, height: size }} pointerEvents="none">
      {/* A faint halo behind the big sphere. It only fades in with it and never pulses: a pulse would look like market activity. */}
      {alive ? <Circle cx={scene.cx} cy={scene.cy} r={size / 2} opacity={(0.6 + 0.4 * scene.glow) * scene.body}><RadialGradient c={vec(scene.cx, scene.cy)} r={size / 2} colors={HALO.map(([, a]) => `rgba(140,180,225,${a})`)} positions={HALO.map(([at]) => at)} /></Circle> : null}
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} color="rgba(0,0,0,0.78)" opacity={scene.body} />
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} opacity={scene.body}><RadialGradient c={vec(scene.cx - scene.Rs * 0.28, scene.cy - scene.Rs * 0.32)} r={scene.Rs * 1.25} colors={["rgba(34,46,60,0.55)", "rgba(8,12,18,0)", "rgba(120,160,200,0.10)"]} positions={[0, 0.6, 1]} /></Circle>
      <Path path={dial.short} style="stroke" strokeCap="round" strokeWidth={0.6} color={spherePalette.white} opacity={(0.12 + 0.1 * scene.glow) * scene.body} />
      <Path path={dial.long} style="stroke" strokeCap="round" strokeWidth={0.9} color={spherePalette.white} opacity={(0.2 + 0.22 * scene.glow) * scene.body} />
      {dial.hot.map((h, i) => <Path key={`h${i}`} path={h.path} style="stroke" strokeCap="round" strokeWidth={1.5} color={spherePalette.lime} opacity={h.hot * (0.4 + 0.6 * scene.glow) * scene.body} />)}
      {scene.mist.length === 0 ? null : <Points points={scene.mist} mode="points" style="stroke" strokeCap="round" strokeWidth={1.3} color={spherePalette.dotFront} opacity={0.4} />}
      {scene.groups.map((pts, g) => pts.length === 0 ? null : <Points key={`g${g}`} points={pts} mode="points" style="stroke" strokeCap="round" strokeWidth={DOT_SHADE_WIDTH[g]!} color={spherePalette.dotFront} opacity={DOT_SHADE_OPACITY[g]! * (0.85 + 0.15 * scene.glow) * (1 - 0.12 * scene.wake * (1 - twinkle(g, scene.seconds)))} />)}
      {scene.lit.map((d, i) => <Circle key={`l${i}`} cx={d.x} cy={d.y} r={d.r} color={d.c} opacity={d.a} />)}
      {scene.drops.map((d, i) => <Circle key={`d${i}`} cx={d.x} cy={d.y} r={2.8} color={spherePalette.lime} opacity={d.a} />)}
      {scene.fx.map((f, i) => f.k === "lock"
        ? <Group key={`f${i}`}>
            <Circle cx={f.x} cy={f.y} r={(2.6 - 1.6 * f.t * f.t) * scene.Rs * 0.26 * f.k3 + 6} style="stroke" strokeWidth={1.6} color={latticePalette.fill} opacity={0.35 + 0.65 * f.t} />
          </Group>
        : <Group key={`f${i}`}>
            {f.t < 0.25 ? <Circle cx={f.x} cy={f.y} r={scene.Rs * 0.55} opacity={1 - f.t / 0.25}><RadialGradient c={vec(f.x, f.y)} r={scene.Rs * 0.55} colors={["rgba(255,255,255,0.95)", "rgba(124,227,176,0.6)", "rgba(124,227,176,0)"]} positions={[0, 0.35, 1]} /></Circle> : null}
            {[0, 1, 2].map((k) => { const b = f.t - k * 0.14; if (b <= 0 || b > 1.6) return null; const e = 1 - Math.pow(1 - b / 1.6, 3); return <Circle key={k} cx={f.x} cy={f.y} r={e * scene.Rs * 2.1} style="stroke" strokeWidth={(4 - k * 1.2) * (1 - (0.6 * b) / 1.6)} color={k === 0 ? spherePalette.white : latticePalette.fill} opacity={(1 - b / 1.6) * (k === 0 ? 0.9 : 0.7)} />; })}
            {f.a > 0 && f.t > 0.1 ? <Circle cx={f.x} cy={f.y} r={11 * f.k3} style="stroke" strokeWidth={2} color={latticePalette.fill} opacity={Math.min(1, (f.t - 0.1) / 0.3) * (1 - Math.max(0, (f.t - 5) / 1.5))} /> : null}
          </Group>)}
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} style="stroke" strokeWidth={scene.flash ? 3 : 1} color={scene.flash ? latticePalette.fill : spherePalette.white} opacity={(scene.flash ? 0.85 : 0.2 + 0.1 * scene.glow) * scene.body} />
      <Group origin={vec(scene.cx, scene.cy)} transform={[{ rotate: scene.rimRot }]} opacity={(0.85 + 0.15 * scene.glow) * scene.body}>
        <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} style="stroke" strokeWidth={1.8}><SweepGradient c={vec(scene.cx, scene.cy)} colors={["rgba(255,255,255,0)", "rgba(255,255,255,0.95)", "rgba(255,255,255,0)", "rgba(150,200,255,0)", "rgba(150,200,255,0.5)", "rgba(150,200,255,0)", "rgba(255,255,255,0)"]} positions={[0, 0.05, 0.22, 0.6, 0.67, 0.76, 1]} /></Circle>
      </Group>
    </Canvas>
    {chip == null || !showChip ? null : <View style={styles.chip} pointerEvents="none" testID="now-fill-chip" accessibilityRole="text" accessibilityLabel={`체결 ${chip}건`}>
      <View style={styles.chipDot} /><Text style={styles.chipText}>체결 {chip.toLocaleString("ko-KR")}건</Text>
    </View>}
  </View>;
}

/** When the big sphere last gathered (ms), kept while the app runs so changing tabs does not play it every time. */
let lastGatherAt: number | null = null;
/** The last answer the OS gave about reduced motion, so a new mount does not have to wait for it again. */
let motionReduced = false;

/** The halo from the middle to the edge of the square: [place, strength]. Brightest just behind the rim, gone before the edge. */
export const HALO: readonly (readonly [number, number])[] = [[0, 0.07], [0.6, 0.13], [0.69, 0.19], [0.78, 0.09], [0.88, 0.03], [1, 0]];

/** Length of the fill haptic tap (ms). */
export const FILL_HAPTIC_MS = 30;
/** How long the fill chip stays (ms). */
export const FILL_CHIP_MS = 6500;
const styles = StyleSheet.create({
  chip: { position: "absolute", left: 0, right: 0, bottom: 4, alignSelf: "center", alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8 },
  chipDot: { width: 8, height: 8, borderRadius: 999, backgroundColor: latticePalette.fill },
  chipText: { color: latticePalette.fill, fontSize: 14, fontWeight: "700" },
});

/** Total seconds a market tick stays on screen, and the fill lock-on length; exported so tests and the screen agree on them. */
export const DOT_TICK_TOTAL_S = TICK_DROP_S + TICK_RING_S;
export const DOT_FILL_LOCK_S = FILL_LOCK_S;
