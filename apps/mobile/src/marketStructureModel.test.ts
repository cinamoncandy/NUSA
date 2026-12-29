import assert from "node:assert/strict";
import test from "node:test";
import { buildMarketStructureSnapshot } from "../../../packages/contracts/src/marketStructureBuilder";
import type { MarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import { MARKET_STRUCTURE_MAX_REACTIONS, buildMarketStructureChart, formatKrwShort, marketStructureNowStat, marketStructureOverviewCells, marketStructureAccessibilityLabel, marketStructureAxisText, marketStructureChartTitle, marketStructureLeftOutText, marketStructureWindowText, keepLastMarketStructure, MARKET_STRUCTURE_KEEP_MS, marketStructureEmptyTopText, marketStructureNotes, marketStructureViewState, newMarketStructureReactionKeys, signalCandidatesLine } from "./marketStructureModel";

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 21, 3, 0, 30);
const FIRST = Math.floor(NOW / MIN) * MIN - 59 * MIN;
const trade = (ago: number, price = 1_000, volume = 1, side = "BID") => ({ tradedAtMs: NOW - ago, price, volume, side });
const ready = (snapshot: MarketStructureSnapshot) => ({ status: "READY" as const, snapshot });
const snap = (nowMs: number, trades: ReturnType<typeof trade>[]) =>
  buildMarketStructureSnapshot({ nowMs, markets: [{ id: "KRW-AAA", recordedFromMs: FIRST, trades }, { id: "KRW-BBB", recordedFromMs: FIRST, trades: [] }] });

test("no result and failed results are UNKNOWN with the reason, never invented data", () => {
  assert.equal(marketStructureViewState(null, NOW).kind, "UNKNOWN");
  const failed = marketStructureViewState({ status: "UNAVAILABLE", reason: "서버에 아직 시장 구조 값이 없습니다." }, NOW);
  assert.equal(failed.kind === "UNKNOWN" ? failed.reason : "", "서버에 아직 시장 구조 값이 없습니다.");
  assert.equal(marketStructureViewState({ status: "NOT_CONFIGURED", reason: "x" }, NOW).kind, "UNKNOWN");
});

test("the minute series sums known market values and keeps unknown minutes null, never zero", () => {
  const snapshot = buildMarketStructureSnapshot({
    nowMs: NOW,
    markets: [
      { id: "KRW-AAA", recordedFromMs: FIRST + 10 * MIN, trades: [trade(1_000, 2_000, 1)] },
      { id: "KRW-BBB", recordedFromMs: FIRST + 20 * MIN, trades: [trade(1_000, 3_000, 1)] },
    ],
  });
  const state = marketStructureViewState(ready(snapshot), NOW);
  assert.equal(state.kind, "READY");
  if (state.kind !== "READY") return;
  assert.equal(state.series.length, 60);
  assert.equal(state.series[0]?.valueKrw, null, "no market has a record yet");
  assert.equal(state.series[10]?.valueKrw, 0, "one market recorded, no trade");
  assert.equal(state.series[59]?.valueKrw, 5_000, "both markets traded in the newest minute");
  assert.equal(state.partial, true);
});

test("the top list leaves out stablecoins, orders by value and shares sum over the listed markets only", () => {
  const snapshot = buildMarketStructureSnapshot({
    nowMs: NOW,
    markets: [
      { id: "KRW-USDT", recordedFromMs: FIRST, trades: [trade(1_000, 9_000_000, 1)] },
      { id: "KRW-AAA", recordedFromMs: FIRST, trades: [trade(1_000, 3_000, 1)] },
      { id: "KRW-BBB", recordedFromMs: FIRST, trades: [trade(1_000, 1_000, 1)] },
      { id: "KRW-CCC", recordedFromMs: FIRST, trades: [] },
    ],
  });
  const state = marketStructureViewState(ready(snapshot), NOW);
  assert.equal(state.kind, "READY");
  if (state.kind !== "READY") return;
  assert.deepEqual(state.top.map((row) => row.id), ["KRW-AAA", "KRW-BBB"]);
  assert.equal(state.top[0]?.share, 0.75);
  assert.equal(state.top.reduce((sum, row) => sum + row.share, 0), 1);
});

