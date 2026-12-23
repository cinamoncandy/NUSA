import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { calmColors } from "./uiKitModel";
import { latticePalette, readableFont, spherePalette } from "./designSystem";
import { fieldFonts } from "./fieldFonts";
import { splitTwoTone, type StageLine } from "./stageLineModel";

/**
 * The 지금 stage line (구체B): the big "들어온 시세" number, then seven dots joined by a line 시세 → 기회 → 판단 → 위험 → 주문 → 체결 → 학습 (기회·위험·학습 stay "—" until the server sends a value). Passed stages are lime
 * (a passed 체결 is mint, the fill colour), the stage where the flow stopped is a white ring, later ones are grey rings. Counts are the
 * server's since it started. Presentation only.
 */
export function NowStageLine({ model }: { readonly model: StageLine }) {
  // Two-tone numeral (reference): the leading groups stay bright, the last three digits are dimmed, so the eye reads the size of the number first.
  const [head, tail] = splitTwoTone(model.marketCount);
  const label = `들어온 시세 ${model.marketCount ?? "알 수 없음"}건. ${model.flow.map((s) => `${s.label} ${s.value === "—" ? "알 수 없음" : s.value}`).join(", ")}`;
  // The lit line runs up to the column where the flow stopped (구체B), not only to the last passed one. Seven columns (V13 §0.1 C).
  const litSteps = model.litFlow;
  return <View style={styles.wrap} testID="now-stage-line" accessible accessibilityLabel={label}>
    <Text style={styles.label}>들어온 시세 · 서버 시작 후</Text>
    <View style={styles.bigRow}>
      <Text style={[fieldFonts.displayLight, styles.big, model.marketCount == null && styles.bigUnknown]} numberOfLines={1} adjustsFontSizeToFit>{head}{tail == null ? null : <Text style={styles.bigTail}>{tail}</Text>}</Text>
      {model.marketCount == null ? null : <Text style={styles.unit}>건</Text>}
    </View>
    <View style={styles.line}>
      <View style={styles.track} />
      {litSteps > 0 ? <View style={[styles.lit, { width: `${litSteps * COLUMN_PERCENT}%` }]} /> : null}
      {model.flow.map((s) => <View key={s.key} style={styles.stage}>
        <View style={[styles.dot, s.state === "passed" && (s.key === "fill" ? styles.dotFill : styles.dotPassed), s.state === "stopped" && styles.dotStopped]} />
        <Text style={styles.name} numberOfLines={1}>{s.label}</Text>
        <Text style={[styles.value, s.state === "stopped" && styles.valueStopped, s.state === "passed" && s.key === "fill" && styles.valueFill]} numberOfLines={1}>{s.value}</Text>
      </View>)}
    </View>
    {model.note == null ? null : <Text style={styles.note}>{model.note}</Text>}
  </View>;
}

const DOT = 13;
/** Seven columns: the dot centres are one column apart. */
const COLUMN_PERCENT = 100 / 7;
const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 20, marginTop: 22 },
  label: { color: calmColors.muted, fontSize: readableFont(12) },
  bigRow: { flexDirection: "row", alignItems: "flex-end", marginTop: 4 },
  big: { color: spherePalette.lime, fontSize: 64, lineHeight: 70, letterSpacing: -3, fontVariant: ["tabular-nums"], flexShrink: 1 },
  bigTail: { opacity: 0.45 },
  bigUnknown: { color: calmColors.muted },
  unit: { color: calmColors.muted, fontSize: readableFont(15), marginLeft: 6, marginBottom: 10 },
  line: { flexDirection: "row", marginTop: 20, position: "relative" },
  track: { position: "absolute", left: DOT / 2, right: `${COLUMN_PERCENT}%`, top: DOT / 2 - 0.5, height: 1, backgroundColor: calmColors.line },
  lit: { position: "absolute", left: DOT / 2, top: DOT / 2 - 1.5, height: 3, borderRadius: 2, backgroundColor: spherePalette.lime, maxWidth: `${COLUMN_PERCENT * 6}%` },
  stage: { flex: 1 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 1.5, borderColor: calmColors.muted, backgroundColor: calmColors.ground },
  dotPassed: { backgroundColor: spherePalette.lime, borderColor: spherePalette.lime },
  dotFill: { backgroundColor: latticePalette.fill, borderColor: latticePalette.fill },
  dotStopped: { borderColor: calmColors.text, borderWidth: 2 },
  name: { color: calmColors.text, fontSize: readableFont(12), fontWeight: "600", marginTop: 10 },
  value: { color: calmColors.muted, fontSize: readableFont(11), marginTop: 3, fontVariant: ["tabular-nums"] },
  valueStopped: { color: calmColors.text },
  valueFill: { color: latticePalette.fill },
  note: { color: calmColors.muted, fontSize: readableFont(13), lineHeight: 19, marginTop: 14 },
});
