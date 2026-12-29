import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Canvas, Circle, Path, Skia } from "@shopify/react-native-skia";
import { GlassPanel, PanelLabel } from "./aiKit";
import { calmColors } from "./uiKitModel";
import { readableFont, spherePalette } from "./designSystem";
import { loadMarketStructure, type MarketStructureLoadResult } from "./marketStructureClient";
import { type MarketStructureViewState, buildMarketStructureChart, formatKrwShort, keepLastMarketStructure, marketStructureAccessibilityLabel, marketStructureAxisText, marketStructureChartTitle, marketStructureEmptyTopText, marketStructureLeftOutText, marketStructureNotes, marketStructureOverviewCells, marketStructureViewState, marketStructureWindowText, signalCandidatesLine } from "./marketStructureModel";
import type { DashboardCredentialProvider } from "./personalPaperOperationsClient";

const REFRESH_MS = 60_000;
const NO_CREDENTIAL: DashboardCredentialProvider = async () => null;
const CHART_HEIGHT = 96;

/**
 * "시장 구조" on 지금: a per-minute traded value line and the top markets, from the server's read-only market structure projection.
 * Nothing is drawn from a guess: an unknown minute is a gap, a missing server value is "알 수 없음", an estimate says so, and an old snapshot says so.
 * Presentation only; it reads one authenticated endpoint once a minute and grants no trading permission.
 */
