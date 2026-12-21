import assert from "node:assert/strict";
import test from "node:test";
import { buildMarketStructureSnapshot } from "../../../packages/contracts/src/marketStructureBuilder";
import type { MarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import { MARKET_STRUCTURE_MAX_REACTIONS, buildMarketStructureChart, formatKrwShort, marketStructureViewState, newMarketStructureReactionKeys } from "./marketStructureModel";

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
  for (const bad of [null, Number.NaN, -1, Number.POSITIVE_INFINITY]) assert.equal(formatKrwShort(bad), null);
});