test("a snapshot older than 3 minutes is stale even if the server said OK, and an estimate basis is carried", () => {
  const state = marketStructureViewState(ready(snap(NOW, [trade(1_000)])), NOW + 200_000);
  assert.equal(state.kind === "READY" && state.stale, true);
  const estimate: MarketStructureSnapshot = {
    schemaVersion: 1, asOfMs: NOW, windowMinutes: 60, status: "PARTIAL", basis: "TICKER_DELTA_ESTIMATE",
    markets: [{ id: "KRW-AAA", rank: 1, tradeCount: null, valueKrw: 5_000_000, lastTradeAtMs: null }],
    minutes: Array.from({ length: 60 }, (_, i) => ({ t: FIRST + i * MIN, counts: [null], valuesKrw: [i === 59 ? 5_000_000 : null] })),
    grains: [{ m: 0, agoMs: 30_000, v: 2, side: null }],
  };
  const e = marketStructureViewState(ready(estimate), NOW);
  assert.equal(e.kind === "READY" && e.estimate, true);
});

test("only genuinely new grains react, capped at 6, with no burst on first load or when stale, and no renumbering of older grains", () => {
  const before = marketStructureViewState(ready(snap(NOW, [trade(5_000), trade(6_000)])), NOW);
  const later = NOW + 5_000;
  const after = marketStructureViewState(ready(snap(later, [{ tradedAtMs: later - 500, price: 1_000, volume: 1, side: "BID" }, trade(5_000), trade(6_000)])), later);
  assert.equal(newMarketStructureReactionKeys(before, after).length, 1, "exactly the new trade reacts");
  const many = marketStructureViewState(ready(snap(later, Array.from({ length: 40 }, (_, i) => ({ tradedAtMs: later - 100 - i * 1_000, price: 1_000, volume: 1, side: "BID" })))), later);
  assert.equal(newMarketStructureReactionKeys(before, many).length, MARKET_STRUCTURE_MAX_REACTIONS);
  assert.deepEqual(newMarketStructureReactionKeys(null, after), []);
  assert.deepEqual(newMarketStructureReactionKeys({ kind: "UNKNOWN", reason: "x" }, after), []);
  const staleNext = marketStructureViewState(ready(snap(later, [trade(100)])), later + 400_000);
  assert.deepEqual(newMarketStructureReactionKeys(before, staleNext), []);
});

test("the chart plots known minutes in runs, breaks the line at an unknown minute, and never turns unknown into zero", () => {
  const series = [{ t: 0, valueKrw: 100 }, { t: 60_000, valueKrw: 300 }, { t: 120_000, valueKrw: null }, { t: 180_000, valueKrw: 0 }, { t: 240_000, valueKrw: 150 }];
  const chart = buildMarketStructureChart(series, 400, 100, 10);
  assert.equal(chart.runs.length, 2, "the unknown minute splits the line");
  assert.equal(chart.runs[0]?.length, 2);
  assert.equal(chart.runs[1]?.length, 2);
  assert.equal(chart.maxKrw, 300);
  assert.equal(chart.runs[0]?.[1]?.y, 10, "the maximum sits at the top padding");
  assert.equal(chart.runs[1]?.[0]?.y, chart.baselineY, "a real zero sits on the baseline");
  assert.equal(chart.nowX, 400);
  assert.equal(chart.runs[0]?.[0]?.x, 0);
  const empty = buildMarketStructureChart([], 400, 100);
  assert.deepEqual(empty.runs, []);
  assert.equal(empty.nowX, null);
  const allUnknown = buildMarketStructureChart([{ t: 0, valueKrw: null }, { t: 1, valueKrw: null }], 400, 100);
  assert.deepEqual(allUnknown.runs, []);
});

