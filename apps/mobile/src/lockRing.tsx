import React, { useEffect, useRef } from "react";
import { Animated, Easing, View } from "react-native";
import { Canvas, Circle, Path, Skia, SweepGradient, vec } from "@shopify/react-native-skia";
import { fieldPalette, spherePalette } from "./designSystem";

const TURN_MS = 14000;

/**
 * 구체B 실거래: a padlock inside a slowly turning metal ring. The ring only turns when the OS allows motion (reducedMotion === false);
 * otherwise it stands still. It shows no value and grants nothing: LIVE stays locked.
 */
export function LockRing({ size = 132, reducedMotion }: Readonly<{ size?: number; reducedMotion: boolean | null }>) {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reducedMotion !== false) return undefined;
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: TURN_MS, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => { loop.stop(); turn.setValue(0); };
  }, [reducedMotion, turn]);
  const c = size / 2;
  const lock = React.useMemo(() => {
    const p = Skia.Path.Make(), k = size / 132;
    p.addRRect(Skia.RRectXY(Skia.XYWHRect(c - 14 * k, c - 2 * k, 28 * k, 20 * k), 4 * k, 4 * k));
    p.moveTo(c - 9 * k, c - 2 * k); p.lineTo(c - 9 * k, c - 9 * k);
    p.cubicTo(c - 9 * k, c - 22 * k, c + 9 * k, c - 22 * k, c + 9 * k, c - 9 * k); p.lineTo(c + 9 * k, c - 2 * k);
    return p;
  }, [c, size]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return <View style={{ width: size, height: size, alignSelf: "center" }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="live-lock-ring">
    <Animated.View style={{ position: "absolute", width: size, height: size, transform: [{ rotate }] }}>
      <Canvas style={{ width: size, height: size }} pointerEvents="none">
        <Circle cx={c} cy={c} r={c - 2} style="stroke" strokeWidth={2}>
          <SweepGradient c={vec(c, c)} colors={[fieldPalette.dim, fieldPalette.muted, fieldPalette.dim, fieldPalette.muted, fieldPalette.dim]} />
        </Circle>
      </Canvas>
    </Animated.View>
    <Canvas style={{ position: "absolute", width: size, height: size }} pointerEvents="none">
      <Path path={lock} style="stroke" strokeWidth={1.6} strokeCap="round" strokeJoin="round" color={spherePalette.white} />
    </Canvas>
  </View>;
}
