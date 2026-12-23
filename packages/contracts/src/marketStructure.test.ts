import assert from "node:assert/strict";
import test from "node:test";
import { validateMarketStructureSnapshot } from "./marketStructure";
import { buildMarketStructureSnapshot, classifyMarketStructureFreshness, marketStructureSize } from "./marketStructureBuilder";

const MIN = 60_000;
const NOW = 1_800_000_000_000 + 30_000; // 30 s into a minute
const CURRENT = Math.floor(NOW / MIN) * MIN;
const FIRST = CURRENT - 59 * MIN;
const trade = (ago: number, price = 1_000, volume = 1, side = "BID") => ({ tradedAtMs: NOW - ago, price, volume, side });

test("builder output validates and carries only observed activity", () => {
  const snapshot = buildMarketStructureSnapshot({
    nowMs: NOW,
    markets: [
      { id: "KRW-BTC", recordedFromMs: FIRST, trades: [trade(1_000, 90_000_000, 0.001), trade(2_000, 90_000_000, 0.002, "ASK")] },
      { id: "KRW-ETH", recordedFromMs: FIRST, trades: [trade(5_000, 4_000_000, 0.01)] },
    ],
  });
  const validated = validateMarketStructureSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(validated.status, "OK");
  assert.equal(validated.basis, "EXECUTED_TRADES");
  assert.equal(validated.minutes.length, 60);
  assert.equal(validated.markets[0]?.id, "KRW-BTC");
  assert.equal(validated.markets[0]?.tradeCount, 2);
  assert.equal(validated.grains.length, 3);
  assert.equal(validated.grains[0]?.agoMs, 1_000);
  assert.equal(Object.isFrozen(validated), true);
});

test("a recorded minute with no trade is 0, an unrecorded minute is null", () => {
  const snapshot = buildMarketStructureSnapshot({
    nowMs: NOW,
    markets: [
      { id: "KRW-BTC", recordedFromMs: FIRST + 10 * MIN, trades: [trade(1_000)] },
      { id: "KRW-ETH", recordedFromMs: null, trades: [] },
    ],
  });
  assert.equal(snapshot.status, "PARTIAL");
  assert.equal(snapshot.minutes[0]?.counts[0], null);
  assert.equal(snapshot.minutes[0]?.valuesKrw[0], null);
  assert.equal(snapshot.minutes[10]?.counts[0], 0);
  assert.equal(snapshot.minutes[10]?.valuesKrw[0], 0);
  assert.equal(snapshot.minutes[59]?.counts[0], 1);
  assert.deepEqual(snapshot.minutes.map((m) => m.counts[1]), new Array(60).fill(null));
  assert.equal(snapshot.markets[1]?.lastTradeAtMs, null);
  validateMarketStructureSnapshot(JSON.parse(JSON.stringify(snapshot)));
});

test("ranks by observed value with id tie-break and keeps minute columns in rank order", () => {
  const snapshot = buildMarketStructureSnapshot({
    nowMs: NOW,
    markets: [
      { id: "KRW-AAA", recordedFromMs: FIRST, trades: [trade(1_000, 100, 1)] },
      { id: "KRW-BBB", recordedFromMs: FIRST, trades: [trade(1_000, 5_000, 1)] },
      { id: "KRW-CCC", recordedFromMs: FIRST, trades: [trade(1_000, 100, 1)] },
    ],
  });
  assert.deepEqual(snapshot.markets.map((m) => m.id), ["KRW-BBB", "KRW-AAA", "KRW-CCC"]);
  assert.equal(snapshot.minutes[59]?.valuesKrw[0], 5_000);
  assert.equal(snapshot.grains[0]?.m, 0);
});

test("drops invalid, future and out-of-window trades instead of counting them", () => {
  const snapshot = buildMarketStructureSnapshot({
    nowMs: NOW,
    markets: [
      {
        id: "KRW-BTC",
        recordedFromMs: FIRST,
        trades: [trade(-5_000), trade(61 * MIN), trade(1_000, Number.NaN), trade(1_000, 1, -1), trade(1_000, 1, 1, "HOLD"), trade(1_000)],
      },
    ],
  });
  assert.equal(snapshot.markets[0]?.tradeCount, 1);
  assert.equal(snapshot.grains.length, 1);
});

test("grains are capped at the newest 1,500 and sizes use fixed bounds", () => {
  const many = Array.from({ length: 2_000 }, (_, index) => trade(index + 1));
  const snapshot = buildMarketStructureSnapshot({ nowMs: NOW, markets: [{ id: "KRW-BTC", recordedFromMs: FIRST, trades: many }] });
  assert.equal(snapshot.grains.length, 1_500);
  assert.equal(snapshot.grains[1_499]?.agoMs, 1_500);
  assert.equal(snapshot.markets[0]?.tradeCount, 2_000);
  assert.deepEqual([9_999, 10_000, 99_999, 100_000, 999_999, 1_000_000, 9_999_999, 10_000_000].map(marketStructureSize), [1, 2, 2, 3, 3, 4, 4, 5]);
});