test("short KRW amounts read in 억원 or 만원 and refuse junk", () => {
  assert.equal(formatKrwShort(1_680_000_000), "16.8억원");
  assert.equal(formatKrwShort(25_000_000_000), "250억원");
  assert.equal(formatKrwShort(45_000_000), "4,500만원");
  assert.equal(formatKrwShort(0), "0만원");
  assert.equal(formatKrwShort(3_000), "1만원 미만", "a small value is not a zero");
  assert.equal(formatKrwShort(99_999_000), "1.0억원", "never 10,000만원");
  for (const bad of [null, Number.NaN, -1, Number.POSITIVE_INFINITY]) assert.equal(formatKrwShort(bad), null);
});

test("signal candidates line never says opportunity or beat cost, and is null when the server reports nothing", () => {
  assert.equal(signalCandidatesLine(null), null);
  assert.equal(signalCandidatesLine({ evaluated: 0, candidates: 0, top: null }), "신호를 계산할 수 있는 종목이 아직 없어요");
  assert.equal(signalCandidatesLine({ evaluated: 281, candidates: 17, top: "KRW-XRP" }), "신호 후보 17개 / 281종목 · 비용 검증 전 · 1순위 XRP");
  assert.equal(signalCandidatesLine({ evaluated: 5, candidates: 0, top: null }), "신호 후보 0개 / 5종목 · 비용 검증 전");
  for (const s of [signalCandidatesLine({ evaluated: 9, candidates: 2, top: "KRW-AAA" }), signalCandidatesLine({ evaluated: 0, candidates: 0, top: null })]) assert.doesNotMatch(s ?? "", /기회|넘은|수익/);
});

test("the view state carries the server's signals and stays null without them", () => {
  const base = snap(NOW, [trade(10_000)]);
  const without = marketStructureViewState(ready(base), NOW);
  assert.equal(without.kind === "READY" ? without.signals : "x", null);
  const withSignals = marketStructureViewState(ready({ ...base, signals: { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 10, candidates: 3, top: "KRW-AAA" } }), NOW);
  assert.deepEqual(withSignals.kind === "READY" ? withSignals.signals : null, { evaluated: 10, candidates: 3, top: "KRW-AAA" });
});

// All inputs below are synthetic and exist only to exercise the screen states. They are not market data.
const readyOf = (snapshot: MarketStructureSnapshot, now: number) => {
  const state = marketStructureViewState(ready(snapshot), now);
  assert.equal(state.kind, "READY");
  return state as Extract<typeof state, { kind: "READY" }>;
};
const syntheticSnapshot = (over: Partial<MarketStructureSnapshot> & { valuesKrw?: (number | null)[][]; marketValues?: number[] }): MarketStructureSnapshot => {
  const t0 = Math.floor(NOW / MIN) * MIN - 4 * MIN;
  const markets = ["KRW-AAA", "KRW-BBB"].map((id, i) => ({ id, rank: i + 1, tradeCount: null, valueKrw: over.marketValues?.[i] ?? 0, lastTradeAtMs: null }));
  const rows = over.valuesKrw ?? [[null, null], [null, null], [null, null], [null, null], [null, null]];
  const minutes = rows.map((v, i) => ({ t: t0 + i * MIN, counts: [null, null] as (number | null)[], valuesKrw: v }));
  return { schemaVersion: 1, asOfMs: NOW, windowMinutes: minutes.length, status: "PARTIAL", basis: "TICKER_DELTA_ESTIMATE", markets, minutes, grains: [], ...(over.signals ? { signals: over.signals } : {}), ...(over.status ? { status: over.status } : {}) };
};

