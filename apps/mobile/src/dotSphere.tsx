import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, Text, Vibration, View } from "react-native";
import { Canvas, Circle, Group, Path, Points, RadialGradient, Skia, SweepGradient, vec } from "@shopify/react-native-skia";
import { calmPalette, latticePalette, spherePalette } from "./designSystem";
import { FILL_LOCK_S, TICK_DROP_S, TICK_RING_S, apparentRadius, cross, dot, dotYaw, fibonacciDots, fillAdvanced, fillFor, fillPhase, fillWave, marketTickAdvanced, norm, project, pushFill, pushTick, scanLight, tickFor, tickPhase, twinkle, waveLight, waveTone, type FillFx, type Tick, type V3, DOT_DUST, DOT_LATITUDES, parallelPoints, sectorOf, type ReliefSectors, DOT_SHADE_OPACITY, DOT_SHADE_STEPS, DOT_SHADE_WIDTH, dotShade, minuteDial, minuteOfHour, shadeStep } from "./dotSphereModel";

const DOTS = fibonacciDots();

/**
 * The dot sphere of "지금" (구체B, owner-named 2026-12-12). Idle motion (turning, dim twinkle, a thin scan band) runs only while live data is
 * present and the OS allows motion. Two events, both tied to real server values: a market tick when the last-market-event timestamp
 * advances (a lime dot lands, a ring spreads, nearby dots light), and a fill effect when the PAPER fill count rises (mint, strong).
 * No event, no effect. Under reduce-motion nothing moves. Presentation only: it reads no data of its own and invents no values.
 */
