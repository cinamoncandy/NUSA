import assert from "node:assert/strict";
import test from "node:test";
import { buildMarketStructureSnapshot } from "../../../packages/contracts/src/marketStructureBuilder";
import { loadMarketStructure } from "./marketStructureClient";
import { clearConfiguredPaperEndpoint, markPaperConnectionVerified, setConfiguredPaperEndpoint } from "./paperConnectionSession";

const BASE = "https://nusa.example.test";
const NOW = Date.UTC(2026, 11, 21, 3, 0, 30);
const snapshot = buildMarketStructureSnapshot({ nowMs: NOW, markets: [{ id: "KRW-AAA", recordedFromMs: NOW - 3_600_000, trades: [] }] });
function verified(): void { clearConfiguredPaperEndpoint(); setConfiguredPaperEndpoint(BASE); markPaperConnectionVerified(BASE); }

test("loads only the validated projection from the verified endpoint with schema=1", async () => {
  verified();
  let calls = 0;
  const result = await loadMarketStructure({
    baseUrl: BASE,
    credentialProvider: async () => "session-token",
    request: async (url, init) => {
      calls += 1;
      assert.equal(url, `${BASE}/api/market-structure?schema=1`);
      assert.equal(init?.method, "GET");
      assert.equal(init?.redirect, "error");
      return new Response(JSON.stringify(snapshot), { status: 200 });
    },
  });
  assert.equal(result.status, "READY");
  assert.equal(calls, 1);
});

test("does not send credentials until the endpoint is verified or over a non-secure address", async () => {
  clearConfiguredPaperEndpoint();
  let credentialCalls = 0;
  const unverified = await loadMarketStructure({ baseUrl: BASE, credentialProvider: async () => { credentialCalls += 1; return "secret"; }, request: async () => new Response("{}") });
  assert.equal(unverified.status, "NOT_CONFIGURED");
  assert.equal(credentialCalls, 0);
  const plain = "http://nusa.example.test";
  clearConfiguredPaperEndpoint(); setConfiguredPaperEndpoint(plain); markPaperConnectionVerified(plain);
  const insecure = await loadMarketStructure({ baseUrl: plain, credentialProvider: async () => "secret", request: async () => new Response("{}") });
  assert.equal(insecure.status, "UNAVAILABLE");
});

test("503, bad format, extra fields and credential errors all fail closed, never an empty success", async () => {
  verified();
  const run = (response: () => Response, provider: () => Promise<string | null> = async () => "t") => loadMarketStructure({ baseUrl: BASE, credentialProvider: provider, request: async () => response() });
  const missing = await run(() => new Response(JSON.stringify({ error: "MARKET_STRUCTURE_UNAVAILABLE" }), { status: 503 }));
  assert.equal(missing.status, "UNAVAILABLE");
  assert.equal(missing.status === "UNAVAILABLE" ? missing.reason : "", "서버에 아직 시장 구조 값이 없습니다.");
  // Option off on the server: the route is absent (404). Say so in plain words, not as a raw status code, and still never as a value.
  const off = await run(() => new Response("", { status: 404 }));
  assert.equal(off.status, "UNAVAILABLE");
  assert.equal(off.status === "UNAVAILABLE" ? off.reason : "", "서버에서 아직 시장 구조를 켜지 않았어요.");
  assert.equal((await run(() => new Response("{}", { status: 200 }))).status, "UNAVAILABLE");
  assert.equal((await run(() => new Response(JSON.stringify({ ...snapshot, liveAuthority: "NONE" }), { status: 200 }))).status, "UNAVAILABLE");
  assert.equal((await run(() => new Response("{}"), async () => { throw new Error("storage"); })).status, "UNAVAILABLE");
  assert.equal((await run(() => new Response("{}"), async () => null)).status, "NOT_CONFIGURED");
});

test("a session or endpoint change during the request discards the response", async () => {
  verified();
  let calls = 0;
  const result = await loadMarketStructure({
    baseUrl: BASE,
    credentialProvider: async () => { calls += 1; return calls === 1 ? "first" : "second"; },
    request: async () => new Response(JSON.stringify(snapshot), { status: 200 }),
  });
  assert.equal(result.status, "UNAVAILABLE");
});
