import assert from "node:assert/strict";
import test from "node:test";
import { validateMarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import { MarketStructureRefresher, MarketStructureTickerStore, MARKET_STRUCTURE_EXCLUDED_MARKETS, type MarketStructureTickerSample } from "./marketStructureTicker";

const MIN = 60_000;
// 2026-12-21T03:00:30Z = KST 12:00:30
const T0 = Date.UTC(2026, 11, 21, 3, 0, 30);

function universe(acc: number, bump: Record<string, number> = {}): MarketStructureTickerSample[] {
  const rows: MarketStructureTickerSample[] = [];
  const names = ["BTC", "ETH", "USDT", "USDS", "AAA", "BBB", "CCC", "DDD", "EEE", "FFF", ...Array.from({ length: 60 }, (_, i) => `M${i}`)];
  names.forEach((name, index) => {
    const id = `KRW-${name}`;
    rows.push({ market: id, accTradePrice: acc + (bump[id] ?? 0), accTradePrice24h: (1_000 - index) * 1e9, tradeTimestampMs: T0 });
  });
  return rows;
}

test("picks the top 5 by 24h value excluding BTC, ETH and stablecoins, and keeps them for the Korean day", () => {
  const store = new MarketStructureTickerStore();
  store.ingest(universe(1_000), T0);
  assert.deepEqual(store.displayMarkets(), ["KRW-AAA", "KRW-BBB", "KRW-CCC", "KRW-DDD", "KRW-EEE"]);
  for (const id of store.displayMarkets()) assert.equal(MARKET_STRUCTURE_EXCLUDED_MARKETS.has(id), false);
  const reshuffled = universe(2_000).map((row) => (row.market === "KRW-M5" ? { ...row, accTradePrice24h: 9e15 } : row));
  store.ingest(reshuffled, T0 + MIN);
  assert.deepEqual(store.displayMarkets(), ["KRW-AAA", "KRW-BBB", "KRW-CCC", "KRW-DDD", "KRW-EEE"], "fixed within the same Korean day");
  const nextDay = Date.UTC(2026, 11, 21, 15, 0, 30); // KST 00:00:30 on 12-22
  store.ingest(reshuffled, nextDay);
  assert.equal(store.displayMarkets()[0], "KRW-M5", "re-picked at the next Korean midnight");
});

test("minute values are estimates from accumulated deltas; unseen minutes stay unknown, not zero", () => {
  const store = new MarketStructureTickerStore();
  assert.equal(store.snapshot(), null);
  store.ingest(universe(1_000), T0);
  store.ingest(universe(1_500, { "KRW-AAA": 4_000_000 }), T0 + MIN);
  store.ingest(universe(1_500, { "KRW-AAA": 4_000_000 }), T0 + 2 * MIN);
  const snapshot = store.snapshot();
  assert.ok(snapshot !== null);
  const validated = validateMarketStructureSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(validated.basis, "TICKER_DELTA_ESTIMATE");
  assert.equal(validated.status, "PARTIAL");
  const aaa = validated.markets.findIndex((m) => m.id === "KRW-AAA");
  const values = validated.minutes.map((m) => m.valuesKrw[aaa]);
  assert.equal(values.filter((v) => v === null).length, 58);
  assert.equal(values[58], 4_000_500, "delta 500 plus bump 4,000,000 attributed to the fetch minute");
  assert.equal(values[59], 0, "a fetched minute with no change is a real zero");
  assert.equal(validated.markets[aaa]?.tradeCount, null);
  assert.ok(validated.grains.length >= 1 && validated.grains.every((g) => g.side === null));
});

test("a decreasing accumulated value (day reset) and a long gap leave the interval unknown", () => {
  const store = new MarketStructureTickerStore();
  store.ingest(universe(5_000), T0);
  store.ingest(universe(10), T0 + MIN); // reset
  store.ingest(universe(300), T0 + 6 * MIN); // gap > 150 s
  const snapshot = store.snapshot();
  assert.ok(snapshot !== null);
  assert.ok(snapshot.minutes.every((m) => m.valuesKrw.every((v) => v === null)));
});

test("a quiet store has no snapshot and the freshness clock follows the last good fetch", () => {
  const store = new MarketStructureTickerStore();
  store.ingest(universe(1), T0);
  assert.equal(store.asOfMs(), T0);
});

const okResponse = (rows: unknown) => ({ ok: true, status: 200, json: async () => rows });
const rowsFor = (acc: number) => universe(acc).map((r) => ({ market: r.market, acc_trade_price: r.accTradePrice, acc_trade_price_24h: r.accTradePrice24h, trade_timestamp: T0 }));

test("refresher fetches once per tick, never overlaps, keeps the old snapshot on failure and uses only fixed error codes", async () => {
  const store = new MarketStructureTickerStore();
  let clock = T0;
  let calls = 0;
  let mode: "ok" | "429" | "500" | "boom" | "bad" = "ok";
  let release: (() => void) | undefined;
  const fetchImpl = async (url: string, init: { method: string; redirect: string }) => {
    calls += 1;
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.match(url, /^https:\/\/api\.upbit\.com\/v1\/ticker\/all\?quote_currencies=KRW$/);
    if (mode === "429") return { ok: false, status: 429, json: async () => [] };
    if (mode === "500") return { ok: false, status: 500, json: async () => [] };
    if (mode === "boom") throw new Error("secret detail /private/path");
    if (mode === "bad") return okResponse({ not: "array" });
    return okResponse(rowsFor(clock));
  };
  const refresher = new MarketStructureRefresher(store, fetchImpl as never, () => clock);
  await refresher.tick();
  assert.equal(refresher.diagnostics().okCount, 1);
  assert.deepEqual(store.displayMarkets().length, 5);
  clock += MIN;
  const slow = new MarketStructureRefresher(store, (async () => { calls += 1; await new Promise<void>((r) => { release = r; }); return okResponse(rowsFor(clock)); }) as never, () => clock);
  const first = slow.tick();
  const callsBefore = calls;
  await slow.tick();
  assert.equal(calls, callsBefore, "second tick while one is in flight makes no request");
  release?.();
  await first;
  mode = "500"; clock += MIN; await refresher.tick();
  assert.equal(refresher.diagnostics().lastErrorCode, "HTTP_ERROR");
  mode = "boom"; clock += MIN; await refresher.tick();
  assert.equal(refresher.diagnostics().lastErrorCode, "NETWORK");
  mode = "bad"; clock += MIN; await refresher.tick();
  assert.equal(refresher.diagnostics().lastErrorCode, "BAD_PAYLOAD");
  assert.ok(!JSON.stringify(refresher.diagnostics()).includes("secret"));
  mode = "429"; clock += MIN; await refresher.tick();
  assert.equal(refresher.diagnostics().lastErrorCode, "RATE_LIMITED");
  const afterLimit = calls;
  mode = "ok"; clock += MIN; await refresher.tick();
  assert.equal(calls, afterLimit, "backs off for 3 minutes after HTTP 429");
  assert.equal(refresher.diagnostics().lastErrorCode, "BACKING_OFF");
  clock += 3 * MIN; await refresher.tick();
  assert.equal(refresher.diagnostics().lastErrorCode, "NONE");
  assert.ok(store.snapshot() !== null);
});

test("overview: market count, top 10 share without stablecoins, and all market minute totals from deltas (WO D)", () => {
  const store = new MarketStructureTickerStore();
  const rows = universe(1_000);
  store.ingest(rows, T0);
  const first = store.snapshot()!;
  assert.equal(first.overview?.basis, "TICKER_ALL_KRW_ESTIMATE");
  assert.equal(first.overview?.marketCount, rows.length);
  // 24h values are (1000 - index) * 1e9; index 2 and 3 are the stablecoins USDT and USDS and are left out of both sides.
  const real = rows.filter((r) => !["KRW-USDT", "KRW-USDS"].includes(r.market)).map((r) => r.accTradePrice24h).sort((a, b) => b - a);
  const expectedShare = real.slice(0, 10).reduce((a, b) => a + b, 0) / real.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs((first.overview?.top10Share ?? -1) - expectedShare) < 1e-12);
  assert.ok(first.overview?.minuteTotalsKrw.every((v) => v === null), "no interval yet: every minute total is unknown, never 0");
  store.ingest(universe(1_500), T0 + MIN);
  const second = store.snapshot()!;
  const totals = second.overview!.minuteTotalsKrw;
  assert.equal(totals.filter((v) => v !== null).length, 1);
  assert.equal(totals.find((v) => v !== null), 500 * rows.length, "sum of every market's 500 KRW delta");
  assert.doesNotThrow(() => validateMarketStructureSnapshot(JSON.parse(JSON.stringify(second))));
});

test("overview: a day reset leaves that minute total unknown and the contract rejects a malformed overview", () => {
  const store = new MarketStructureTickerStore();
  store.ingest(universe(9_000), T0);
  store.ingest(universe(100), T0 + MIN); // every accumulated value dropped: the exchange day reset
  const snap = store.snapshot()!;
  assert.ok(snap.overview!.minuteTotalsKrw.every((v) => v === null));
  const bad = JSON.parse(JSON.stringify(snap));
  bad.overview.minuteTotalsKrw = bad.overview.minuteTotalsKrw.slice(1);
  assert.throws(() => validateMarketStructureSnapshot(bad), /OVERVIEW_INVALID/);
  const extra = JSON.parse(JSON.stringify(snap));
  extra.overview.price = 1;
  assert.throws(() => validateMarketStructureSnapshot(extra), /OVERVIEW_INVALID/);
  const share = JSON.parse(JSON.stringify(snap));
  share.overview.top10Share = 1.5;
  assert.throws(() => validateMarketStructureSnapshot(share), /OVERVIEW_INVALID/);
});
