import assert from "node:assert/strict";
import test from "node:test";
import { handleMarketStructureHttp, marketStructureSchemaValuesFromUrl } from "./marketStructureHttp";
import { MarketStructureTickerStore } from "./marketStructureTicker";

const tokenVerifier = Object.freeze({
  verify: (token: string) => token === "owner-read" ? Object.freeze({ userId: "owner", scopes: Object.freeze(["dashboard:read"]) }) : undefined,
});
const NOW = Date.UTC(2026, 11, 21, 3, 0, 30);
const auth = { method: "GET", headers: { authorization: "Bearer owner-read" } };

function loaded() {
  const store = new MarketStructureTickerStore();
  const rows = Array.from({ length: 60 }, (_, i) => ({ market: `KRW-M${i}`, accTradePrice: 100, accTradePrice24h: (1_000 - i) * 1e9, tradeTimestampMs: NOW }));
  store.ingest(rows, NOW);
  return store;
}

test("requires an authenticated GET and exactly schema=1", () => {
  const store = loaded();
  const deps = { tokenVerifier, loadSnapshot: () => store.snapshot(), now: () => NOW };
  assert.equal(handleMarketStructureHttp({ method: "GET", headers: {} }, deps, ["1"]).status, 401);
  assert.equal(handleMarketStructureHttp({ method: "POST", headers: auth.headers }, deps, ["1"]).status, 405);
  for (const schemas of [[], ["2"], ["1", "1"], [""]]) assert.equal(handleMarketStructureHttp(auth, deps, schemas).status, 400);
  assert.deepEqual(marketStructureSchemaValuesFromUrl("/api/market-structure?schema=1"), ["1"]);
});

test("serves 200 when fresh, STALE after 3 minutes, and 503 when missing, invalid or older than 10 minutes", () => {
  const store = loaded();
  let now = NOW + 1_000;
  const deps = { tokenVerifier, loadSnapshot: () => store.snapshot(), now: () => now };
  const fresh = handleMarketStructureHttp(auth, deps, ["1"]);
  assert.equal(fresh.status, 200);
  assert.equal(JSON.parse(fresh.body).basis, "TICKER_DELTA_ESTIMATE");
  assert.ok(!/authority|price\b|order|limit/i.test(Object.keys(JSON.parse(fresh.body)).join(",")));
  now = NOW + 200_000;
  assert.equal(JSON.parse(handleMarketStructureHttp(auth, deps, ["1"]).body).status, "STALE");
  now = NOW + 700_000;
  const gone = handleMarketStructureHttp(auth, deps, ["1"]);
  assert.equal(gone.status, 503);
  assert.deepEqual(JSON.parse(gone.body), { error: "MARKET_STRUCTURE_UNAVAILABLE" });
  assert.equal(handleMarketStructureHttp(auth, { ...deps, loadSnapshot: () => null }, ["1"]).status, 503);
  assert.equal(handleMarketStructureHttp(auth, { ...deps, loadSnapshot: () => { throw new Error("db path /x"); } }, ["1"]).status, 503);
});

test("the request path only calls the in-memory loader", () => {
  let calls = 0;
  const store = loaded();
  handleMarketStructureHttp(auth, { tokenVerifier, loadSnapshot: () => { calls += 1; return store.snapshot(); }, now: () => NOW }, ["1"]);
  assert.equal(calls, 1);
});
