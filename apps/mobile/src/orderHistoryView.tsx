import { serverErrorCopy } from "./serverErrorCopy";
import { monitorValue } from "./monitorCopy";
import { krwPrice } from "./krwPrice";
import { AiShell, GlassPanel, PanelLabel } from "./aiKit";
import { plainScreenChip } from "./stageTraceModel";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { NusaButton, NusaTextField, StatusChip } from "./components";
import { InlineNotice, ScreenHeader, SegmentedControl } from "./uxPrimitives";
import { useTheme } from "./ThemeProvider";
import { CommissioningLabel } from "./commissioningLabel";
import { buildOrderHistoryViewModel, type OrderHistoryFilter, type OrderHistoryPeriod, type OrderHistorySort } from "./orderHistory";
import { labelFont, readableFont } from "./designSystem";
import { mapPersonalPaperClosedTrades, type HistoryTrade } from "./tradeHistoryJournalScreen";
import type { PersonalPaperClosedTradeProjection } from "./personalPaperOperationsClient";

interface OrderHistoryViewProps { readonly rawOrders: readonly unknown[] | null; readonly closedTrades: readonly PersonalPaperClosedTradeProjection[] | undefined; readonly orderHistoryTruncationPossible: boolean; readonly error: string | null; readonly refreshing: boolean; readonly onRefresh: () => void; }
const filters: readonly OrderHistoryFilter[] = ["ALL", "FILLED", "CANCELLED"];
const sorts: readonly OrderHistorySort[] = ["TIME_DESC", "TIME_ASC", "PRICE_DESC", "QUANTITY_DESC"];
const periods: readonly OrderHistoryPeriod[] = ["ALL", "TODAY", "7D", "30D"];
const filterLabels: Readonly<Record<OrderHistoryFilter, string>> = { ALL: "전체", FILLED: "체결", CANCELLED: "취소" };
const sortLabels: Readonly<Record<OrderHistorySort, string>> = { TIME_DESC: "최신순", TIME_ASC: "오래된순", PRICE_DESC: "가격순", QUANTITY_DESC: "수량순" };
const periodLabels: Readonly<Record<OrderHistoryPeriod, string>> = { ALL: "전체", TODAY: "오늘", "7D": "7일", "30D": "30일" };
const filterItems = filters.map((key) => ({ key, label: filterLabels[key] }));
const periodItems = periods.map((key) => ({ key, label: periodLabels[key] }));
const sortItems = sorts.map((key) => ({ key, label: sortLabels[key] }));
const HEAD_TEXT = { eyebrow: "PAPER 주문 기록", title: "주문 이력", description: "서버가 제공한 PAPER 주문·체결 기록만 검색하고 필터링합니다." } as const;
function money(value: number): string { return `₩${Math.round(value).toLocaleString("ko-KR")}`; }
function signedMoney(value: number): string { return `${value > 0 ? "+" : value < 0 ? "-" : ""}${money(Math.abs(value))}`; }

