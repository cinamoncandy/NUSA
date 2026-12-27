import React, { useEffect, useRef } from "react";
import { Animated, StyleSheet, Text, View } from "react-native";
import { calmColors } from "./uiKitModel";
import { calmPalette, latticePalette, readableFont, spherePalette } from "./designSystem";
import { pillRest, pillShape, PILL_ROW_HEIGHT, type PillEvent, type PillEventKind } from "./nowPillModel";
import type { StageNode } from "./stageLineModel";

/** Colour meanings are the app's own: ice a decision, pink an order, mint a fill. */
export const PILL_COLOR: Readonly<Record<PillEventKind, string>> = Object.freeze({ DECISION: latticePalette.ice, ORDER: calmPalette.order, FILL: latticePalette.fill });

/** One pill that rests with the server's counts and springs to the size of what just happened. Under reduce-motion it changes at once. */
export function NowPill({ event, nodes, period, dim, available, reducedMotion }: {
  readonly event: PillEvent | null; readonly nodes: readonly StageNode[]; readonly period: string | null; readonly dim: boolean; readonly available: number; readonly reducedMotion: boolean | null;
}) {
  const shape = pillShape(event?.kind ?? null, available), rest = pillRest(nodes);
  const width = useRef(new Animated.Value(shape.width)).current, height = useRef(new Animated.Value(shape.height)).current, radius = useRef(new Animated.Value(shape.radius)).current;
  useEffect(() => {
    const to: readonly (readonly [Animated.Value, number])[] = [[width, shape.width], [height, shape.height], [radius, shape.radius]];
    if (reducedMotion !== false) { for (const [value, end] of to) value.setValue(end); return undefined; }
    const run = Animated.parallel(to.map(([value, toValue]) => Animated.spring(value, { toValue, stiffness: 210, damping: 15, mass: 1, useNativeDriver: false })));
    run.start();
    return () => run.stop();
  }, [shape.width, shape.height, shape.radius, reducedMotion, width, height, radius]);
  const ink = event == null ? calmColors.text : spherePalette.ink;
  return <View style={[styles.wrap, dim ? styles.dim : null]}>
    <View style={styles.row}>
      <Animated.View style={[styles.pill, { width, height, borderRadius: radius }, event == null ? null : { backgroundColor: PILL_COLOR[event.kind], borderColor: PILL_COLOR[event.kind] }]} testID="now-pill" accessible accessibilityLiveRegion={event == null || event.kind === "DECISION" ? "none" : "polite"} accessibilityLabel={event == null ? `${period == null ? "" : `${period}. `}${rest.spoken}` : `${event.title}${event.detail == null ? "" : `. ${event.detail}`}`}>
        {event == null
          ? <Text style={[styles.rest, { color: ink }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} maxFontSizeMultiplier={1.3}>{rest.text}</Text>
          : <>
            <Text style={[styles.title, { color: ink }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} maxFontSizeMultiplier={1.2}>{event.title}</Text>
            {event.detail == null ? null : <Text style={[styles.detail, { color: ink }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} maxFontSizeMultiplier={1.2}>{event.detail}</Text>}
          </>}
      </Animated.View>
    </View>
    {period == null ? null : <Text style={styles.period} numberOfLines={1} maxFontSizeMultiplier={1.3} testID="now-pill-period">{period}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  // The empty room above and below the resting pill overlaps the water edge and the gap above the tiles, so the three tiles stay above the menu.
  wrap: { marginTop: -14, marginBottom: -10 },
  dim: { opacity: 0.75 },
  row: { height: PILL_ROW_HEIGHT, alignItems: "center", justifyContent: "center" },
  pill: { alignItems: "center", justifyContent: "center", paddingHorizontal: 16, overflow: "hidden", backgroundColor: spherePalette.navLine, borderWidth: StyleSheet.hairlineWidth, borderColor: calmColors.line },
  rest: { fontSize: readableFont(15), fontWeight: "600", fontVariant: ["tabular-nums"] },
  title: { fontSize: readableFont(17), lineHeight: 24, fontWeight: "700", fontVariant: ["tabular-nums"] },
  detail: { fontSize: readableFont(14), lineHeight: 20 },
  period: { color: calmColors.muted, fontSize: readableFont(12), lineHeight: 17, textAlign: "center" },
});