test("the now marker is only drawn when the newest minute is known, and sits on that minute's own value", () => {
  const known = buildMarketStructureChart([{ t: 0, valueKrw: 100 }, { t: 1, valueKrw: 300 }, { t: 2, valueKrw: 200 }], 400, 100, 10);
  assert.equal(known.nowX, 400);
  assert.equal(known.nowY, known.runs[0]?.[2]?.y);
  // The newest minute is unknown: an older known minute must not be shown as "now".
  const gapAtEnd = buildMarketStructureChart([{ t: 0, valueKrw: 100 }, { t: 1, valueKrw: 300 }, { t: 2, valueKrw: null }], 400, 100, 10);
  assert.equal(gapAtEnd.nowX, null);
  assert.equal(gapAtEnd.nowY, null);
  assert.equal(gapAtEnd.runs[0]?.length, 2, "the known minutes are still drawn");
  assert.equal(buildMarketStructureChart([], 400, 100).nowY, null);
  // A single known minute sits at the middle.
  const one = buildMarketStructureChart([{ t: 0, valueKrw: 50 }], 400, 100, 10);
  assert.equal(one.nowX, 200);
  assert.ok(one.nowY !== null);
});

test("an axis with no known minute says unknown, a real zero says zero, and an unknown newest minute is named", () => {
  const live = readyOf(syntheticSnapshot({}), NOW);
  assert.equal(marketStructureAxisText(null, live), "");
  const unknown = marketStructureAxisText(buildMarketStructureChart([{ t: 0, valueKrw: null }, { t: 1, valueKrw: null }], 400, 100), live);
  assert.match(unknown, /알 수 없음/);
  assert.doesNotMatch(unknown, /최대/, "never claims a maximum it does not have");
  const zero = marketStructureAxisText(buildMarketStructureChart([{ t: 0, valueKrw: 0 }, { t: 1, valueKrw: 0 }], 400, 100), live);
  assert.equal(zero, "최대 0만원 · 오른쪽 끝이 지금", "a recorded zero is a real zero");
  const gap = marketStructureAxisText(buildMarketStructureChart([{ t: 0, valueKrw: 5e8 }, { t: 1, valueKrw: null }], 400, 100), live);
  assert.match(gap, /가장 최근 분은 아직 알 수 없어요/);
  assert.doesNotMatch(gap, /오른쪽 끝이 지금/);
});

test("screen states: no value yet, real zero, partial, stale and an empty top list are told apart", () => {
  // Collecting: every minute unknown, so the server's market totals are 0 only because nothing is known yet.
  const collecting = readyOf(syntheticSnapshot({}), NOW);
  assert.equal(collecting.top.length, 0);
  assert.equal(collecting.partial, true);
  assert.match(marketStructureEmptyTopText(collecting), /집계 중/);
  assert.match(marketStructureEmptyTopText(collecting), /알 수 없음/);
  // Complete and genuinely zero: the top list is empty because nothing traded, which is a different sentence.
  const quiet = readyOf(syntheticSnapshot({ status: "OK", valuesKrw: [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]] }), NOW);
  assert.equal(quiet.partial, false);
  assert.match(marketStructureEmptyTopText(quiet), /거래가 기록된 종목이 없어요/);
  assert.doesNotMatch(marketStructureEmptyTopText(quiet), /집계 중/);
  // Old snapshot: marked stale from 3 minutes.
  const old = readyOf(syntheticSnapshot({}), NOW + 4 * MIN);
  assert.equal(old.stale, true);
  assert.ok(marketStructureNotes(old).includes("마지막 갱신이 3분을 넘었어요 (12:00 값)"), "the time of the values is said");
  assert.equal(marketStructureAxisText(buildMarketStructureChart([{ t: 0, valueKrw: 5e8 }], 400, 100), old), "최대 5.0억원 · 오른쪽 끝은 12:00", "old values never end at now");
  assert.ok(!marketStructureNotes(collecting).some((n) => n.includes("3분을 넘었어요")));
});

