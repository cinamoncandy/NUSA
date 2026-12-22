import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Canvas, Circle, Path, Skia } from "@shopify/react-native-skia";
import { GlassPanel, PanelLabel } from "./aiKit";
import { calmColors } from "./uiKitModel";
import { readableFont, spherePalette } from "./designSystem";
import { loadMarketStructure, type MarketStructureLoadResult } from "./marketStructureClient";
import { buildMarketStructureChart, formatKrwShort, marketStructureViewState, signalCandidatesLine } from "./marketStructureModel";
import type { DashboardCredentialProvider } from "./personalPaperOperationsClient";

const REFRESH_MS = 60_000;
const NO_CREDENTIAL: DashboardCredentialProvider = async () => null;
const CHART_HEIGHT = 96;

/**
 * "시장 구조" on 지금: a per-minute traded value line and the top markets, from the server's read-only market structure projection.
 * Nothing is drawn from a guess: an unknown minute is a gap, a missing server value is "알 수 없음", an estimate says so, and an old snapshot says so.
 * Presentation only; it reads one authenticated endpoint once a minute and grants no trading permission.
 */
export function MarketStructurePanel({ baseUrl, credentialProvider }: { readonly baseUrl: string; readonly credentialProvider?: DashboardCredentialProvider }) {
  const [result, setResult] = useState<MarketStructureLoadResult | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const next = await loadMarketStructure({ baseUrl, credentialProvider: credentialProvider ?? NO_CREDENTIAL });
      if (!alive) return;
      setResult(next);
      timer = setTimeout(() => { void run(); }, REFRESH_MS);
    };
    void run();
    return () => { alive = false; if (timer !== undefined) clearTimeout(timer); };
  }, [baseUrl, credentialProvider]);
  const state = useMemo(() => marketStructureViewState(result, Date.now()), [result]);
  const chart = useMemo(() => (state.kind === "READY" && width > 0 ? buildMarketStructureChart(state.series, width, CHART_HEIGHT) : null), [state, width]);
  const paths = useMemo(() => {
    if (chart == null) return null;
    const line = Skia.Path.Make(), area = Skia.Path.Make();
    for (const run of chart.runs) {
      run.forEach((p, i) => { if (i === 0) line.moveTo(p.x, p.y); else line.lineTo(p.x, p.y); });
      const first = run[0], last = run[run.length - 1];
      if (first != null && last != null && run.length > 1) {
        area.moveTo(first.x, chart.baselineY);
        run.forEach((p) => area.lineTo(p.x, p.y));
        area.lineTo(last.x, chart.baselineY);
        area.close();
      }
    }
    return { line, area };
  }, [chart]);

  // Not connected yet: the screen already asks for the connection, so this panel stays out of the way.
  if (result != null && result.status === "NOT_CONFIGURED") return null;
  if (state.kind === "UNKNOWN") {
    return <GlassPanel style={styles.panel} testID="market-structure-unknown">
      <PanelLabel left="시장 구조" right="알 수 없음" />
      <Text style={styles.note}>{state.reason}</Text>
    </GlassPanel>;
  }
  const signalLine = signalCandidatesLine(state.signals);
  const notes: string[] = [];
  if (state.estimate) notes.push("분당 값은 하루 누적 거래대금의 차이로 계산한 추정이에요");
  if (state.partial) notes.push("일부 구간은 아직 기록이 없어요");
  if (state.stale) notes.push("마지막 갱신이 3분을 넘었어요");
  const maxRow = state.top[0]?.valueKrw ?? 0;
  const label = `시장 구조. 분당 거래대금 선 그래프${chart == null ? "" : `, 최대 ${formatKrwShort(chart.maxKrw) ?? "알 수 없음"}`}. 상위 종목 ${state.top.map((r) => r.id.replace(/^KRW-/, "")).join(", ") || "없음"}`;
  return <GlassPanel style={styles.panel} testID="market-structure-panel">
    <View accessible accessibilityLabel={label}>
      <PanelLabel left="시장 구조" right={state.estimate ? "추정 · 공개 시세" : "공개 시세"} />
      <Text style={styles.title}>분당 거래대금</Text>
      <View style={styles.chartBox} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} testID="market-structure-chart">
        {chart == null || paths == null ? null : <Canvas style={{ width, height: CHART_HEIGHT }} pointerEvents="none">
          <Path path={paths.area} color={calmColors.text} opacity={state.stale ? 0.05 : 0.1} />
          <Path path={paths.line} style="stroke" strokeWidth={1.4} strokeCap="round" strokeJoin="round" color={calmColors.text} opacity={state.stale ? 0.4 : 0.85} />
          {chart.nowX == null ? null : <Circle cx={Math.min(chart.nowX, width - 3)} cy={chart.runs[chart.runs.length - 1]?.[chart.runs[chart.runs.length - 1]!.length - 1]?.y ?? chart.baselineY} r={3} color={spherePalette.lime} opacity={state.stale ? 0.4 : 1} />}
        </Canvas>}
      </View>
      <Text style={styles.axis}>{chart == null ? "" : `최대 ${formatKrwShort(chart.maxKrw) ?? "알 수 없음"} · 오른쪽 끝이 지금`}</Text>
      <Text style={[styles.title, styles.titleGap]}>거래대금 상위 종목</Text>
      {state.top.length === 0 ? <Text style={styles.note}>아직 거래가 기록된 종목이 없어요.</Text> : state.top.map((row, index) => <View key={row.id} style={styles.row} testID={`market-structure-top-${index}`}>
        <Text style={styles.rank}>{index + 1}</Text>
        <Text style={styles.name} numberOfLines={1}>{row.id.replace(/^KRW-/, "")}</Text>
        <View style={styles.barTrack}><View style={[styles.barFill, { width: `${Math.max(3, Math.round((row.valueKrw / (maxRow || 1)) * 100))}%` }]} /></View>
        <Text style={styles.value} numberOfLines={1}>{formatKrwShort(row.valueKrw) ?? "-"} · {(row.share * 100).toFixed(1)}%</Text>
      </View>)}
      {signalLine == null ? null : <Text style={[styles.note, styles.signal]} testID="market-structure-signals">{signalLine}</Text>}
      {notes.length === 0 ? null : <Text style={styles.note}>{notes.join(" · ")}</Text>}
    </View>
  </GlassPanel>;
}

const styles = StyleSheet.create({
  panel: { marginHorizontal: 14, marginTop: 14 },
  title: { color: calmColors.text, fontSize: readableFont(14), fontWeight: "600", marginTop: 6 },
  titleGap: { marginTop: 16 },
  chartBox: { width: "100%", height: CHART_HEIGHT, marginTop: 8 },
  axis: { color: calmColors.muted, fontSize: readableFont(11), marginTop: 2 },
  signal: { color: calmColors.text },
  note: { color: calmColors.muted, fontSize: readableFont(12), lineHeight: 18, marginTop: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8, minHeight: 24 },
  rank: { width: 14, color: calmColors.muted, fontSize: readableFont(12), fontVariant: ["tabular-nums"] },
  name: { width: 64, color: calmColors.text, fontSize: readableFont(13), fontWeight: "600" },
  barTrack: { flex: 1, height: 5, borderRadius: 3, backgroundColor: calmColors.line, overflow: "hidden" },
  barFill: { height: 5, borderRadius: 3, backgroundColor: calmColors.text, opacity: 0.8 },
  value: { color: calmColors.muted, fontSize: readableFont(12), fontVariant: ["tabular-nums"], minWidth: 96, textAlign: "right" },
});
