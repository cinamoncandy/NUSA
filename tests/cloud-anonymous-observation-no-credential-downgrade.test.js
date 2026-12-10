const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

// The flag is read when the server starts, so set it before requiring the server module.
process.env.NUSA_CLOUD_ANONYMOUS_OBSERVATION = "1";
const { startCloudDashboardServer } = require("../dist/apps/cloud/src/server.js");
const { hasAuthorizationHeader } = require("../dist/apps/cloud/src/observation/anonymousObservationScope.js");

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers: { connection: "close", ...headers } }, (res) => {
      let body = ""; res.setEncoding("utf8"); res.on("data", (c) => { body += c; }); res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject); req.end();
  });
}

test("any Authorization header counts as a presented credential", () => {
  for (const value of ["Bearer", "Bearer ", "Basic abc", "Bearer a b", "garbage", "Bearer valid-looking-token"]) assert.equal(hasAuthorizationHeader({ authorization: value }), true, value);
  assert.equal(hasAuthorizationHeader({}), false);
  assert.equal(hasAuthorizationHeader({ authorization: "" }), false);
});

test("a malformed or wrong credential is rejected and never downgraded to anonymous observation", async () => {
  const owner = Object.freeze({ userId: "owner", email: "owner@example.test", scopes: Object.freeze(["dashboard:read"]) });
  const verifier = Object.freeze({ ownerPrincipal: owner, verify: (token) => token === "owner-token" ? owner : undefined });
  const privateFields = Object.freeze({
    schemaVersion: 1,
    liveAuthority: "NONE",
    productionMutationAllowed: false,
    orders: Object.freeze([Object.freeze({ id: "existing-public-order-projection" })]),
    closedTrades: Object.freeze([]),
    positions: Object.freeze([Object.freeze({ symbol: "KRW-BTC", quantity: 7, averagePrice: 11, markPrice: 12, unrealizedPnl: 7 })]),
    riskSummary: Object.freeze({ evaluatedAt: 123, consecutiveLosses: 4 }),
    strategyStats: Object.freeze([]),
    futurePrivateField: Object.freeze({ accountSecret: "must-not-be-public" })
  });
  const handle = startCloudDashboardServer({ port: 42331, tokenVerifier: verifier, loadDashboard: () => { throw new Error("not used"); }, loadPaperOperations: () => privateFields });
  try {
    await new Promise((r) => setTimeout(r, 50));
    for (const authorization of ["Bearer", "Basic abc", "Bearer a b", "Bearer wrong-token"]) {
      const res = await get(handle.port ?? 42331, "/api/paper-operations", { authorization });
      assert.equal(res.status, 401, `${authorization} -> ${res.status} ${res.body}`);
    }
    const anonymous = await get(handle.port ?? 42331, "/api/paper-operations");
    assert.equal(anonymous.status, 200, "no credential at all is the anonymous observation path");
    const anonymousBody = JSON.parse(anonymous.body);
    assert.deepEqual(anonymousBody.orders, privateFields.orders, "the established public observation projection remains available");
    for (const field of ["closedTrades", "positions", "riskSummary", "strategyStats"]) {
      assert.equal(Object.hasOwn(anonymousBody, field), false, `anonymous response includes ${field}`);
    }
    assert.equal(Object.hasOwn(anonymousBody, "futurePrivateField"), false, "unknown future fields are private by default");

    const authenticated = await get(handle.port ?? 42331, "/api/paper-operations", { authorization: "Bearer owner-token" });
    assert.equal(authenticated.status, 200);
    const authenticatedBody = JSON.parse(authenticated.body);
    for (const field of ["closedTrades", "positions", "riskSummary", "strategyStats"]) {
      assert.deepEqual(authenticatedBody[field], privateFields[field], `authenticated response omits ${field}`);
    }
    assert.deepEqual(authenticatedBody.futurePrivateField, privateFields.futurePrivateField, "authenticated response retains owner-only future fields");
  } finally { await handle.close?.(); handle.stop?.(); }
});
