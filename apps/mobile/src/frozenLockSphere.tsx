import React, { useMemo } from "react";
import { View } from "react-native";
import { Canvas, Circle, DashPathEffect, Path, Points, Skia, vec } from "@shopify/react-native-skia";
import { calmPalette, spherePalette } from "./designSystem";
import { frozenSphereBatches, FROZEN_DOT_OPACITY, FROZEN_RIM_DASH } from "./frozenSphereModel";
import { DOT_SHADE_WIDTH } from "./dotSphereModel";

/**
 * 실거래 (owner 2026-12-21): the sphere B stands still and dark inside a dashed rim, with a padlock on it. Frozen means no order authority.
 * Nothing here moves, reads a server value or takes touch; a response can never make it look unlocked. Display only.
 */
export function FrozenLockSphere({ size = 168 }: Readonly<{ size?: number }>) {
  const c = size / 2;
  const radius = size * 0.42;
  const batches = useMemo(() => frozenSphereBatches(c, c, radius), [c, radius]);
  const lock = useMemo(() => {
    const p = Skia.Path.Make(), k = size / 132;
    p.addRRect(Skia.RRectXY(Skia.XYWHRect(c - 14 * k, c - 2 * k, 28 * k, 20 * k), 4 * k, 4 * k));
    p.moveTo(c - 9 * k, c - 2 * k); p.lineTo(c - 9 * k, c - 9 * k);
    p.cubicTo(c - 9 * k, c - 22 * k, c + 9 * k, c - 22 * k, c + 9 * k, c - 9 * k); p.lineTo(c + 9 * k, c - 2 * k);
    return p;
  }, [c, size]);
  return <View style={{ width: size, height: size, alignSelf: "center" }} pointerEvents="none" accessible accessibilityRole="image" accessibilityLabel="멈춘 구체 위에 자물쇠. 실거래는 잠겨 있고 주문 권한이 없어요." testID="live-frozen-sphere">
    <Canvas style={{ width: size, height: size }} pointerEvents="none">
      {batches.map((points, step) => <Points key={step} points={points.map((p) => vec(p.x, p.y))} mode="points" style="stroke" strokeCap="round" strokeWidth={DOT_SHADE_WIDTH[step]} color={spherePalette.dotFront} opacity={FROZEN_DOT_OPACITY[step]} />)}
      <Circle cx={c} cy={c} r={radius} style="stroke" strokeWidth={1} color={calmPalette.muted}>
        <DashPathEffect intervals={[FROZEN_RIM_DASH, FROZEN_RIM_DASH]} />
      </Circle>
      <Circle cx={c} cy={c + size * 0.02} r={size * 0.15} color={calmPalette.ground} opacity={0.88} />
      <Path path={lock} style="stroke" strokeWidth={1.8} strokeCap="round" strokeJoin="round" color={spherePalette.white} />
    </Canvas>
  </View>;
}