export function DotSphere({ live, lastMarketEventAt, fillCount = null, relief = null, width, reducedMotion, testID = "now-sphere" }: {
  readonly live: boolean;
  readonly lastMarketEventAt: number | null;
  readonly fillCount?: number | null;
  /** Hourly counts as heights (구체B, reference image): dots in an hour with decisions rise off the surface in ice, in an hour with orders in pink. Null or flat data lifts nothing. */
  readonly relief?: ReliefSectors | null;
  readonly width: number;
  readonly reducedMotion: boolean | null;
  readonly testID?: string;
}) {
  const size = Math.max(0, Math.min(width, 360));
  const moving = reducedMotion === false;
  const animate = moving && live;
  const ticks = useRef<readonly Tick[]>([]);
  const fills = useRef<readonly FillFx[]>([]);
  const previousMarket = useRef<number | null>(lastMarketEventAt);
  const previousFill = useRef<number | null>(fillCount);
  const startedAt = useRef(Date.now());
  const [frame, setFrame] = useState(0);
  const [kick, setKick] = useState(0);
  const [chip, setChip] = useState<number | null>(null);
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => sub.remove();
  }, []);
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
    if (!active || !animate) { setFrame((n) => n + 1); return undefined; }
    let alive = true, handle = 0, last = 0;
    const loop = (ts: number) => {
      if (!alive) return;
      if (ts - last >= 33) { last = ts; setFrame((n) => n + 1); }
      handle = requestAnimationFrame(loop);
    };
    handle = requestAnimationFrame(loop);
    return () => { alive = false; cancelAnimationFrame(handle); };
  }, [active, animate, kick]);

  const scene = useMemo(() => {
    const now = Date.now();
    const seconds = (now - startedAt.current) / 1000;
    const yaw = dotYaw(seconds, live, moving);
    const cx = size / 2, cy = size / 2, S = size * 0.33, Rs = apparentRadius(S);
    const tickState = ticks.current.map((t) => ({ t, p: tickPhase(t, now) })).filter((x) => x.p != null);
    const fillState = fills.current.map((f) => ({ f, p: fillPhase(f, now) })).filter((x) => x.p != null);
    const back: { x: number; y: number }[] = [];
    // Front dots are drawn in DOT_SHADE_STEPS batches, brighter and larger where the light falls (구체B refinement, owner 2026-12-21).
    const groups: { x: number; y: number }[][] = Array.from({ length: DOT_SHADE_STEPS }, () => []);
    const lit: { x: number; y: number; r: number; a: number; c: string }[] = [];
    DOTS.forEach((d, i) => {
      const sector = relief == null ? -1 : sectorOf(d);
      const hOrder = relief == null ? 0 : relief.order[sector] ?? 0, hDecision = relief == null ? 0 : relief.decision[sector] ?? 0;
      const rise = Math.max(hOrder, hDecision);
      const q = project(rise > 0 ? [d[0] * (1 + 0.16 * rise), d[1] * (1 + 0.16 * rise), d[2] * (1 + 0.16 * rise)] : d, yaw, cx, cy, S);
      let fw = 0, mw = 0, tone: -1 | 0 | 1 = 0;
      for (const { f, p } of fillState) if (p!.kind === "burst") fw = Math.max(fw, fillWave(d, f.target, p!.t));
      for (const { t, p } of tickState) if (p!.kind === "ring") { const w = waveLight(d, t.target, p!.t * TICK_RING_S); if (w > mw) { mw = w; tone = waveTone(d, t.target, p!.t * TICK_RING_S); } }
      const sc = animate ? scanLight(q.ry, seconds) : 0;
      if (fw > 0.08) { lit.push({ x: q.x, y: q.y, r: 1.6 * q.k, a: 0.35 + 0.65 * fw, c: latticePalette.fill }); return; }
      if (mw > 0.08) { lit.push({ x: q.x, y: q.y, r: 1.5 * q.k, a: 0.3 + 0.7 * mw, c: tone > 0 ? spherePalette.aqua : tone < 0 ? spherePalette.white : spherePalette.lime }); return; }
      if (q.z < 0) { back.push({ x: q.x, y: q.y }); return; }
      if (rise > 0 && (i % 3) !== 0) { lit.push({ x: q.x, y: q.y, r: (1.1 + 0.9 * rise) * q.k, a: (0.35 + 0.55 * rise) * q.z, c: hOrder >= hDecision ? calmPalette.order : latticePalette.ice }); return; }
      if (sc > 0.25 && q.z > 0) { lit.push({ x: q.x, y: q.y, r: 1.3 * q.k, a: Math.min(0.9, 0.3 + sc * 0.6) * q.z, c: spherePalette.dotFront }); return; }
      groups[shadeStep(dotShade(q).brightness)]!.push({ x: q.x, y: q.y });
    });
    // Market ticks: the dropping dot, the landing ring (sweep gradient), echo ring, reticle ticks and the variant's extra.
    const drops: { x: number; y: number; a: number }[] = [];
    const rings: { x: number; y: number; r: number; fade: number; rot: number; r2: number | null }[] = [];
    const reticles = Skia.Path.Make(), arcs = Skia.Path.Make(), triad = Skia.Path.Make();
    const triadDots: { x: number; y: number; a: number }[] = [];
    for (const { t, p } of tickState) {
      if (p!.kind === "drop") {
        const e = p!.t * p!.t, q = project([t.target[0] * (1 + 0.35 * (1 - e)), t.target[1] * (1 + 0.35 * (1 - e)), t.target[2] * (1 + 0.35 * (1 - e))], yaw, cx, cy, S);
        if (q.z >= 0) drops.push({ x: q.x, y: q.y, a: 0.3 + 0.7 * p!.t });
        continue;
      }
      const age = p!.t * TICK_RING_S, q = project(t.target, yaw, cx, cy, S);
      if (q.z <= 0) continue;
      const e = 1 - Math.pow(1 - Math.min(1, age / 1.2), 3), fade = Math.max(0, 1 - age / TICK_RING_S), r = (4 + 24 * e) * q.k, rot = age * 2.2;
      const e2 = Math.max(0, age - 0.18) / 1.2;
      rings.push({ x: q.x, y: q.y, r, fade, rot, r2: t.kind === 3 || e2 > 0 ? (4 + 40 * (1 - Math.pow(1 - Math.min(1, e2), 3))) * q.k : null });
      for (let k = 0; k < 4; k += 1) { const a = rot + (k * Math.PI) / 2; reticles.moveTo(q.x + Math.cos(a) * (r + 3), q.y + Math.sin(a) * (r + 3)); reticles.lineTo(q.x + Math.cos(a) * (r + 7), q.y + Math.sin(a) * (r + 7)); }
      if (t.kind === 1) {
        const axis = norm(cross(t.target, t.dir)), w = cross(axis, t.target), len = Math.min(1, age / 0.7) * Math.PI * 1.2;
        let on = false;
        for (let k = 0; k <= 48; k += 1) {
          const th = (k / 48) * len, v: V3 = [t.target[0] * Math.cos(th) + w[0] * Math.sin(th), t.target[1] * Math.cos(th) + w[1] * Math.sin(th), t.target[2] * Math.cos(th) + w[2] * Math.sin(th)];
          const pq = project(v, yaw, cx, cy, S);
          if (pq.z < 0) { on = false; continue; }
          if (on) arcs.lineTo(pq.x, pq.y); else arcs.moveTo(pq.x, pq.y);
          on = true;
        }
      } else if (t.kind === 2) {
        const near = DOTS.filter((d) => { const c = dot(d, t.target); return c > 0.93 && c < 0.995; }).slice(0, 3).map((d) => project(d, yaw, cx, cy, S)).filter((pq) => pq.z > 0);
        if (near.length === 3) {
          const a = Math.min(1, age / 0.3) * (1 - Math.max(0, (age - 1.2) / 0.3));
          near.forEach((pq, i) => { if (i === 0) triad.moveTo(pq.x, pq.y); else triad.lineTo(pq.x, pq.y); triadDots.push({ x: pq.x, y: pq.y, a }); });
          triad.close();
        }
      }
    }
    // Fill effect: lock-on ring and converging dots, flash, three shockwaves, check marker.
    const fx: { x: number; y: number; k: "lock" | "burst"; t: number; k3: number; a: number }[] = [];
    for (const { f, p } of fillState) {
      const q = project(f.target, yaw, cx, cy, S);
      fx.push({ x: q.x, y: q.y, k: p!.kind, t: p!.t, k3: q.k, a: q.z > 0 ? 1 : 0 });
    }
    const flash = fillState.some(({ p }) => p!.kind === "burst" && p!.t < 0.6);
    // Quiet detail (구체B mock): five faint parallels on the front face and a little dust on a loose shell turning the other way.
    const parallels = Skia.Path.Make();
    for (const lat of DOT_LATITUDES) {
      let on = false;
      for (const v of parallelPoints(lat)) {
        const pq = project(v, yaw, cx, cy, S);
        if (pq.z < 0) { on = false; continue; }
        if (on) parallels.lineTo(pq.x, pq.y); else parallels.moveTo(pq.x, pq.y);
        on = true;
      }
    }
    const dust = DOT_DUST.map((v) => project(v, -yaw * 0.6, cx, cy, S)).filter((pq) => pq.z > -0.2).map((pq) => ({ x: pq.x, y: pq.y }));
    return { cx, cy, Rs, rimRot: animate ? seconds * 0.5 : 0, back, groups, lit, drops, rings, reticles, arcs, triad, triadDots, fx, flash, seconds, parallels, dust };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, size, live, moving, animate, relief]);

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
  const label = live ? "점 구체. 서버 시세가 들어오면 연두 점이 내려앉고, 체결이 생기면 민트빛이 퍼져요" : "점 구체. 서버 신호를 받지 못해 멈춰 있어요";
  return <View style={{ width: size, height: size, alignSelf: "center" }} testID={testID} accessible accessibilityLabel={label}>
    <Canvas style={{ width: size, height: size }} pointerEvents="none">
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} color="rgba(0,0,0,0.78)" />
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs}><RadialGradient c={vec(scene.cx - scene.Rs * 0.28, scene.cy - scene.Rs * 0.32)} r={scene.Rs * 1.25} colors={["rgba(34,46,60,0.55)", "rgba(8,12,18,0)", "rgba(120,160,200,0.10)"]} positions={[0, 0.6, 1]} /></Circle>
      <Path path={dial.short} style="stroke" strokeCap="round" strokeWidth={0.6} color={spherePalette.white} opacity={live ? 0.22 : 0.12} />
      <Path path={dial.long} style="stroke" strokeCap="round" strokeWidth={0.9} color={spherePalette.white} opacity={live ? 0.42 : 0.2} />
      {dial.hot.map((h, i) => <Path key={`h${i}`} path={h.path} style="stroke" strokeCap="round" strokeWidth={1.5} color={spherePalette.lime} opacity={h.hot * (live ? 1 : 0.4)} />)}
      {scene.dust.length > 0 ? <Points points={scene.dust} mode="points" style="stroke" strokeCap="round" strokeWidth={1.4} color={spherePalette.dotFront} opacity={0.22} /> : null}
      <Path path={scene.parallels} style="stroke" strokeWidth={0.6} color={spherePalette.white} opacity={0.07} />
      {scene.back.length > 0 ? <Points points={scene.back} mode="points" style="stroke" strokeCap="round" strokeWidth={1.1} color={spherePalette.dotFront} opacity={0.1} /> : null}
      {scene.groups.map((pts, g) => pts.length === 0 ? null : <Points key={`g${g}`} points={pts} mode="points" style="stroke" strokeCap="round" strokeWidth={DOT_SHADE_WIDTH[g]!} color={spherePalette.dotFront} opacity={(live ? DOT_SHADE_OPACITY[g]! * (animate ? 0.88 + 0.12 * twinkle(g, scene.seconds) : 1) : DOT_SHADE_OPACITY[g]! * 0.4)} />)}
      {scene.lit.map((d, i) => <Circle key={`l${i}`} cx={d.x} cy={d.y} r={d.r} color={d.c} opacity={d.a} />)}
      {scene.triad.isEmpty() ? null : <Path path={scene.triad} style="stroke" strokeWidth={1} color={spherePalette.lime} opacity={0.7} />}
      {scene.triadDots.map((d, i) => <Circle key={`t${i}`} cx={d.x} cy={d.y} r={2.2} color={spherePalette.lime} opacity={d.a} />)}
      {scene.arcs.isEmpty() ? null : <Path path={scene.arcs} style="stroke" strokeWidth={1} color={spherePalette.white} opacity={0.5} />}
      {scene.rings.map((r, i) => <Group key={`r${i}`} opacity={r.fade}>
        <Circle cx={r.x} cy={r.y} r={r.r} opacity={0.25}><RadialGradient c={vec(r.x, r.y)} r={r.r} colors={["rgba(196,245,74,0.9)", "rgba(196,245,74,0)"]} /></Circle>
        <Circle cx={r.x} cy={r.y} r={r.r + 1.6} style="stroke" strokeWidth={1} color={spherePalette.aqua} opacity={0.45} />
        <Circle cx={r.x} cy={r.y} r={Math.max(1, r.r - 1.6)} style="stroke" strokeWidth={1} color={spherePalette.lime} opacity={0.35} />
        <Group origin={vec(r.x, r.y)} transform={[{ rotate: r.rot }]}>
          <Circle cx={r.x} cy={r.y} r={r.r} style="stroke" strokeWidth={1.8}><SweepGradient c={vec(r.x, r.y)} colors={[spherePalette.lime, spherePalette.aqua, spherePalette.white, spherePalette.lime]} /></Circle>
        </Group>
        {r.r2 == null ? null : <Circle cx={r.x} cy={r.y} r={r.r2} style="stroke" strokeWidth={1} color={spherePalette.white} opacity={0.5} />}
        <Circle cx={r.x} cy={r.y} r={2.4} color={spherePalette.lime} />
      </Group>)}
      {scene.reticles.isEmpty() ? null : <Path path={scene.reticles} style="stroke" strokeWidth={1} color={spherePalette.white} opacity={0.7} />}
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
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} style="stroke" strokeWidth={scene.flash ? 3 : 1} color={scene.flash ? latticePalette.fill : spherePalette.white} opacity={scene.flash ? 0.85 : live ? 0.3 : 0.2} />
      <Group origin={vec(scene.cx, scene.cy)} transform={[{ rotate: scene.rimRot }]} opacity={live ? 1 : 0.4}>
        <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} style="stroke" strokeWidth={1.8}><SweepGradient c={vec(scene.cx, scene.cy)} colors={["rgba(255,255,255,0)", "rgba(255,255,255,0.95)", "rgba(255,255,255,0)", "rgba(150,200,255,0)", "rgba(150,200,255,0.5)", "rgba(150,200,255,0)", "rgba(255,255,255,0)"]} positions={[0, 0.05, 0.22, 0.6, 0.67, 0.76, 1]} /></Circle>
      </Group>
    </Canvas>
    {chip == null ? null : <View style={styles.chip} pointerEvents="none" testID="now-fill-chip" accessibilityRole="text" accessibilityLabel={`체결 ${chip}건`}>
      <View style={styles.chipDot} /><Text style={styles.chipText}>체결 {chip.toLocaleString("ko-KR")}건</Text>
    </View>}
  </View>;
}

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
