import React from "react";
import { Canvas, Circle, Path, Skia } from "@shopify/react-native-skia";
import { fieldPalette, spherePalette } from "./designSystem";

const TICKS = 21;

/** 구체B 위험: a half-circle of dotted ticks. Without a server limit the gauge stays empty ("—"). Presentation only, no value is drawn. */
export function RiskGaugeArt({ width = 260 }: Readonly<{ width?: number }>) {
  const r = width / 2 - 10, cx = width / 2, cy = r + 10;
  return <Canvas style={{ width, height: r + 24, alignSelf: "center" }} pointerEvents="none" accessibilityLabel="위험 한도 게이지, 값 없음">
    {Array.from({ length: TICKS }, (_, i) => {
      const a = Math.PI + (i / (TICKS - 1)) * Math.PI;
      return <Circle key={i} cx={cx + r * Math.cos(a)} cy={cy + r * Math.sin(a)} r={i % 5 === 0 ? 2.6 : 1.6} color={fieldPalette.dim} />;
    })}
  </Canvas>;
}

/** 구체B 시스템 상태: a calm heartbeat line. It is an illustration ("연출, 값 아님"), never a measurement. */
export function HeartbeatArt({ width = 300 }: Readonly<{ width?: number }>) {
  const path = React.useMemo(() => {
    const p = Skia.Path.Make();
    const h = 40, mid = h / 2;
    p.moveTo(0, mid);
    const beats = 3, seg = width / beats;
    for (let b = 0; b < beats; b += 1) {
      const x = b * seg;
      p.lineTo(x + seg * 0.30, mid); p.lineTo(x + seg * 0.38, mid - 8); p.lineTo(x + seg * 0.46, mid + 14);
      p.lineTo(x + seg * 0.54, mid - 18); p.lineTo(x + seg * 0.62, mid); p.lineTo(x + seg, mid);
    }
    return p;
  }, [width]);
  return <Canvas style={{ width, height: 40, alignSelf: "center" }} pointerEvents="none" accessibilityLabel="심박선, 연출이며 값이 아님">
    <Path path={path} style="stroke" strokeWidth={1.6} strokeCap="round" strokeJoin="round" color={spherePalette.lime} opacity={0.85} />
  </Canvas>;
}
