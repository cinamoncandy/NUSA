import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { AlphaLabStatusLoadResult } from "./alphaLabStatusClient";
import { glassSurface, labelFont } from "./designSystem";
import { useTheme } from "./ThemeProvider";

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
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: refreshing }} disabled={refreshing} onPress={onRefresh} testID="alpha-lab-status-refresh">
        <Text style={[styles.refresh, { color: theme.colors.primary }]}>{refreshing ? "확인 중…" : "새로고침"}</Text>
      </Pressable>
    </View>
    {result.status !== "READY" ? <Text style={[styles.body, { color: theme.colors.textMuted }]} testID="alpha-lab-status-unavailable">{result.reason}</Text>
      : result.snapshot.hypotheses.length === 0 ? <Text style={[styles.body, { color: theme.colors.textMuted }]} testID="alpha-lab-status-empty">등록된 가설이 없습니다.</Text>
        : <View style={styles.list} testID="alpha-lab-status-list">
          {result.snapshot.hypotheses.map((hypothesis) => <View key={hypothesis.id} style={[styles.row, { borderTopColor: theme.colors.border }]} testID={`alpha-lab-status-${hypothesis.id}`}>
            <View style={styles.rowTitle}><Text style={[styles.name, { color: theme.colors.text }]}>{hypothesis.shortNameKo}</Text><Text style={[styles.state, { color: theme.colors.aiSignalEnd }]}>{STATE_LABEL[hypothesis.state] ?? "확인 필요"}</Text></View>
            <Text style={[styles.meta, { color: theme.colors.textMuted }]}>다음 확인일 · {hypothesis.nextLookDate ?? "예정 없음"}</Text>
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
  note: { fontSize: 11, lineHeight: 16 },
});
