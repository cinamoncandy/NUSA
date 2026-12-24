import assert from "node:assert/strict";
import test from "node:test";
import { validateMarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import { evaluateSignalCandidates } from "./marketStructureSignals";
import { MarketStructureRefresher, MarketStructureTickerStore } from "./marketStructureTicker";

const NOW = Date.UTC(2026, 11, 21, 3, 0, 30);
const row = (market: string, change: number, turnover: number, ts = NOW - 1_000) => ({ market, trade_price: 1_000, signed_change_rate: change, acc_trade_price: 1_000, acc_trade_price_24h: turnover, acc_trade_volume_24h: 5, trade_timestamp: ts });

test("counts fresh BUY-rated markets, names the largest by 24h value, and never calls it an opportunity", () => {
  const signals = evaluateSignalCandidates([row("KRW-AAA", 0.05, 5e10), row("KRW-BBB", 0.05, 9e10), row("KRW-CCC", 0, 7e10), row("KRW-DDD", -0.1, 8e10)], NOW);
  assert.deepEqual(signals, { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 4, candidates: 2, top: "KRW-BBB" });
});

test("stale readings, bad rows and non-arrays are not evaluated; nothing throws", () => {
  assert.deepEqual(evaluateSignalCandidates([row("KRW-AAA", 0.1, 5e10, NOW - 120_000), { market: "BTC-USD" }, null, "x", row("KRW-bad lowercase", 0.1, 1)], NOW), { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 0, candidates: 0, top: null });
  assert.equal(evaluateSignalCandidates({ not: "array" }, NOW), null);
  assert.equal(evaluateSignalCandidates([], -1), null);
});

test("a ticker tie keeps a deterministic order", () => {
  const signals = evaluateSignalCandidates([row("KRW-ZZZ", 0.05, 5e10), row("KRW-AAA", 0.05, 5e10)], NOW);
  assert.equal(signals?.top, "KRW-AAA");
});

test("the refresher puts the signals in the snapshot, and the snapshot still validates", async () => {
  const names = ["BTC", "ETH", ...Array.from({ length: 60 }, (_, i) => `M${i}`)];
  const payload = names.map((name, index) => row(`KRW-${name}`, index % 2 === 0 ? 0.05 : -0.05, (1_000 - index) * 1e9));
  const store = new MarketStructureTickerStore();
  const refresher = new MarketStructureRefresher(store, async () => ({ ok: true, status: 200, json: async () => payload }), () => NOW);
  await refresher.tick();
  const snapshot = store.snapshot();
  assert.ok(snapshot !== null);
  const validated = validateMarketStructureSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(validated.signals?.basis, "CIO_BUY_COST_UNVERIFIED");
  assert.equal(validated.signals?.evaluated, 62);
  assert.equal(validated.signals?.candidates, 31);
  assert.equal(validated.signals?.top, "KRW-BTC");
});

test("the contract still accepts a snapshot without signals and rejects malformed ones", () => {
  const base = { schemaVersion: 1, asOfMs: NOW, windowMinutes: 1, status: "OK", basis: "TICKER_DELTA_ESTIMATE", markets: [], minutes: [{ t: Math.floor(NOW / 60_000) * 60_000, counts: [], valuesKrw: [] }], grains: [] };
  assert.equal(validateMarketStructureSnapshot(base).signals, undefined);
  const withSignals = (signals: unknown) => ({ ...base, signals });
  assert.equal(validateMarketStructureSnapshot(withSignals({ basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 3, candidates: 1, top: "KRW-AAA" })).signals?.candidates, 1);
  for (const bad of [
    { basis: "OPPORTUNITIES_OVER_COST", evaluated: 3, candidates: 1, top: "KRW-AAA" },
    { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 1, candidates: 2, top: "KRW-AAA" },
    { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 3, candidates: 0, top: "KRW-AAA" },
    { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 3, candidates: 1, top: null },
    { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 3, candidates: 1, top: "krw-aaa" },
    { basis: "CIO_BUY_COST_UNVERIFIED", evaluated: 3, candidates: 1, top: "KRW-AAA", extra: 1 },
    null,
  ]) assert.throws(() => validateMarketStructureSnapshot(withSignals(bad)), /MARKET_STRUCTURE_SIGNALS_INVALID|MARKET_STRUCTURE_SCHEMA_INVALID/);
});

test("the refresh labels its synchronous part so a stall it causes is named, and failed fetches are not labelled", async () => {
  const { createEventLoopWorkTracker, EVENT_LOOP_WORK_NAMES } = await import("./eventLoopStallMonitor");
  assert.ok((EVENT_LOOP_WORK_NAMES as readonly string[]).includes("MARKET_STRUCTURE_INGEST"));
  const names = ["BTC", "ETH", ...Array.from({ length: 60 }, (_, i) => `M${i}`)];
  const payload = names.map((name, index) => row(`KRW-${name}`, 0.05, (1_000 - index) * 1e9));
  const tracker = createEventLoopWorkTracker();
  const seen: string[] = [];
  const spy = { ...tracker, withSynchronousWork: <T>(name: never, work: () => T): T => { seen.push(name); return tracker.withSynchronousWork(name, work); } };
  const good = new MarketStructureRefresher(new MarketStructureTickerStore(), async () => ({ ok: true, status: 200, json: async () => payload }), () => NOW, 60_000, spy as never);
  await good.tick();
  assert.deepEqual(seen, ["MARKET_STRUCTURE_INGEST"]);
  assert.equal(good.diagnostics().okCount, 1);
  const timings = tracker.workTimings() as Record<string, unknown>;
  assert.ok(timings.MARKET_STRUCTURE_INGEST !== undefined, "the label shows up in the work timings");
  // An empty payload is rejected inside the labelled part and counted as a bad payload, never as a success.
  const empty = new MarketStructureRefresher(new MarketStructureTickerStore(), async () => ({ ok: true, status: 200, json: async () => [{ market: "BTC-USD" }] }), () => NOW, 60_000, spy as never);
  await empty.tick();
  assert.equal(empty.diagnostics().lastErrorCode, "BAD_PAYLOAD");
  assert.equal(empty.diagnostics().okCount, 0);
  // Without a tracker nothing changes (the option works unlabelled, as before).
  const plain = new MarketStructureRefresher(new MarketStructureTickerStore(), async () => ({ ok: true, status: 200, json: async () => payload }), () => NOW);
  await plain.tick();
  assert.equal(plain.diagnostics().okCount, 1);
});
