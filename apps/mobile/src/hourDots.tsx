import React from "react";
import { Canvas, Circle } from "@shopify/react-native-skia";
import type { HourDotState } from "./performanceModel";
import { calmPalette, fieldPalette, spherePalette } from "./designSystem";

const SIZE = 12;
const GAP = 6;
export const HOUR_DOTS_WIDTH = 24 * SIZE + 23 * GAP;

/** 구체B 성과: 24 dots, one per hour. Empty hours are hollow (no value recorded), a gain is white, a loss is red, no change is half-lit. Presentation only. */
export function HourDots({ hours }: Readonly<{ hours: readonly HourDotState[] }>) {
  return <Canvas style={{ width: HOUR_DOTS_WIDTH, height: SIZE + 2 }} pointerEvents="none" accessibilityLabel="최근 24시간 손익 점">
    {hours.map((state, i) => {
      const cx = i * (SIZE + GAP) + SIZE / 2, cy = (SIZE + 2) / 2;
      if (state === "empty") return <Circle key={i} cx={cx} cy={cy} r={SIZE / 2 - 0.5} style="stroke" strokeWidth={1} color={fieldPalette.dim} />;
      return <Circle key={i} cx={cx} cy={cy} r={SIZE / 2 - 0.5} color={state === "down" ? calmPalette.loss : spherePalette.white} opacity={state === "flat" ? 0.45 : 1} />;
    })}
  </Canvas>;
}