test("the share caveat appears with the top list, and the screen reader label carries every caveat, value and share", () => {
  const withTop = readyOf(syntheticSnapshot({ marketValues: [3e8, 1e8], valuesKrw: [[1e8, 1e8], [1e8, null], [null, null], [1e8, 0], [0, 0]], signals: { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 10, candidates: 2, top: "KRW-AAA" } }), NOW + 5 * MIN);
  const notes = marketStructureNotes(withTop);
  assert.ok(notes.includes("비중은 위에 보이는 종목끼리의 비율이에요"));
  const chart = buildMarketStructureChart(withTop.series, 320, 96);
  const label = marketStructureAccessibilityLabel(withTop, chart);
  for (const needle of ["추정", "AAA", "3.0억원", "비중 75.0퍼센트", "BBB", "신호 후보 2개 / 10종목 · 비용 검증 전", "마지막 갱신이 3분을 넘었어요", "일부 구간은 아직 기록이 없어요", "하루 누적 거래대금의 차이로 계산한 추정"]) {
    assert.ok(label.includes(needle), `the label includes ${needle}`);
  }
  assert.doesNotMatch(label, /기회|비용을 넘/);
  // Nothing known yet: the label says unknown, not zero.
  const none = marketStructureAccessibilityLabel(readyOf(syntheticSnapshot({}), NOW), buildMarketStructureChart(readyOf(syntheticSnapshot({}), NOW).series, 320, 96));
  assert.match(none, /아직 알 수 없음/);
  assert.match(none, /집계 중/);
});


test("the four overview cells come only from the server's market wide reading; absent reading means no cells, unknown values read 알 수 없음", () => {
  const base = snap(NOW, [trade(1_000, 2_000, 1)]);
  assert.equal(marketStructureOverviewCells(marketStructureViewState(ready(base), NOW)), null, "no overview key: cells stay out");
  assert.equal(marketStructureOverviewCells({ kind: "UNKNOWN", reason: "x" }), null);
  const totals = base.minutes.map((_, i) => (i === 3 ? 5e8 : i === 10 ? 3e8 : i === 59 ? 1e8 : null));
  const withOverview = { ...base, overview: { basis: "TICKER_ALL_KRW_ESTIMATE" as const, marketCount: 307, top10Share: 0.6, minuteTotalsKrw: totals } };
  const cells = marketStructureOverviewCells(marketStructureViewState(ready(withOverview), NOW));
  assert.deepEqual(cells?.map((c) => c.id), ["count", "median", "busiest", "top10"]);
  assert.equal(cells?.[0]?.value, "307개");
  assert.equal(cells?.[1]?.value, formatKrwShort(3e8), "median of the three known minutes, unknown minutes left out");
  const busiestT = base.minutes[3]!.t + 9 * 3_600_000;
  const d = new Date(busiestT);
  assert.equal(cells?.[2]?.value, `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`, "KST clock of the busiest known minute");
  assert.equal(cells?.[3]?.value, "60%");
  const allUnknown = { ...base, overview: { basis: "TICKER_ALL_KRW_ESTIMATE" as const, marketCount: 0, top10Share: null, minuteTotalsKrw: base.minutes.map(() => null) } };
  assert.deepEqual(marketStructureOverviewCells(marketStructureViewState(ready(allUnknown), NOW))?.map((c) => c.value), ["알 수 없음", "알 수 없음", "알 수 없음", "알 수 없음"]);
});

