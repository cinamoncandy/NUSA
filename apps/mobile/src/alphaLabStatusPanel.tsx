import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { AlphaLabStatusLoadResult } from "./alphaLabStatusClient";
import { glassSurface, labelFont } from "./designSystem";
import { useTheme } from "./ThemeProvider";
import { LAB_STEPS, buildLabTrack, nextLookText, type LabRingTone } from "./labTrackModel";
import { calmColors } from "./uiKitModel";

const RING_COLOR: Readonly<Record<LabRingTone, string>> = Object.freeze({ PROGRESS: calmColors.text, SHORT_DATA: calmColors.attention, FAILED: calmColors.muted, NONE: calmColors.line });

function DotTrack({ state, verdict }: Readonly<{ state: string; verdict: string | null }>) {
  const t = buildLabTrack(state, verdict);
  return <View accessible accessibilityLabel={t.label} style={styles.track} testID="lab-dot-track">
    {LAB_STEPS.map((name, i) => {
      const filled = i < t.filledBefore;
      const now = i === t.current;
      return <React.Fragment key={name}>
        {i === 0 ? null : <View style={[styles.link, i <= t.filledBefore ? styles.linkSolid : styles.linkDashed]} />}
        <View style={styles.stepCol}><View style={[styles.dot, filled ? { backgroundColor: calmColors.text, borderColor: calmColors.text } : null, now ? { borderColor: RING_COLOR[t.ring], borderWidth: 2 } : null]} /><Text style={[styles.stepName, now ? { color: RING_COLOR[t.ring] } : null]}>{name}</Text></View>
      </React.Fragment>;
    })}
  </View>;
}

function NextLook({ date, verdict }: Readonly<{ date: string | null; verdict: string | null }>) {
  const look = nextLookText(date, verdict, Date.now());
  return <Text style={[styles.meta, { color: look.overdue ? calmColors.attention : calmColors.muted }]}>{look.text}</Text>;
}

const STATE_LABEL: Readonly<Record<string, string>> = Object.freeze({
  REGISTERED: "등록됨",
  OPEN_WITH_VERDICTS: "확인 진행 중",
  RETIRED: "종료",
  CLAIMED_PASS: "통과 주장 · 확인 전",
  CLAIMED_FAIL: "기각 주장 · 확인 전",
  CLAIMED_FAIL_EARLY: "조기 기각 주장 · 확인 전",
});

const VERDICT_LABEL: Readonly<Record<string, string>> = Object.freeze({
  CLAIMED_PASS: "기록된 주장 · 통과 (확인 전)",
  CLAIMED_FAIL: "기록된 주장 · 기각 (확인 전)",
  CLAIMED_FAIL_EARLY: "기록된 주장 · 조기 기각 (확인 전)",
  CLAIMED_NOT_INFORMATIVE: "기록된 주장 · 판별 불충분",
  CLAIMED_NO_INFORMATION_YET: "기록된 주장 · 정보 대기",
});

export function AlphaLabStatusPanel({ result, refreshing, onRefresh }: Readonly<{
  result: AlphaLabStatusLoadResult;
  refreshing: boolean;
  onRefresh: () => void;
}>) {
  const { theme } = useTheme();
  return <View style={styles.card} testID="alpha-lab-status-panel">
    <View style={styles.header}>
      <View><Text style={[styles.kicker, { color: theme.colors.aiSignalEnd }]}>ALPHA LAB · 읽기 전용</Text><Text style={[styles.title, { color: theme.colors.text }]}>가설 확인 일정</Text></View>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: refreshing }} disabled={refreshing} hitSlop={12} onPress={onRefresh} testID="alpha-lab-status-refresh">
        <Text style={[styles.refresh, { color: theme.colors.primary }]}>{refreshing ? "확인 중…" : "새로고침"}</Text>
      </Pressable>
    </View>
    {result.status !== "READY" ? <Text style={[styles.body, { color: theme.colors.textMuted }]} testID="alpha-lab-status-unavailable">{result.reason}</Text>
      : result.snapshot.hypotheses.length === 0 ? <Text style={[styles.body, { color: theme.colors.textMuted }]} testID="alpha-lab-status-empty">등록된 가설이 없습니다.</Text>
        : <View style={styles.list} testID="alpha-lab-status-list">
          {result.snapshot.hypotheses.map((hypothesis) => <View key={hypothesis.id} style={[styles.row, { borderTopColor: theme.colors.border }]} testID={`alpha-lab-status-${hypothesis.id}`}>
            <View style={styles.rowTitle}><Text style={[styles.name, { color: theme.colors.text }]}>{hypothesis.shortNameKo}</Text><Text style={[styles.state, { color: theme.colors.aiSignalEnd }]}>{STATE_LABEL[hypothesis.state] ?? "확인 필요"}</Text></View>
            <DotTrack state={hypothesis.state} verdict={hypothesis.lastVerdictCode ?? null} />
            <NextLook date={hypothesis.nextLookDate ?? null} verdict={hypothesis.lastVerdictCode ?? null} />
            {hypothesis.lastVerdictCode == null ? null : <Text style={[styles.meta, { color: theme.colors.textMuted }]}>마지막 확인 · {VERDICT_LABEL[hypothesis.lastVerdictCode] ?? "확인 필요"}</Text>}
          </View>)}
        </View>}
    <Text style={[styles.note, { color: theme.colors.textMuted }]}>기록된 주장만 표시합니다. 서버가 검증한 결과가 아니며, 전략 승격이나 주문 권한은 없습니다.</Text>
  </View>;
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 20, marginTop: 14, marginBottom: 8, padding: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: glassSurface.border, borderTopColor: glassSurface.topEdge, backgroundColor: glassSurface.fill, borderRadius: glassSurface.radius, gap: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  kicker: { fontSize: labelFont(10), fontWeight: "600", letterSpacing: 1.1 },
  title: { marginTop: 4, fontSize: 18, lineHeight: 24, fontWeight: "600" },
  refresh: { fontSize: 13, fontWeight: "600", paddingVertical: 8, paddingHorizontal: 4 },
  body: { fontSize: 14, lineHeight: 21 },
  list: { gap: 10 },
  row: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, gap: 5 },
  rowTitle: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 },
  name: { flex: 1, fontSize: 15, fontWeight: "600" },
  state: { fontSize: 12, fontWeight: "600" },
  meta: { fontSize: 12, lineHeight: 18 },
  track: { flexDirection: "row", alignItems: "flex-start", marginVertical: 4 },
  stepCol: { alignItems: "center", width: 36 },
  dot: { width: 12, height: 12, borderRadius: 6, borderWidth: 1, borderColor: calmColors.line },
  stepName: { marginTop: 4, fontSize: labelFont(10), color: calmColors.muted },
  link: { flex: 1, marginTop: 6, height: 0, borderTopWidth: 1, borderColor: calmColors.line },
  linkSolid: { borderStyle: "solid" },
  linkDashed: { borderStyle: "dashed" },
  note: { fontSize: 11, lineHeight: 16 },
});
