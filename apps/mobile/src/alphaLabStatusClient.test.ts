import assert from "node:assert/strict";
import test from "node:test";
import { loadAlphaLabStatus } from "./alphaLabStatusClient";
import { clearConfiguredPaperEndpoint, markPaperConnectionVerified, setConfiguredPaperEndpoint } from "./paperConnectionSession";

const BASE = "https://nusa.example.test";
const snapshot = Object.freeze({ schemaVersion: 1, hypotheses: Object.freeze([{ id: "h-1", shortNameKo: "단기 반전", state: "REGISTERED", nextLookDate: "2026-12-01", lastVerdictCode: null }]) });
function verified(): void { clearConfiguredPaperEndpoint(); setConfiguredPaperEndpoint(BASE); markPaperConnectionVerified(BASE); }

test("loads only the validated Lab status projection from the verified endpoint", async () => {
  verified();
  let calls = 0;
  const result = await loadAlphaLabStatus({
    baseUrl: BASE,
    credentialProvider: async () => "session-token",
    request: async (url, init) => {
      calls += 1;
      assert.equal(url, `${BASE}/api/alpha-lab/status`);
      assert.equal(init?.method, "GET");
      return new Response(JSON.stringify(snapshot), { status: 200 });
    },
  });
  assert.equal(result.status, "READY");
  assert.equal(calls, 1);
});

test("does not send credentials until the endpoint is verified", async () => {
  clearConfiguredPaperEndpoint();
  let credentialCalls = 0;
  const result = await loadAlphaLabStatus({ baseUrl: BASE, credentialProvider: async () => { credentialCalls += 1; return "secret"; }, request: async () => new Response("{}") });
  assert.equal(result.status, "NOT_CONFIGURED");
  assert.equal(credentialCalls, 0);
});

test("fails closed when secure credential lookup throws", async () => {
  verified();
  const result = await loadAlphaLabStatus({ baseUrl: BASE, credentialProvider: async () => { throw new Error("credential storage unavailable"); }, request: async () => new Response(JSON.stringify(snapshot), { status: 200 }) });
  assert.equal(result.status, "UNAVAILABLE");
});

test("rejects extra performance fields and a credential rotation in flight", async () => {
  verified();
  const invalid = await loadAlphaLabStatus({ baseUrl: BASE, credentialProvider: async () => "session-token", request: async () => new Response(JSON.stringify({ ...snapshot, returns: 0.4 }), { status: 200 }) });
  assert.equal(invalid.status, "UNAVAILABLE");
  let reads = 0;
  const rotated = await loadAlphaLabStatus({ baseUrl: BASE, credentialProvider: async () => (++reads === 1 ? "session-token" : "rotated-token"), request: async () => new Response(JSON.stringify(snapshot), { status: 200 }) });
  assert.equal(rotated.status, "UNAVAILABLE");
});
