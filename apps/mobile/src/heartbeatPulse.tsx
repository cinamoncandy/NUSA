import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";
import { calmColors } from "./uiKitModel";
import { latticePalette, readableFont } from "./designSystem";
import { restingGlow, shouldPulse } from "./heartbeatPulseModel";

const SWEEP_MS = 650;
const BEAM = 90;
const MARKET_FLASH_MS = 300;

/**
 * A thin line under the decision core. Each time the server's heartbeat timestamp advances (a real heartbeat arrived) a short beam
 * sweeps across it once; between heartbeats the line rests at a brightness that fades with the real age of that timestamp.
 * Reduce-motion (or before the OS answers): no sweep, only the resting brightness. Display only.
 */
export function HeartbeatPulse({ lastHeartbeatAt, width, reducedMotion, lastMarketEventAt = null }: { readonly lastHeartbeatAt: number | null; readonly width: number; readonly reducedMotion: boolean | null; readonly lastMarketEventAt?: number | null }) {
  const x = useRef(new Animated.Value(-BEAM)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const previous = useRef<number | null>(lastHeartbeatAt);
  const marketFlash = useRef(new Animated.Value(0)).current;
  const previousMarket = useRef<number | null>(lastMarketEventAt);
  useEffect(() => {
    // A real market event arrived (its server timestamp advanced): the 시세 mark flashes once and settles. No event, no motion.
    const flash = shouldPulse(previousMarket.current, lastMarketEventAt);
    previousMarket.current = lastMarketEventAt;
    if (!flash || reducedMotion !== false) return undefined;
    marketFlash.setValue(1);
    const anim = Animated.timing(marketFlash, { toValue: 0, duration: MARKET_FLASH_MS, easing: Easing.out(Easing.quad), useNativeDriver: true });
    anim.start();
    return () => { anim.stop(); marketFlash.setValue(0); };
  }, [lastMarketEventAt, reducedMotion, marketFlash]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const pulse = shouldPulse(previous.current, lastHeartbeatAt);
    previous.current = lastHeartbeatAt;
    if (!pulse || reducedMotion !== false || width <= 0) return undefined;
    x.setValue(-BEAM); opacity.setValue(1);
    const anim = Animated.parallel([
      Animated.timing(x, { toValue: width, duration: SWEEP_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 0, duration: SWEEP_MS, easing: Easing.in(Easing.quad), useNativeDriver: true }),
    ]);
    anim.start();
    return () => { anim.stop(); opacity.setValue(0); };
  }, [lastHeartbeatAt, reducedMotion, width, x, opacity]);
  if (width <= 0) return null;
  return <View style={{ width, alignSelf: "center" }}>
    <View style={[styles.track, { width }]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={[styles.rest, { opacity: restingGlow(lastHeartbeatAt, now) * 0.55 }]} />
      <Animated.View style={[styles.beam, { opacity, transform: [{ translateX: x }] }]} />
    </View>
    <View style={styles.captionRow} importantForAccessibility="no-hide-descendants">
      <Text style={styles.caption}>서버 신호 · 새 신호가 오면 빛이 지나가요</Text>
      {lastMarketEventAt == null ? null : <View style={styles.marketMark} testID="market-flash"><Text style={styles.caption}>시세</Text><Animated.View style={[styles.marketDot, { opacity: marketFlash }]} /></View>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  captionRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  marketMark: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 },
  marketDot: { width: 8, height: 8, borderRadius: 2, backgroundColor: latticePalette.ice },
  caption: { color: calmColors.muted, fontSize: readableFont(11), marginTop: 6 },
  track: { height: 3, marginTop: 14, overflow: "hidden", alignSelf: "center", borderRadius: 2, backgroundColor: calmColors.line },
  rest: { ...StyleSheet.absoluteFill, backgroundColor: latticePalette.ice, opacity: 0.55 },
  beam: { position: "absolute", top: 0, bottom: 0, width: BEAM, borderRadius: 2, backgroundColor: calmColors.text },
});
