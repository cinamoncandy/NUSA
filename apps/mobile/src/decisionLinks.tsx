import React, { useEffect, useMemo, useState } from "react";
import { AppState, View } from "react-native";
import { Canvas, Circle, Line, vec } from "@shopify/react-native-skia";
import { apparentRadius } from "./dotSphereModel";
import { yawAt, type TurnState } from "./sphereMotionModel";
import { buildLinks, linkScene, LINKS_MS } from "./decisionLinksModel";

const LINKS = buildLinks();

/** The net over the sphere for one shown event. Nothing is drawn and no frame is asked for without one, without live data or under reduce-motion. */
export function DecisionLinks({ size, live, turn, eventAt, color, epoch, reducedMotion }: {
  readonly size: number; readonly live: boolean; /** The turn of the sphere under it, so both show the same side. */ readonly turn: { readonly current: TurnState }; /** When the shown event began (ms), or null. */ readonly eventAt: number | null; readonly color: string;
  /** The sphere's own starting time, so the net breathes with its dots. */ readonly epoch: number; readonly reducedMotion: boolean | null;
}) {
  const animate = live && reducedMotion === false && eventAt != null;
  const [active, setActive] = useState(AppState.currentState === "active");
  const [, setFrame] = useState(0);
  useEffect(() => { const sub = AppState.addEventListener("change", (s) => setActive(s === "active")); return () => sub.remove(); }, []);
  useEffect(() => {
    if (!animate || !active) return undefined;
    let handle = 0, last = 0, alive = true;
    const loop = (ts: number) => {
      if (!alive) return;
      if (ts - last >= 33) { last = ts; setFrame((k) => k + 1); }
      if (Date.now() - eventAt < LINKS_MS) handle = requestAnimationFrame(loop);
      else setFrame((k) => k + 1);
    };
    handle = requestAnimationFrame(loop);
    return () => { alive = false; cancelAnimationFrame(handle); };
  }, [animate, active, eventAt]);
  const down = useMemo(() => size / 2 + apparentRadius(size * 0.33), [size]);
  const now = Date.now();
  const scene = animate ? linkScene(LINKS, now - eventAt, yawAt(turn.current, now), size, (now - epoch) / 1000, turn.current.wake) : null;
  if (scene == null) return null;
  const end = down + (size - down) * scene.signal;
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="now-links" style={{ position: "absolute", top: 0, alignSelf: "center", width: size, height: size }}>
    <Canvas style={{ width: size, height: size }}>
      {scene.lines.map((l, i) => l.opacity <= 0 ? null : <Line key={`l${i}`} p1={vec(l.x0, l.y0)} p2={vec(l.x1, l.y1)} strokeWidth={1} color={color} opacity={l.opacity} />)}
      {scene.dots.map((d, i) => d.opacity <= 0 ? null : <Circle key={`d${i}`} cx={d.x} cy={d.y} r={2.2} color={color} opacity={d.opacity} />)}
      {scene.signal <= 0 ? null : <>
        <Line p1={vec(size / 2, down)} p2={vec(size / 2, end)} strokeWidth={1.4} color={color} opacity={0.8 * scene.opacity} />
        {scene.signal >= 1 ? null : <Circle cx={size / 2} cy={end} r={3.4} color={color} opacity={scene.opacity} />}
      </>}
    </Canvas>
  </View>;
}