test("freshness is OK, STALE at 3 minutes and UNAVAILABLE at 10 minutes", () => {
  assert.equal(classifyMarketStructureFreshness(NOW, NOW + 179_999), "OK");
  assert.equal(classifyMarketStructureFreshness(NOW, NOW + 180_000), "STALE");
  assert.equal(classifyMarketStructureFreshness(NOW, NOW + 600_000), "UNAVAILABLE");
  assert.equal(classifyMarketStructureFreshness(Number.NaN, NOW), "UNAVAILABLE");
});

const valid = () =>
  JSON.parse(
    JSON.stringify(buildMarketStructureSnapshot({ nowMs: NOW, markets: [{ id: "KRW-BTC", recordedFromMs: FIRST, trades: [trade(1_000)] }] })),
  );

test("validator rejects extra, authority and price fields at every level", () => {
  assert.throws(() => validateMarketStructureSnapshot({ ...valid(), liveAuthority: "NONE" }));
  assert.throws(() => validateMarketStructureSnapshot({ ...valid(), price: 1 }));
  const market = valid();
  market.markets[0].price = 1;
  assert.throws(() => validateMarketStructureSnapshot(market));
  const grain = valid();
  grain.grains[0].price = 1;
  assert.throws(() => validateMarketStructureSnapshot(grain));
  const minute = valid();
  minute.minutes[0].orders = 1;
  assert.throws(() => validateMarketStructureSnapshot(minute));
});

test("validator rejects bad numbers, shapes and ordering", () => {
  const mutate = (change: (value: ReturnType<typeof valid>) => void) => {
    const value = valid();
    change(value);
    assert.throws(() => validateMarketStructureSnapshot(value));
  };
  mutate((v) => { v.schemaVersion = 2; });
  mutate((v) => { v.status = "MAYBE"; });
  mutate((v) => { v.basis = "GUESS"; });
  mutate((v) => { v.asOfMs = -1; });
  mutate((v) => { v.windowMinutes = 61; });
  mutate((v) => { v.markets[0].id = "BTC"; });
  mutate((v) => { v.markets[0].rank = 2; });
  mutate((v) => { v.markets[0].valueKrw = Number.NaN; });
  mutate((v) => { v.markets[0].tradeCount = -1; });
  mutate((v) => { v.minutes[0].counts = []; });
  mutate((v) => { v.minutes[1].t = v.minutes[0].t + 1; });
  mutate((v) => { v.minutes[0].counts[0] = null; });
  mutate((v) => { v.minutes[0].counts[0] = 0; v.minutes[0].valuesKrw[0] = 5; });
  mutate((v) => { v.minutes[0].valuesKrw[0] = -1; });
  mutate((v) => { v.grains[0].m = 1; });
  mutate((v) => { v.grains[0].v = 6; });
  mutate((v) => { v.grains[0].side = "HOLD"; });
  mutate((v) => { v.grains[0].agoMs = 10 * 60 * MIN; });
  mutate((v) => { v.grains = new Array(1_501).fill(v.grains[0]); });
  mutate((v) => { v.markets = [v.markets[0], { ...v.markets[0], rank: 2 }]; });
});

test("an empty market list is a valid but PARTIAL snapshot with no columns", () => {
  const snapshot = buildMarketStructureSnapshot({ nowMs: NOW, markets: [] });
  assert.equal(snapshot.status, "PARTIAL");
  assert.equal(validateMarketStructureSnapshot(JSON.parse(JSON.stringify(snapshot))).markets.length, 0);
});

test("ticker estimate basis: counts, trade counts and sides are unknown (null), values may be known or unknown", () => {
  const base = valid();
  const estimate = {
    ...base,
    basis: "TICKER_DELTA_ESTIMATE",
    markets: [{ ...base.markets[0], tradeCount: null }],
    minutes: base.minutes.map((m: { t: number }, index: number) => ({ t: m.t, counts: [null], valuesKrw: [index % 2 === 0 ? null : 1_000] })),
    grains: [{ m: 0, agoMs: 1_000, v: 2, side: null }],
  };
  const ok = validateMarketStructureSnapshot(JSON.parse(JSON.stringify(estimate)));
  assert.equal(ok.basis, "TICKER_DELTA_ESTIMATE");
  const bad = (change: (v: typeof estimate) => void) => {
    const value = JSON.parse(JSON.stringify(estimate));
    change(value);
    assert.throws(() => validateMarketStructureSnapshot(value));
  };
  bad((v) => { v.markets[0].tradeCount = 3 as never; });
  bad((v) => { v.minutes[1].counts = [2] as never; });
  bad((v) => { v.minutes[1].valuesKrw = [-1]; });
  bad((v) => { v.grains[0].side = "BID" as never; });
  assert.throws(() => validateMarketStructureSnapshot({ ...valid(), grains: [{ m: 0, agoMs: 1, v: 1, side: null }] }));
});