test("the big number is the newest known minute of the market wide total, and unknown when the server sends none", () => {
  const base = snap(NOW, [trade(1_000, 2_000, 1)]);
  assert.equal(marketStructureNowStat({ kind: "UNKNOWN", reason: "x" }).unknown, true);
  assert.equal(marketStructureNowStat(marketStructureViewState(ready(base), NOW)).value, "알 수 없음", "no overview key");
  const totals = base.minutes.map((_, i) => (i === 40 ? 1.89e9 : i === 20 ? 5e8 : null));
  const stat = marketStructureNowStat(marketStructureViewState(ready({ ...base, overview: { basis: "TICKER_ALL_KRW_ESTIMATE" as const, marketCount: 307, top10Share: 0.6, minuteTotalsKrw: totals } }), NOW));
  assert.equal(stat.unknown, false);
  assert.equal(stat.value, "18.9");
  assert.equal(stat.unit, "억원");
  assert.equal(stat.label, "11:41의 1분 전체 거래대금", "a value from 19 minutes ago is not the last minute");
  const fresh = marketStructureNowStat(marketStructureViewState(ready({ ...base, overview: { basis: "TICKER_ALL_KRW_ESTIMATE" as const, marketCount: 307, top10Share: 0.6, minuteTotalsKrw: base.minutes.map((_, i) => (i === 58 ? 5e8 : null)) } }), NOW));
  assert.equal(fresh.label, "최근 1분 전체 거래대금", "the minute that just ended");
  assert.equal(stat.tag, "공개 시세", "executed trades basis: no estimate caveat");
  const none = marketStructureNowStat(marketStructureViewState(ready({ ...base, overview: { basis: "TICKER_ALL_KRW_ESTIMATE" as const, marketCount: 0, top10Share: null, minuteTotalsKrw: base.minutes.map(() => null) } }), NOW));
  assert.equal(none.unknown, true);
  assert.equal(none.unit, null);
});

test("the line shows the same markets as the numbers beside it, over the server's own window", () => {
  const base = snap(NOW, [trade(1_000, 2_000, 1)]);
  const listed = readyOf(base, NOW);
  assert.equal(marketStructureChartTitle(listed), "2개 종목 분당 거래대금", "without a market wide reading it says how many markets it adds up");
  assert.equal(marketStructureWindowText(listed), "최근 1시간", "the server sends 60 minutes, not 3 hours");
  const totals = base.minutes.map((_, i) => (i === 5 ? null : 1e8 + i));
  const all = readyOf({ ...base, overview: { basis: "TICKER_ALL_KRW_ESTIMATE" as const, marketCount: 307, top10Share: 0.6, minuteTotalsKrw: totals } }, NOW);
  assert.equal(marketStructureChartTitle(all), "분당 전체 거래대금");
  assert.deepEqual(all.series.map((p) => p.valueKrw), totals, "market wide minutes, an unknown one stays unknown");
});

test("the list says that BTC and ETH are left out, by the server's own list", () => {
  assert.equal(marketStructureLeftOutText(readyOf(snap(NOW, []), NOW)), "BTC·ETH·스테이블코인 제외");
  const withBtc = buildMarketStructureSnapshot({ nowMs: NOW, markets: [{ id: "KRW-BTC", recordedFromMs: FIRST, trades: [] }, { id: "KRW-ETH", recordedFromMs: FIRST, trades: [] }] });
  assert.equal(marketStructureLeftOutText(readyOf(withBtc, NOW)), "스테이블코인 제외");
});

test("a failed refresh keeps the last values until they are too old; they turn stale by their own time, and a lost connection keeps nothing", () => {
  const last = ready(snap(NOW, [trade(1_000)])), failed = { status: "UNAVAILABLE" as const, reason: "연결 실패" };
  assert.equal(keepLastMarketStructure(last, failed, NOW + MIN), last);
  assert.equal(readyOf(last.snapshot, NOW + 4 * MIN).stale, true);
  assert.equal(keepLastMarketStructure(last, failed, last.snapshot.asOfMs + MARKET_STRUCTURE_KEEP_MS), failed);
  assert.equal(keepLastMarketStructure(null, failed, NOW), failed);
  const off = { status: "NOT_CONFIGURED" as const, reason: "x" };
  assert.equal(keepLastMarketStructure(last, off, NOW), off);
  const next = ready(snap(NOW + MIN, []));
  assert.equal(keepLastMarketStructure(last, next, NOW + MIN), next);
});
