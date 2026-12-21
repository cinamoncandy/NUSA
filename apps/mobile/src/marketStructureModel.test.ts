import assert from "node:assert/strict";
import test from "node:test";
import { buildMarketStructureSnapshot } from "../../../packages/contracts/src/marketStructureBuilder";
import type { MarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import { MARKET_STRUCTURE_MAX_REACTIONS, marketStructureViewState, newMarketStructureGrainKeys } from "./marketStructureModel";

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 21, 3, 0, 30);
const FIRST = Math.floor(NOW / MIN) * MIN - 59 * MIN;
const trade = (ago: number, side = "BID") => ({ tradedAtMs: NOW - ago, price: 1_000, volume: 1, side });
const ready = (snapshot: MarketStructureSnapshot) => ({ status: "READY" as const, snapshot });
const snap = (nowMs: number, trades: ReturnType<typeof trade>[]) =>
  buildMarketStructureSnapshot({ nowMs, markets: [{ id: "KRW-AAA", recordedFromMs: FIRST, trades }, { id: "KRW-BBB", recordedFromMs: FIRST, trades: [] }] });

test("no result and failed results are UNKNOWN with the reason, never invented grains", () => {
  assert.equal(marketStructureViewState(null, NOW).kind, "UNKNOWN");
  const failed = marketStructureViewState({ status: "UNAVAILABLE", reason: "서버에 아직 시장 구조 값이 없습니다." }, NOW);
  assert.equal(failed.kind, "UNKNOWN");
  assert.equal(failed.kind === "UNKNOWN" ? failed.reason : "", "서버에 아직 시장 구조 값이 없습니다.");
  assert.equal(marketStructureViewState({ status: "NOT_CONFIGURED", reason: "x" }, NOW).kind, "UNKNOWN");
});

test("a ready snapshot becomes stable grains with sphere and layout positions inside range", () => {
  const state = marketStructureViewState(ready(snap(NOW, [trade(1_000), trade(2_000), trade(90_000, "ASK")])), NOW);
  assert.equal(state.kind, "READY");
  if (state.kind !== "READY") return;
  assert.equal(state.grains.length, 3);
  assert.equal(state.partial, false);
  assert.equal(state.estimate, false);
  for (const grain of state.grains) {
    const { x, y, z } = grain.sphere;
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-9);
    for (const layout of Object.values(grain.positions)) assert.ok(layout.x >= 0 && layout.x <= 1 && layout.y >= 0 && layout.y <= 1);
  }
  assert.equal(new Set(state.grains.map((g) => g.key)).size, 3);
  const again = marketStructureViewState(ready(snap(NOW, [trade(1_000), trade(2_000), trade(90_000, "ASK")])), NOW);
  assert.deepEqual(again.kind === "READY" ? again.grains.map((g) => g.key) : [], state.grains.map((g) => g.key), "keys are deterministic");
});

test("a snapshot older than 3 minutes is stale even if the server said OK", () => {
  const state = marketStructureViewState(ready(snap(NOW, [trade(1_000)])), NOW + 200_000);
  assert.equal(state.kind === "READY" && state.stale, true);
});

test("PARTIAL is carried so the screen can say part of the minutes are unknown", () => {
  const partial = buildMarketStructureSnapshot({ nowMs: NOW, markets: [{ id: "KRW-AAA", recordedFromMs: null, trades: [] }] });
  const state = marketStructureViewState(ready(partial), NOW);
  assert.equal(state.kind === "READY" && state.partial, true);
});

test("only genuinely new grains react, capped at 6, and a newly arrived trade does not renumber older ones", () => {
  const before = marketStructureViewState(ready(snap(NOW, [trade(5_000), trade(6_000)])), NOW);
  const later = NOW + 5_000;
  const after = marketStructureViewState(ready(snap(later, [
    { tradedAtMs: later - 500, price: 1_000, volume: 1, side: "BID" },
    trade(5_000), trade(6_000),
  ])), later);
  const keys = newMarketStructureGrainKeys(before, after);
  assert.equal(keys.length, 1, "exactly the new trade reacts");
  const many = marketStructureViewState(ready(snap(later, Array.from({ length: 40 }, (_, i) => ({ tradedAtMs: later - 100 - i * 1_000, price: 1_000, volume: 1, side: "BID" })))), later);
  assert.equal(newMarketStructureGrainKeys(before, many).length, MARKET_STRUCTURE_MAX_REACTIONS);
  assert.deepEqual(newMarketStructureGrainKeys(null, after), [], "first load never bursts");
  assert.deepEqual(newMarketStructureGrainKeys({ kind: "UNKNOWN", reason: "x" }, after), []);
});

test("ticker estimate grains carry no side and are flagged as estimates", () => {
  const estimate: MarketStructureSnapshot = {
    schemaVersion: 1, asOfMs: NOW, windowMinutes: 60, status: "PARTIAL", basis: "TICKER_DELTA_ESTIMATE",
    markets: [{ id: "KRW-AAA", rank: 1, tradeCount: null, valueKrw: 5_000_000, lastTradeAtMs: null }],
    minutes: Array.from({ length: 60 }, (_, i) => ({ t: FIRST + i * MIN, counts: [null], valuesKrw: [i === 59 ? 5_000_000 : null] })),
    grains: [{ m: 0, agoMs: 30_000, v: 2, side: null }],
  };
  const state = marketStructureViewState(ready(estimate), NOW);
  assert.equal(state.kind === "READY" && state.estimate, true);
  assert.equal(state.kind === "READY" ? state.grains[0]?.side : "x", null);
});
