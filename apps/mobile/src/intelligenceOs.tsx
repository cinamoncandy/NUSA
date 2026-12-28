import { koreanFace } from "./monoTextModel";
import { fieldFonts } from "./fieldFonts";
import React from "react";
import { Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { useTheme } from "./ThemeProvider";
import { fieldRadii, labelFont, readableFont } from "./designSystem";
import { CornerSphere, CORNER_SPHERE_HEAD_MIN_HEIGHT, CORNER_SPHERE_RESERVE } from "./cornerSphere";

export type IntelligenceTone = "neutral" | "primary" | "success" | "warning" | "danger" | "info";

function toneColor(theme: ReturnType<typeof useTheme>["theme"], tone: IntelligenceTone): string {
  if (tone === "primary") return theme.colors.primary;
  if (tone === "success") return theme.colors.success;
  if (tone === "warning") return theme.colors.warning;
  if (tone === "danger") return theme.colors.danger;
  if (tone === "info") return theme.colors.info;
  return theme.colors.textMuted;
}

export function AuthorityRail({ detail, status, tone = "success", testID }: Readonly<{ detail: string; status: string; tone?: IntelligenceTone; testID?: string }>) {
  const { theme } = useTheme();
  const color = toneColor(theme, tone);
  return <View style={[styles.authorityRail, { borderColor: theme.colors.border, backgroundColor: "transparent" }]} testID={testID}>
    <View style={styles.authorityBrandRow}>
      <View style={[styles.authorityDot, { borderColor: color }]} />
      <Text style={[styles.authorityMode, { color: theme.colors.text }]}>모의투자 전용</Text>
      <View style={[styles.authorityStatus, { borderColor: color }]}><Text style={[styles.authorityStatusText, { color }]}>{status}</Text></View>
    </View>
    <Text style={[styles.authorityDetail, { color: theme.colors.textMuted }]}>{detail}</Text>
  </View>;
}

export function ScreenLead({ eyebrow, title, detail, badge, badgeTone = "neutral", testID, sphere = false }: Readonly<{ /** Opt-in: a small still lattice sphere in the corner; the text keeps clear of it. */ sphere?: boolean; eyebrow: string; title: string; detail: string; badge?: string; badgeTone?: IntelligenceTone; testID?: string }>) {
  const { theme } = useTheme();
  const badgeColor = toneColor(theme, badgeTone);
  const clear = sphere ? { paddingRight: CORNER_SPHERE_RESERVE } : null;
  return <View style={[styles.lead, sphere ? { minHeight: CORNER_SPHERE_HEAD_MIN_HEIGHT } : null]} testID={testID}>
    {sphere ? <CornerSphere testID="screen-lead-sphere" /> : null}
    <View style={[styles.leadTopRow, clear]}>
      <Text style={[styles.eyebrow, { color: theme.colors.textMuted }, koreanFace(eyebrow)]}>{eyebrow}</Text>
      {badge ? <View style={[styles.badge, { borderColor: badgeColor }]}><Text style={[styles.badgeText, { color: badgeColor }]}>{badge}</Text></View> : null}
    </View>
    <Text style={[styles.leadTitle, clear, { color: theme.colors.text }]}>{title}</Text>
    <Text style={[styles.leadDetail, clear, { color: theme.colors.textMuted }]}>{detail}</Text>
  </View>;
}

export function MetricStrip({ items, testID }: Readonly<{ items: readonly { label: string; value: string; tone?: IntelligenceTone }[]; testID?: string }>) {
  const { theme } = useTheme();
  return <View style={[styles.metricStrip, { borderColor: theme.colors.border, backgroundColor: "transparent" }]} testID={testID}>
    {items.map((item, index) => <View key={`${item.label}-${index}`} style={[styles.metricCell, index > 0 ? { borderLeftColor: theme.colors.border, borderLeftWidth: StyleSheet.hairlineWidth } : null]}>
      <Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>{item.label}</Text>
      <Text style={[styles.metricValue, { color: toneColor(theme, item.tone ?? "neutral") === theme.colors.textMuted ? theme.colors.text : toneColor(theme, item.tone ?? "neutral") }]} numberOfLines={1} adjustsFontSizeToFit>{item.value}</Text>
    </View>)}
  </View>;
}

export function IntelligenceSection({ title, kicker, actionLabel, onAction, children, tone = "neutral", testID, style }: Readonly<{ title: string; kicker?: string; actionLabel?: string; onAction?: () => void; children: React.ReactNode; tone?: IntelligenceTone; testID?: string; style?: ViewStyle }>) {
  const { theme } = useTheme();
  const accent = toneColor(theme, tone);
  return <View style={[styles.section, { borderColor: theme.colors.border }, style]} testID={testID}>
    <View style={styles.sectionHeader}>
      <View style={styles.sectionTitleWrap}>
        {kicker ? <Text style={[styles.sectionKicker, { color: accent }]}>{kicker}</Text> : null}
        <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>{title}</Text>
      </View>
      {actionLabel && onAction ? <Pressable accessibilityRole="button" onPress={onAction} style={({ pressed }) => [styles.sectionAction, { borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.surfaceSunken, opacity: pressed ? 0.7 : 1 }]}><Text style={[styles.sectionActionText, { color: theme.colors.textMuted }]}>{actionLabel}</Text></Pressable> : null}
    </View>
    {children}
  </View>;
}

export function FactRow({ label, value, note, tone = "neutral", testID }: Readonly<{ label: string; value: string; note?: string; tone?: IntelligenceTone; testID?: string }>) {
  const { theme } = useTheme();
  const color = toneColor(theme, tone);
  return <View style={[styles.factRow, { borderTopColor: theme.colors.border }]} testID={testID}>
    <View style={styles.factCopy}>
      <Text style={[styles.factLabel, { color: theme.colors.textMuted }]}>{label}</Text>
      {note ? <Text style={[styles.factNote, { color: theme.colors.textMuted }]}>{note}</Text> : null}
    </View>
    <Text style={[styles.factValue, { color: tone === "neutral" ? theme.colors.text : color }]}>{value}</Text>
  </View>;
}

export function StateNotice({ title, detail, tone = "warning", testID }: Readonly<{ title: string; detail: string; tone?: IntelligenceTone; testID?: string }>) {
  const { theme } = useTheme();
  const color = toneColor(theme, tone);
  return <View style={[styles.notice, { borderColor: theme.colors.border, backgroundColor: "transparent" }]} testID={testID}>
    <View style={[styles.noticeBar, { backgroundColor: color }]} />
    <Text style={[styles.noticeTitle, { color }]}>{title}</Text>
    <Text style={[styles.noticeDetail, { color: theme.colors.textMuted }]}>{detail}</Text>
  </View>;
}

const styles = StyleSheet.create({
  authorityRail: { minHeight: 32, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 2, paddingVertical: 8, gap: 4 },
  authorityBrandRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  authorityDot: { width: 6, height: 6, borderWidth: 1.2, borderRadius: 999 },
  authorityMode: { flex: 1, fontSize: readableFont(13), lineHeight: 18, fontWeight: "600" },
  authorityDetail: { fontSize: readableFont(13), lineHeight: 19 },
  authorityStatus: { minHeight: 24, borderWidth: StyleSheet.hairlineWidth, borderRadius: 999, justifyContent: "center", paddingHorizontal: 10 },
  authorityStatusText: { fontSize: labelFont(12), lineHeight: 16, fontWeight: "600" },
  lead: { gap: 4, paddingTop: 2 },
  leadTopRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 },
  eyebrow: { fontSize: labelFont(9), lineHeight: 15, letterSpacing: 0.6, ...fieldFonts.monoMedium },
  // The shared head: the same light display face and size as the 기록 / 더보기 hero title.
  leadTitle: { fontSize: 28, lineHeight: 36, ...fieldFonts.displayLight },
  leadDetail: { maxWidth: 720, fontSize: readableFont(11), lineHeight: 17 },
  badge: { minHeight: 24, borderRadius: 999, borderWidth: 1, justifyContent: "center", paddingHorizontal: 8 },
  badgeText: { fontSize: labelFont(8), lineHeight: 15, fontWeight: "600", letterSpacing: 0 },
  metricStrip: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  metricCell: { flex: 1, minWidth: 0, paddingHorizontal: 10, paddingVertical: 12, gap: 4 },
  metricLabel: { fontSize: labelFont(9), lineHeight: 15, fontWeight: "500", letterSpacing: 0.1 },
  metricValue: { fontSize: 14, lineHeight: 19, fontWeight: "600", fontVariant: ["tabular-nums"] },
  section: { borderTopWidth: StyleSheet.hairlineWidth, borderRadius: 0, paddingHorizontal: 2, paddingTop: 18, paddingBottom: 6, gap: 12 },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 12 },
  sectionTitleWrap: { flex: 1, gap: 3 },
  sectionKicker: { fontSize: labelFont(9), lineHeight: 15, fontWeight: "600", letterSpacing: 0.1 },
  sectionTitle: { fontSize: 19, lineHeight: 24, fontWeight: "500" },
  sectionAction: { minHeight: 48, minWidth: 84, borderWidth: 1, borderRadius: fieldRadii.md, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  sectionActionText: { fontSize: readableFont(11), lineHeight: 17, fontWeight: "500" },
  factRow: { minHeight: 48, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 14 },
  factCopy: { flex: 1, minWidth: 0, gap: 2 },
  factLabel: { fontSize: readableFont(11), lineHeight: 17, fontWeight: "500" },
  factNote: { fontSize: readableFont(10), lineHeight: 17 },
  factValue: { maxWidth: "52%", textAlign: "right", fontSize: 13, lineHeight: 18, fontWeight: "500", fontVariant: ["tabular-nums"] },
  notice: { borderWidth: StyleSheet.hairlineWidth, borderRadius: fieldRadii.lg, paddingVertical: 14, paddingLeft: 18, paddingRight: 14, gap: 4, overflow: "hidden" },
  // The tone lives in one slim bar on the left edge, not in a bright outline around the whole box.
  noticeBar: { position: "absolute", left: 0, top: 0, bottom: 0, width: 3 },
  noticeTitle: { fontSize: 12, lineHeight: 17, fontWeight: "600" },
  noticeDetail: { fontSize: readableFont(11), lineHeight: 17 },
});