export function MarketStructurePanel({ baseUrl, credentialProvider, embedded = false, onState }: { readonly baseUrl: string; readonly credentialProvider?: DashboardCredentialProvider; /** Drawn inside the "시장 전체" board: no plate of its own, the numbers and the two cards flow on. */ readonly embedded?: boolean; /** Called with each new view state so the board can read the market wide number. */ readonly onState?: (state: MarketStructureViewState) => void }) {
  const [loaded, setLoaded] = useState<{ readonly result: MarketStructureLoadResult; readonly at: number } | null>(null);
  const result = loaded?.result ?? null;
  const [width, setWidth] = useState(0);
  useEffect(() => {
    let alive = true;
    // Kept per server address and session: values of another connection are never carried over.
    let last: MarketStructureLoadResult | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const next = await loadMarketStructure({ baseUrl, credentialProvider: credentialProvider ?? NO_CREDENTIAL });
      if (!alive) return;
      last = keepLastMarketStructure(last, next, Date.now());
      setLoaded({ result: last, at: Date.now() });
      timer = setTimeout(() => { void run(); }, REFRESH_MS);
    };
    void run();
    return () => { alive = false; if (timer !== undefined) clearTimeout(timer); };
  }, [baseUrl, credentialProvider]);
  const state = useMemo(() => marketStructureViewState(loaded?.result ?? null, loaded?.at ?? 0), [loaded]);
  useEffect(() => { onState?.(state); }, [state, onState]);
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
    if (embedded) return <Text style={styles.note} testID="market-structure-unknown">{state.reason}</Text>;
    return <GlassPanel style={styles.panel} testID="market-structure-unknown">
      <PanelLabel left="시장 구조" right="알 수 없음" />
      <Text style={styles.note}>{state.reason}</Text>
    </GlassPanel>;
  }
  const cells = marketStructureOverviewCells(state);
  const signalLine = signalCandidatesLine(state.signals);
  const notes = marketStructureNotes(state);
  const maxRow = state.top[0]?.valueKrw ?? 0;
  const label = `${marketStructureAccessibilityLabel(state, chart)}${cells == null ? "" : ` ${cells.map((c) => `${c.label} ${c.value}`).join(", ")}.`}`;
  const chartBlock = <>
    <View style={styles.cardHead}><Text style={styles.title}>{marketStructureChartTitle(state)}</Text>{embedded ? <Text style={styles.cardSub}>{marketStructureWindowText(state)} · {state.estimate ? "추정" : "공개 시세"}</Text> : null}</View>
    <View style={styles.chartBox} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} testID="market-structure-chart">
      {chart == null || paths == null ? null : <Canvas style={{ width, height: CHART_HEIGHT }} pointerEvents="none">
        <Path path={paths.area} color={calmColors.text} opacity={state.stale ? 0.05 : 0.1} />
        <Path path={paths.line} style="stroke" strokeWidth={1.4} strokeCap="round" strokeJoin="round" color={calmColors.text} opacity={state.stale ? 0.4 : 0.85} />
        {chart.nowX == null || chart.nowY == null ? null : <Circle cx={Math.min(chart.nowX, width - 3)} cy={chart.nowY} r={3} color={spherePalette.lime} opacity={state.stale ? 0.4 : 1} />}
      </Canvas>}
    </View>
    <Text style={styles.axis} testID="market-structure-axis">{marketStructureAxisText(chart, state)}</Text>
  </>;
  const topBlock = <>
    <View style={[styles.cardHead, embedded ? null : styles.titleGap]}><Text style={styles.title}>거래대금 상위 종목</Text><Text style={styles.cardSub}>{marketStructureLeftOutText(state)}</Text></View>
    {state.top.length === 0 ? <Text style={styles.note} testID="market-structure-top-empty">{marketStructureEmptyTopText(state)}</Text> : state.top.map((row, index) => <View key={row.id} style={styles.row} testID={`market-structure-row-${index}`}>
      <Text style={styles.rank}>{index + 1}</Text>
      <Text style={styles.name} numberOfLines={1}>{row.id.replace(/^KRW-/, "")}</Text>
      <View style={styles.barTrack}><View style={[styles.barFill, { width: `${Math.max(3, Math.round((row.valueKrw / (maxRow || 1)) * 100))}%` }]} /></View>
      <Text style={styles.value} numberOfLines={1}>{formatKrwShort(row.valueKrw) ?? "-"} · {(row.share * 100).toFixed(1)}%</Text>
    </View>)}
  </>;
  const cellsBlock = cells == null ? null : <View style={styles.cells} testID="market-structure-cells">
    {cells.map((c) => <View key={c.id} style={styles.cell} testID={`market-structure-cell-${c.id}`}>
      <Text style={styles.cellLabel} numberOfLines={1}>{c.label}</Text>
      <Text style={[styles.cellValue, c.value === "알 수 없음" ? { color: calmColors.muted } : null]} numberOfLines={1}>{c.value}</Text>
    </View>)}
  </View>;
  const tail = <>
    {signalLine == null ? null : <Text style={[styles.note, styles.signal]} testID="market-structure-signals">{signalLine}</Text>}
    {notes.length === 0 ? null : <Text style={styles.note}>{notes.join(" · ")}</Text>}
  </>;
  if (embedded) {
    return <View accessible accessibilityLabel={label} testID="market-structure-panel" style={styles.embedded}>
      {cellsBlock}
      <View style={styles.card}>{chartBlock}</View>
      <View style={styles.card}>{topBlock}</View>
      {tail}
    </View>;
  }
  return <GlassPanel style={styles.panel} testID="market-structure-panel">
    <View accessible accessibilityLabel={label}>
      <PanelLabel left="시장 구조" right={state.estimate ? "추정 · 공개 시세" : "공개 시세"} />
      {cellsBlock}
      {chartBlock}
      {topBlock}
      {tail}
    </View>
  </GlassPanel>;
}

const styles = StyleSheet.create({
  panel: { marginHorizontal: 14, marginTop: 14 },
  embedded: { gap: 10 },
  card: { padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: calmColors.line },
  cardHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  cardSub: { color: calmColors.muted, fontSize: readableFont(12) },
  cells: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  cell: { flexBasis: "47%", flexGrow: 1, minWidth: 0, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: calmColors.line },
  cellLabel: { color: calmColors.muted, fontSize: readableFont(12) },
  cellValue: { color: calmColors.text, fontSize: readableFont(15), fontWeight: "600", marginTop: 2, fontVariant: ["tabular-nums"] },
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
  // flexShrink 0: at a large font scale the bar gives way, the digits are never cut off with an ellipsis.
  value: { color: calmColors.muted, fontSize: readableFont(12), fontVariant: ["tabular-nums"], minWidth: 96, flexShrink: 0, textAlign: "right" },
});