function OrderRow({ order, last }: Readonly<{ order: ReturnType<typeof buildOrderHistoryViewModel>["orders"][number]; last: boolean }>) {
  const { theme } = useTheme();
  const statusTone = order.status === "FILLED" ? "success" : order.status === "CANCELLED" ? "warning" : "danger";
  const sideTone = order.side === "BUY" ? theme.colors.success : theme.colors.warning;
  return <View testID={`order-history-${order.id}`} style={[styles.orderRow, !last && { borderBottomColor: theme.colors.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
    <View style={styles.rowHeader}><View style={styles.marketBlock}><View style={styles.marketLine}><Text style={[styles.market, { color: theme.colors.text }]}>{order.market}</Text><Text style={[styles.side, { color: sideTone }]}>{monitorValue(order.side)}</Text></View><Text style={[styles.meta, { color: theme.colors.textMuted }]}>{new Date(order.filledAt).toLocaleString("ko-KR")}</Text></View><StatusChip label={monitorValue(order.status)} tone={statusTone} /></View>
    <View style={styles.rowMetrics}><View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>수량</Text><Text style={[styles.metricValue, { color: theme.colors.text }]}>{order.quantity}</Text></View><View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>체결가</Text><Text style={[styles.metricValue, { color: theme.colors.text }]}>{krwPrice(order.price)}</Text></View><View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>수수료</Text><Text style={[styles.metricValueSmall, { color: theme.colors.text }]}>{money(order.fee)}</Text></View></View>
    {order.commissioning ? <CommissioningLabel /> : null}
    <Text style={[styles.orderId, { color: theme.colors.textMuted }]}>#{order.id}</Text>
    {order.fills.length > 1 ? <View style={styles.fills}><Text style={[styles.fillLabel, { color: theme.colors.textMuted }]}>체결 {order.fills.length}건</Text>{order.fills.map((fill) => <Text key={fill.id} style={[styles.fill, { color: theme.colors.textMuted }]} testID={`fill-detail-${fill.id}`}>{fill.quantity} @ {krwPrice(fill.price)}</Text>)}</View> : null}
  </View>;
}

function ClosedTradeRow({ trade, last }: Readonly<{ trade: HistoryTrade; last: boolean }>) {
  const { theme } = useTheme();
  return <View testID={`closed-trade-${trade.id}`} style={[styles.tradeRow, !last && { borderBottomColor: theme.colors.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
    <View style={styles.rowHeader}><View style={styles.marketBlock}><Text style={[styles.market, { color: theme.colors.text }]}>{trade.symbol}</Text><Text style={[styles.meta, { color: theme.colors.textMuted }]}>{new Date(trade.timestamp).toLocaleString("ko-KR")} · {trade.strategy ?? "전략 알 수 없음"}</Text></View><StatusChip label="체결" tone="success" /></View>
    <View style={styles.rowMetrics}>
      <View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>진입가</Text><Text style={[styles.metricValueSmall, { color: theme.colors.text }]}>{krwPrice(trade.entryPrice)}</Text></View>
      <View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>청산가</Text><Text style={[styles.metricValueSmall, { color: theme.colors.text }]}>{krwPrice(trade.exitPrice)}</Text></View>
      <View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>수량</Text><Text style={[styles.metricValueSmall, { color: theme.colors.text }]}>{trade.quantity}</Text></View>
      <View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>실현 손익</Text><Text style={[styles.metricValueSmall, { color: trade.pnl === 0 ? theme.colors.text : trade.pnl < 0 ? theme.colors.danger : theme.colors.success }]}>{signedMoney(trade.pnl)}</Text></View>
      <View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>수수료</Text><Text style={[styles.metricValueSmall, { color: theme.colors.text }]}>{money(trade.fees)}</Text></View>
      <View style={styles.metric}><Text style={[styles.metricLabel, { color: theme.colors.textMuted }]}>R 배수</Text><Text style={[styles.metricValueSmall, { color: theme.colors.text }]}>{trade.rMultiple == null ? "알 수 없음" : String(trade.rMultiple)}</Text></View>
    </View>
  </View>;
}

export function OrderHistoryView(props: OrderHistoryViewProps) {
  return <AiShell chip={plainScreenChip("MORE")}><OrderHistoryBody {...props} /></AiShell>;
}

function OrderHistoryBody({ rawOrders, closedTrades, orderHistoryTruncationPossible, error, refreshing, onRefresh }: OrderHistoryViewProps) {
  const { theme } = useTheme();
  const [query, setQuery] = useState(""); const [filter, setFilter] = useState<OrderHistoryFilter>("ALL"); const [sort, setSort] = useState<OrderHistorySort>("TIME_DESC"); const [page, setPage] = useState(1); const [period, setPeriod] = useState<OrderHistoryPeriod>("ALL");
  const model = useMemo(() => buildOrderHistoryViewModel({ rawOrders, query, filter, sort, page, period }), [filter, page, period, query, rawOrders, sort]);
  const mappedClosedTrades = useMemo(() => closedTrades === undefined ? undefined : mapPersonalPaperClosedTrades(closedTrades), [closedTrades]);
  const setFilterAndReset = (next: OrderHistoryFilter) => { setFilter(next); setPage(1); };
  const setSortAndReset = (next: OrderHistorySort) => { setSort(next); setPage(1); };
  const setPeriodAndReset = (next: OrderHistoryPeriod) => { setPeriod(next); setPage(1); };

  // Error and empty states keep the head; loading stays bare.
  const emptyHead = <ScreenHeader sphere {...HEAD_TEXT} />;
  if (error) return <View style={styles.stateTop} testID="order-history-error">{emptyHead}<View style={styles.stateInner}><InlineNotice title="주문 이력을 표시할 수 없습니다" detail={serverErrorCopy(error)} tone="danger" /><NusaButton label="다시 불러오기" onPress={onRefresh} /></View></View>;
  if (model.state === "LOADING") return <View style={styles.state} testID="order-history-loading"><ActivityIndicator color={theme.colors.primary} /><Text style={[styles.stateTitle, { color: theme.colors.text }]}>주문 이력을 불러오는 중</Text></View>;
  if (model.state === "ERROR") return <View style={styles.stateTop} testID="order-history-error">{emptyHead}<View style={styles.stateInner}><InlineNotice title="주문 데이터 오류" detail="서버가 보낸 주문 기록의 형식이 올바르지 않아 표시하지 않았습니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." tone="danger" /></View></View>;
  return <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl tintColor={theme.colors.primary} refreshing={refreshing} onRefresh={onRefresh} />} testID="order-history-screen">
    <ScreenHeader sphere {...HEAD_TEXT} statusLabel={`${model.state === "READY" ? model.total : 0}건`} statusTone="neutral" />
    {orderHistoryTruncationPossible ? <InlineNotice title="일부 오래된 주문이 포함되지 않았을 수 있어요" detail="최근 주문을 우선 표시합니다. 전체 주문 기록은 서버 응답 한도에 따라 달라질 수 있습니다." tone="warning" testID="order-history-truncation-note" /> : null}
    {rawOrders?.length === 0 ? <View testID="order-history-empty"><InlineNotice title="아직 주문이 없습니다" detail="완료된 PAPER 주문이 생기면 이 화면에 표시됩니다." tone="info" /><NusaButton label="다시 불러오기" onPress={onRefresh} /></View> : <>
      <NusaTextField label="주문 검색" value={query} onChangeText={(value) => { setQuery(value); setPage(1); }} placeholder="시장 또는 주문 ID" testID="order-history-search" />
      <View style={styles.controlGrid}><View style={styles.controlGroup}><Text style={[styles.controlLabel, { color: theme.colors.textMuted }]}>상태</Text><SegmentedControl items={filterItems} selectedKey={filter} onChange={(key) => setFilterAndReset(key as OrderHistoryFilter)} testID="order-history-filters" /></View><View style={styles.controlGroup}><Text style={[styles.controlLabel, { color: theme.colors.textMuted }]}>기간</Text><SegmentedControl items={periodItems} selectedKey={period} onChange={(key) => setPeriodAndReset(key as OrderHistoryPeriod)} testID="order-history-periods" /></View></View>
      <View style={styles.controlGroup}><Text style={[styles.controlLabel, { color: theme.colors.textMuted }]}>정렬</Text><SegmentedControl items={sortItems} selectedKey={sort} onChange={(key) => setSortAndReset(key as OrderHistorySort)} testID="order-history-sorts" /></View>
      {model.state === "EMPTY" ? <InlineNotice title="조건에 맞는 주문이 없습니다" detail="검색어를 지우거나 상태·기간을 바꿔 보세요." tone="info" testID="order-history-no-match" /> : <>
      <View style={styles.list} testID="order-history-list">{model.orders.map((order, index) => <OrderRow key={order.id} order={order} last={index === model.orders.length - 1} />)}</View>
      <View style={styles.pagination} testID="order-history-pagination"><NusaButton label="이전" disabled={model.page <= 1} onPress={() => setPage((value) => Math.max(1, value - 1))} tone="neutral" /><Text style={[styles.meta, { color: theme.colors.textMuted }]}>{model.page} / {model.pageCount} 페이지</Text><NusaButton label="다음" disabled={model.page >= model.pageCount} onPress={() => setPage((value) => Math.min(model.pageCount, value + 1))} tone="neutral" /></View></>}
    </>}
    <GlassPanel testID="closed-trade-history"><PanelLabel left="서버 거래 내역" right={mappedClosedTrades === undefined ? "알 수 없음" : `${mappedClosedTrades.length}건`} />
      {mappedClosedTrades === undefined ? <InlineNotice title="서버가 값을 주지 않아요" detail="완전한 서버 거래 기록이 준비되면 이곳에 표시됩니다." tone="warning" testID="closed-trades-unknown" /> : mappedClosedTrades.length === 0 ? <InlineNotice title="기록 없음" detail="서버가 기록된 종료 거래가 없다고 응답했습니다." tone="info" testID="closed-trades-empty" /> : mappedClosedTrades.map((trade, index) => <ClosedTradeRow key={trade.id} trade={trade} last={index === mappedClosedTrades.length - 1} />)}
    </GlassPanel>
  </ScrollView>;
}

const styles = StyleSheet.create({ content: { paddingHorizontal: 20, paddingTop: 20, gap: 16, paddingBottom: 40, width: "100%", maxWidth: 920, alignSelf: "center" }, state: { flex: 1, justifyContent: "center", padding: 20, gap: 14, alignItems: "center" }, stateTop: { flex: 1, padding: 20, gap: 16, width: "100%", maxWidth: 920, alignSelf: "center" }, stateInner: { width: "100%", maxWidth: 720, gap: 12 }, stateTitle: { fontSize: 18, fontWeight: "700" }, meta: { fontSize: readableFont(11), lineHeight: 17, marginTop: 3 }, controlGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12 }, controlGroup: { flexGrow: 1, flexBasis: 300, gap: 7 }, controlLabel: { fontSize: labelFont(10), lineHeight: 15, fontWeight: "500", letterSpacing: 1.0 }, list: { marginTop: 4 }, orderRow: { paddingVertical: 17, gap: 11 }, tradeRow: { paddingVertical: 14, gap: 11 }, rowHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }, marketBlock: { gap: 1 }, marketLine: { flexDirection: "row", alignItems: "baseline", gap: 8 }, market: { fontSize: 19, lineHeight: 25, fontWeight: "500", letterSpacing: -0.35 }, side: { fontSize: labelFont(11), lineHeight: 16, fontWeight: "500", letterSpacing: 0.6 }, rowMetrics: { flexDirection: "row", flexWrap: "wrap", gap: 18 }, metric: { minWidth: 92, flexGrow: 1 }, metricLabel: { fontSize: labelFont(10), lineHeight: 15, fontWeight: "700", letterSpacing: 0.7 }, metricValue: { marginTop: 3, fontSize: 17, lineHeight: 22, fontWeight: "700", fontVariant: ["tabular-nums"] }, metricValueSmall: { marginTop: 3, fontSize: 14, lineHeight: 21, fontWeight: "700", fontVariant: ["tabular-nums"] }, orderId: { fontSize: readableFont(10), lineHeight: 17, fontVariant: ["tabular-nums"] }, fills: { gap: 2 }, fillLabel: { fontSize: readableFont(10), lineHeight: 17, fontWeight: "500" }, fill: { fontSize: readableFont(11), lineHeight: 17, fontVariant: ["tabular-nums"] }, pagination: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 8 } });
