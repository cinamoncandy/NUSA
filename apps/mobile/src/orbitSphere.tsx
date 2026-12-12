import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { Canvas, Circle, Group, Path, Points, RadialGradient, Skia, vec } from "@shopify/react-native-skia";
import { orbitPalette } from "./designSystem";
import { ORBIT_RINGS, TICK_DIVE_S, TICK_WAVE_S, apparentRadius, fibonacciDots, marketTickAdvanced, orbitYaw, packetAngle, pushTick, project, ringPoint, tickFor, tickPhase, waveLight, type Tick, type V3 } from "./orbitSphereModel";

const DOTS = fibonacciDots();
const RING_STEPS = 120;
const TRAIL = 10;

/**
 * The orbit sphere of "지금" (궤도B, owner-chosen 2026-12-12): a dot sphere with two orbit rings. Idle motion (turning, packets on the rings)
 * runs only while live data is present and the OS allows motion. The one event motion is a market tick: each time the server's own
 * last-market-event timestamp advances, a lime grain leaves the lime ring, lands on the surface and sends a wave over the dots. No event,
 * no tick. Under reduce-motion nothing moves. Presentation only: it reads no data of its own and invents no values.
 */
export function OrbitSphere({ live, lastMarketEventAt, width, reducedMotion, testID = "now-orbit" }: {
  readonly live: boolean;
  readonly lastMarketEventAt: number | null;
  readonly width: number;
  readonly reducedMotion: boolean | null;
  readonly testID?: string;
}) {
  const size = Math.max(0, Math.min(width, 360));
  const moving = reducedMotion === false;
  const animate = moving && live;
  const ticks = useRef<readonly Tick[]>([]);
  const previous = useRef<number | null>(lastMarketEventAt);
  const startedAt = useRef(Date.now());
  const [frame, setFrame] = useState(0);
  const [kick, setKick] = useState(0);
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => sub.remove();
  }, []);
  // A real new market event: start one tick. The first value seen, and a value that did not advance, never ticks.
  useEffect(() => {
    const advanced = marketTickAdvanced(previous.current, lastMarketEventAt);
    previous.current = lastMarketEventAt;
    if (!advanced || !animate || lastMarketEventAt == null) return;
    ticks.current = pushTick(ticks.current, tickFor(lastMarketEventAt, Date.now()));
    setKick((n) => n + 1);
  }, [lastMarketEventAt, animate]);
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
    const yaw = orbitYaw(seconds, live, moving);
    const cx = size / 2, cy = size / 2, S = size * 0.27, Rs = apparentRadius(S);
    const live_ticks = ticks.current.map((t) => ({ t, p: tickPhase(t, now) })).filter((x) => x.p != null);
    // Dots: front and back sets by depth; dots a wave touches are drawn as lit circles.
    const front: { x: number; y: number }[] = [], back: { x: number; y: number }[] = [], lit: { x: number; y: number; a: number; r: number }[] = [];
    for (const d of DOTS) {
      const q = project(d, yaw, cx, cy, S);
      let light = 0;
      for (const { t, p } of live_ticks) if (p!.kind === "wave") light = Math.max(light, waveLight(d, t.target, p!.t));
      if (light > 0.12) lit.push({ x: q.x, y: q.y, a: Math.min(1, light), r: (1.2 + 1.4 * Math.max(0, q.z)) * q.k });
      else if (q.z >= 0) front.push({ x: q.x, y: q.y });
      else back.push({ x: q.x, y: q.y });
    }
    // Rings: back halves are hidden behind the ball, front halves are drawn over it.
    const rings = ORBIT_RINGS.map((ring) => {
      const f = Skia.Path.Make(), b = Skia.Path.Make();
      let prev: ReturnType<typeof project> | null = null;
      for (let i = 0; i <= RING_STEPS; i += 1) {
        const th = (i / RING_STEPS) * Math.PI * 2 + (animate ? seconds * ring.spin * 0.05 : 0);
        const q = project(ringPoint(ring, th), yaw, cx, cy, S);
        if (prev != null) {
          const behind = q.z < 0 && Math.hypot(q.x - cx, q.y - cy) < Rs;
          if (q.z >= 0) { f.moveTo(prev.x, prev.y); f.lineTo(q.x, q.y); }
          else if (!behind) { b.moveTo(prev.x, prev.y); b.lineTo(q.x, q.y); }
        }
        prev = q;
      }
      // Packets: bright grains with a short trail, only while animating.
      const packets: { x: number; y: number; a: number; r: number }[] = [];
      if (animate) for (const phase of ring.packets) for (let j = 0; j < TRAIL; j += 1) {
        const q = project(ringPoint(ring, packetAngle(ring, phase, seconds) - j * 0.035), yaw, cx, cy, S);
        if (q.z < 0 && Math.hypot(q.x - cx, q.y - cy) < Rs) continue;
        packets.push({ x: q.x, y: q.y, a: (1 - j / TRAIL) * (q.z >= 0 ? 1 : 0.4), r: (j === 0 ? 2.6 : 1.5) * q.k });
      }
      return { front: f, back: b, packets, lime: ring.lime };
    });
    // Ticks in flight: a comet from the lime ring to the landing spot, bending away from the ring plane.
    const comets: { x: number; y: number; a: number; r: number }[] = [];
    for (const { t, p } of live_ticks) {
      if (p!.kind !== "dive") continue;
      const ring = ORBIT_RINGS[0]!, from = ringPoint(ring, t.ringAngle + seconds * ring.spin * 0.05), to = t.target;
      for (let j = 0; j < 12; j += 1) {
        const k = Math.max(0, p!.t - j * 0.035), e = k * k * (3 - 2 * k);
        const pos: V3 = [from[0] * (1 - e) + to[0] * e, from[1] * (1 - e) + to[1] * e, from[2] * (1 - e) + to[2] * e];
        const bend = Math.sin(k * Math.PI) * 0.2;
        const q = project([pos[0] + ring.normal[0] * bend, pos[1] + ring.normal[1] * bend, pos[2] + ring.normal[2] * bend], yaw, cx, cy, S);
        comets.push({ x: q.x, y: q.y, a: 1 - j / 12, r: Math.max(0.8, 3.2 - j * 0.2) * q.k });
      }
    }
    return { cx, cy, Rs, front, back, lit, rings, comets };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, size, live, moving, animate]);

  const label = live ? "궤도 구. 서버 시세가 들어오면 연두 빛이 구에 내려앉아요" : "궤도 구. 서버 신호를 받지 못해 멈춰 있어요";
  return <View style={{ width: size, height: size, alignSelf: "center" }} testID={testID} accessible accessibilityLabel={label}>
    <Canvas style={{ width: size, height: size }} pointerEvents="none">
      {scene.rings.map((r, i) => <Path key={`b${i}`} path={r.back} style="stroke" strokeWidth={i === 0 ? 1.2 : 0.9} color={r.lime ? orbitPalette.lime : orbitPalette.white} opacity={live ? 0.28 : 0.12} />)}
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} opacity={live ? 1 : 0.5}>
        <RadialGradient c={vec(scene.cx - scene.Rs * 0.35, scene.cy - scene.Rs * 0.4)} r={scene.Rs * 1.1} colors={["rgba(230,240,230,0.07)", "rgba(0,0,0,0.5)", "rgba(0,0,0,0.85)"]} positions={[0, 0.6, 1]} />
      </Circle>
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs * 1.05} opacity={live ? 1 : 0.4}>
        <RadialGradient c={vec(scene.cx, scene.cy)} r={scene.Rs * 1.05} colors={["rgba(196,245,74,0)", "rgba(196,245,74,0)", "rgba(214,250,150,0.12)", "rgba(196,245,74,0)"]} positions={[0, 0.78, 0.94, 1]} />
      </Circle>
      {scene.back.length > 0 ? <Points points={scene.back} mode="points" style="stroke" strokeCap="square" strokeWidth={1.2} color={orbitPalette.dotFront} opacity={0.12} /> : null}
      {scene.front.length > 0 ? <Points points={scene.front} mode="points" style="stroke" strokeCap="square" strokeWidth={2.2} color={orbitPalette.dotFront} opacity={live ? 0.55 : 0.28} /> : null}
      {scene.lit.map((d, i) => <Circle key={`w${i}`} cx={d.x} cy={d.y} r={d.r} color={orbitPalette.lime} opacity={d.a} />)}
      <Circle cx={scene.cx} cy={scene.cy} r={scene.Rs} style="stroke" strokeWidth={1.4} color={orbitPalette.rim} opacity={live ? 0.85 : 0.35} />
      {scene.rings.map((r, i) => <Path key={`f${i}`} path={r.front} style="stroke" strokeWidth={i === 0 ? 1.8 : 1.1} color={r.lime ? orbitPalette.lime : orbitPalette.white} opacity={live ? (i === 0 ? 0.85 : 0.6) : 0.25} />)}
      {scene.rings.map((r, i) => <Group key={`p${i}`}>{r.packets.map((p, j) => <Circle key={j} cx={p.x} cy={p.y} r={p.r} color={r.lime ? orbitPalette.lime : orbitPalette.white} opacity={p.a} />)}</Group>)}
      {scene.comets.map((c, i) => <Circle key={`c${i}`} cx={c.x} cy={c.y} r={c.r} color={orbitPalette.lime} opacity={c.a} />)}
    </Canvas>
  </View>;
}

/** Total seconds a tick stays on screen (dive plus wave); exported so tests and the screen agree on it. */
export const ORBIT_TICK_TOTAL_S = TICK_DIVE_S + TICK_WAVE_S;
