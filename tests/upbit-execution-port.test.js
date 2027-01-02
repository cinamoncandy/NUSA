const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { UpbitExchangeExecutionPort, UpbitExecutionRestClient, UpbitOrderMutationRestClient } = require("../dist/apps/desktop/src/exchange/upbitExecutionRestClient.js");
const { ExecutionService, InMemoryExecutionRepository } = require("../dist/apps/execution/src/durable-execution.js");
const { UpbitConfigurationError } = require("../dist/apps/desktop/src/exchange/upbitRestAdapter.js");

const credentials = { accessKey: "access-key", secretKey: "secret-key" };
const baseUrl = "https://adapter.test";

function orderFixture(overrides = {}) {
  return {
    uuid: "upbit-order-1",
    identifier: "client-order-1",
    side: "ask",
    ord_type: "limit",
    price: "100",
    state: "wait",
    market: "KRW-BTC",
    created_at: "2026-12-12T00:00:00Z",
    volume: "1",
    remaining_volume: "1",
    reserved_fee: "0",
    remaining_fee: "0",
    paid_fee: "0",
    locked: "0",
    executed_volume: "0",
    trades_count: 0,
    trades: [],
    ...overrides,
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function mutationClient(fetchImpl, options = {}) {
  // Synthetic wire fixture only. No production mutation dispatcher or network fallback.
  const { createUpbitJwt, mapUpbitError } = require("../dist/apps/desktop/src/exchange/upbitRestAdapter.js");
  class FixtureClient extends UpbitOrderMutationRestClient {
    async request(path, query, signal, method = "GET", body) {
      if (method === "GET") return super.request(path, query, signal);
      const queryString = Object.entries(body ?? query).map(([key, value]) => key + "=" + value).join("&");
      const response = await fetchImpl(baseUrl + path + (query ? "?" + new URLSearchParams(query) : ""), {
        method, body: JSON.stringify(body), signal,
        headers: { Authorization: createUpbitJwt(credentials, { queryString, nonce: "synthetic-nonce" }) },
      });
      const payload = await response.json();
      if (!response.ok) throw mapUpbitError(response.status, payload, response.statusText);
      return payload;
    }
  }
  return new FixtureClient({ credentials, baseUrl, nonce: () => "synthetic-nonce", fetchImpl, enableMutationTransport: true, ...options });
}

function requestFixture(overrides = {}) {
  return {
    executionId: "execution-1",
    clientOrderId: "client-order-1",
    market: "KRW-BTC",
    side: "SELL",
    orderType: "LIMIT",
    requestedQuantity: "1",
    requestedQuoteAmount: null,
    limitPrice: "100",
    ...overrides,
  };
}

test("mutation transport requires explicit opt-in and the ordinary execution client remains read-only", async () => {
  assert.throws(() => new UpbitOrderMutationRestClient({ credentials, baseUrl, fetchImpl: async () => jsonResponse(orderFixture()) }), UpbitConfigurationError);
  assert.throws(() => new UpbitOrderMutationRestClient({ credentials, enableMutationTransport: true }), /explicit endpoint/);
  assert.throws(() => new UpbitOrderMutationRestClient({ credentials, baseUrl, enableMutationTransport: true, requestTimeoutMs: 0 }), /requestTimeoutMs/);
  let calls = 0;
  const readOnly = new UpbitExecutionRestClient({ credentials, baseUrl, fetchImpl: async () => { calls += 1; return jsonResponse(orderFixture()); } });
  await assert.rejects(readOnly.submitOrder({ market: "KRW-BTC", side: "ask", ord_type: "market", volume: "1" }));
  await assert.rejects(readOnly.cancelOrder("upbit-order-1"));
  assert.equal(calls, 0);
});

test("market buy, market sell, and limit orders map to Upbit's distinct request shapes", async () => {
  const posted = [];
  const client = mutationClient(async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push({ method: init.method, body, auth: init.headers.Authorization });
    return jsonResponse(orderFixture({ identifier: body.identifier, side: body.side, ord_type: body.ord_type, price: body.price ?? null }));
  });
  const port = new UpbitExchangeExecutionPort(client);
  const results = await Promise.all([
    port.submitOrder(requestFixture({ clientOrderId: "buy-1", side: "BUY", orderType: "MARKET", requestedQuantity: null, requestedQuoteAmount: "5000", limitPrice: null })),
    port.submitOrder(requestFixture({ clientOrderId: "sell-1", side: "SELL", orderType: "MARKET", requestedQuoteAmount: null, limitPrice: null })),
    port.submitOrder(requestFixture()),
  ]);
  assert.deepEqual(results.map((result) => result.status), ["ACCEPTED", "ACCEPTED", "ACCEPTED"]);
  assert.deepEqual(posted.map(({ body }) => body), [
    { market: "KRW-BTC", side: "bid", ord_type: "price", price: "5000", identifier: "buy-1" },
    { market: "KRW-BTC", side: "ask", ord_type: "market", volume: "1", identifier: "sell-1" },
    { market: "KRW-BTC", side: "ask", ord_type: "limit", volume: "1", price: "100", identifier: "client-order-1" },
  ]);
  for (const { method, auth } of posted) {
    assert.equal(method, "POST");
    assert.match(auth, /^Bearer /);
  }
  const tokenPayload = JSON.parse(Buffer.from(posted[2].auth.split(" ")[1].split(".")[1], "base64url").toString("utf8"));
  assert.equal(tokenPayload.query_hash, createHash("sha512").update("market=KRW-BTC&side=ask&ord_type=limit&volume=1&price=100&identifier=client-order-1").digest("hex"));
});

test("limit-buy entries use FOK while the mapping stays synthetic and scoped to the dormant adapter", async () => {
  const posted = [];
  const client = mutationClient(async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    return jsonResponse(orderFixture({ identifier: body.identifier, side: body.side, ord_type: body.ord_type, price: body.price ?? null }));
  });
  const port = new UpbitExchangeExecutionPort(client);
  const result = await port.submitOrder(requestFixture({ clientOrderId: "limit-buy-fok-1", side: "BUY" }));
  assert.equal(result.status, "ACCEPTED");
  assert.deepEqual(posted, [{
    market: "KRW-BTC",
    side: "bid",
    ord_type: "limit",
    volume: "1",
    price: "100",
    identifier: "limit-buy-fok-1",
    time_in_force: "fok",
  }]);
});

test("ambiguous and duplicate-identifier submit results are UNKNOWN and never retried", async () => {
  let transportCalls = 0;
  const transportPort = new UpbitExchangeExecutionPort(mutationClient(async () => { transportCalls += 1; throw new Error("socket reset after request"); }));
  assert.deepEqual(await transportPort.submitOrder(requestFixture()), { status: "UNKNOWN", reasonCode: "UPBIT_SUBMIT_OUTCOME_UNKNOWN" });
  assert.equal(transportCalls, 1);

  let duplicateCalls = 0;
  const duplicatePort = new UpbitExchangeExecutionPort(mutationClient(async () => {
    duplicateCalls += 1;
    return jsonResponse({ error: { name: "identifier_not_unique", message: "duplicate synthetic identifier" } }, 409);
  }));
  assert.deepEqual(await duplicatePort.submitOrder(requestFixture()), { status: "UNKNOWN", reasonCode: "UPBIT_SUBMIT_OUTCOME_UNKNOWN" });
  assert.equal(duplicateCalls, 1);

  for (const status of [408, 418, 429, 500]) {
    let calls = 0;
    const retryableFailurePort = new UpbitExchangeExecutionPort(mutationClient(async () => { calls += 1; return jsonResponse({ error: { name: "temporary_failure", message: "synthetic temporary failure" } }, status); }));
    assert.equal((await retryableFailurePort.submitOrder(requestFixture())).status, "UNKNOWN");
    assert.equal(calls, 1);
  }

  let rejectedCalls = 0;
  for (const status of [400, 401, 403, 404]) {
    const rejectedPort = new UpbitExchangeExecutionPort(mutationClient(async () => { rejectedCalls += 1; return jsonResponse({ error: { name: "invalid_order", message: "synthetic rejection" } }, status); }));
    assert.deepEqual(await rejectedPort.submitOrder(requestFixture()), { status: "REJECTED", reasonCode: "UPBIT_ORDER_REJECTED" });
  }
  assert.equal(rejectedCalls, 4);
});

test("a stalled order lookup is bounded and remains fail-closed", async () => {
  let aborted = false;
  const port = new UpbitExchangeExecutionPort(mutationClient((_url, init) => new Promise((_resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted) { aborted = true; reject(signal.reason); return; }
    signal?.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
  }), { requestTimeoutMs: 5 }));
  await assert.rejects(port.getOrder({ executionId: "execution-1", clientOrderId: "client-order-1", exchangeOrderId: null }), /Upbit transport failed/i);
  assert.equal(aborted, true);
});

test("an ambiguous submission closes only after an explicit not-found response and configured delay", async () => {
  const notFound = [404, { error: { name: "order_not_found", message: "synthetic" } }];
  const after = async ({ wait, lookup = notFound, known = false, fillSeen = false }) => {
    const repository = new InMemoryExecutionRepository();
    const port = new UpbitExchangeExecutionPort(mutationClient(async (_url, init) => {
      const [status, body] = init.method === "POST" ? [429, null] : lookup;
      return jsonResponse(body, status);
    }));
    const service = new ExecutionService(repository, port, true, ...(wait === undefined ? [] : [wait]));
    const { executionId } = await service.createIntent({ strategyId: "synthetic", market: "KRW-BTC", side: "SELL", orderType: "MARKET", requestedQuantity: "1" });
    await service.approveRisk(executionId, "risk-synthetic"); await service.queue(executionId); const sent = await service.submit(executionId);
    if (known) repository.save({ ...sent, exchangeOrderId: "order-1", version: sent.version + 1 }, { transitionId: "known", executionId, fromState: sent.state, toState: sent.state, reasonCode: "SYNTHETIC", metadata: {}, createdAt: sent.updatedAt, sequence: sent.version + 1 });
    if (fillSeen) repository.appendFill({ fillId: "synthetic-fill", executionId, exchangeTradeId: "synthetic-trade", quantity: "0.1", price: "100", fee: null, feeCurrency: null, executedAt: new Date().toISOString() });
    await service.replayRecovery(); return [repository.get(executionId).state, repository.transitions(executionId).at(-1).reasonCode];
  };
  assert.deepEqual(await after({ wait: 0 }), ["REJECTED", "NEVER_ARRIVED"]);
  const open = ["SUBMISSION_UNKNOWN", "UPBIT_SUBMIT_OUTCOME_UNKNOWN"];
  assert.deepEqual(await after({}), open, "the safe default does not release an ambiguous order");
  assert.deepEqual(await after({ wait: 3_600_000 }), open, "the order may still become visible");
  for (const lookup of [[500, null], [429, null], [404, null], [404, { error: { name: "other", message: "synthetic" } }], [400, notFound[1]]]) {
    assert.deepEqual(await after({ wait: 0, lookup }), open, "a non-authoritative lookup cannot release it");
  }
  const known = await after({ wait: 0, known: true });
  assert.equal(known[0], "SUBMISSION_UNKNOWN", "a previously seen exchange order cannot be released");
  assert.notEqual(known[1], "NEVER_ARRIVED");
  const fillSeen = await after({ wait: 0, fillSeen: true });
  assert.equal(fillSeen[0], "SUBMISSION_UNKNOWN", "a previously seen fill cannot be released as never arrived");
});

test("only intents proven never sent can be explicitly closed", async () => {
  const repository = new InMemoryExecutionRepository();
  const service = new ExecutionService(repository, new UpbitExchangeExecutionPort(mutationClient(async () => jsonResponse(null, 500))), true);
  const states = [];
  for (const steps of [0, 1, 2, 3]) {
    const { executionId } = await service.createIntent({ strategyId: "synthetic", market: "KRW-BTC", side: "SELL", orderType: "MARKET", requestedQuantity: "1" });
    if (steps > 0) await service.approveRisk(executionId, "risk-synthetic");
    if (steps > 1) await service.queue(executionId);
    if (steps > 2) await service.submit(executionId);
    if (steps === 3) await assert.rejects(service.closeNeverSent(executionId), /EXECUTION_WAS_SENT/);
    else await service.closeNeverSent(executionId);
    states.push(repository.get(executionId).state);
  }
  assert.deepEqual(states, ["RISK_REJECTED", "CANCELED", "CANCELED", "SUBMISSION_UNKNOWN"]);
  assert.equal(repository.listActive().length, 1);
});

test("ambiguous market-order shapes are rejected before any transport call", async () => {
  let calls = 0;
  const port = new UpbitExchangeExecutionPort(mutationClient(async () => { calls += 1; return jsonResponse(orderFixture()); }));
  const result = await port.submitOrder(requestFixture({ side: "BUY", orderType: "MARKET", requestedQuantity: "1", requestedQuoteAmount: "5000", limitPrice: null }));
  assert.deepEqual(result, { status: "REJECTED", reasonCode: "UPBIT_ORDER_REQUEST_INVALID" });
  assert.equal(calls, 0);
});

test("restart reconciliation finds an ambiguous submit by identifier and records partial fills once", async () => {
  const repository = new InMemoryExecutionRepository();
  const firstCalls = [];
  const firstPort = new UpbitExchangeExecutionPort(mutationClient(async (url, init) => {
    firstCalls.push({ url, method: init.method });
    throw new Error("socket reset after exchange acceptance");
  }));
  const firstService = new ExecutionService(repository, firstPort, true);
  let record = await firstService.createIntent({ strategyId: "synthetic", market: "KRW-BTC", side: "SELL", orderType: "LIMIT", requestedQuantity: "1", limitPrice: "100" });
  record = await firstService.approveRisk(record.executionId, "risk-synthetic");
  record = await firstService.queue(record.executionId);
  record = await firstService.submit(record.executionId);
  assert.equal(record.state, "SUBMISSION_UNKNOWN");
  assert.deepEqual(firstCalls.map((call) => call.method), ["POST"]);

  const lookupCalls = [];
  const restartedPort = new UpbitExchangeExecutionPort(mutationClient(async (url, init) => {
    lookupCalls.push({ url, method: init.method });
    return jsonResponse(orderFixture({
      uuid: "found-after-restart",
      identifier: record.clientOrderId,
      state: "cancel",
      executed_volume: "0.4",
      remaining_volume: "0.6",
      paid_fee: "0.01",
      trades_count: 1,
      trades: [{ uuid: "trade-1", volume: "0.4", price: "100", fee: "0.01", created_at: "2026-12-12T00:01:00Z" }],
    }));
  }));
  const restartedService = new ExecutionService(repository, restartedPort, true);
  [record] = await restartedService.replayRecovery();
  assert.equal(record.state, "CANCELED");
  assert.equal(record.exchangeOrderId, "found-after-restart");
  assert.equal(record.filledQuantity, "0.4");
  assert.equal(record.remainingQuantity, "0.6");
  assert.equal(record.totalFee, "0.01");
  assert.equal(record.feeCurrency, "KRW");
  assert.equal(repository.fills(record.executionId).length, 1);
  assert.match(lookupCalls[0].url, new RegExp(`identifier=${record.clientOrderId}`));
  assert.deepEqual(lookupCalls.map((call) => call.method), ["GET"]);
});

test("cancel response containing partial fills persists them before reaching CANCELED", async () => {
  const methods = [];
  let identifier;
  const client = mutationClient(async (_url, init) => {
    methods.push(init.method);
    if (init.method === "POST") {
      identifier = JSON.parse(init.body).identifier;
      return jsonResponse(orderFixture({ identifier }));
    }
    if (init.method === "DELETE") return jsonResponse(orderFixture({
      identifier,
      state: "cancel",
      executed_volume: "0.4",
      remaining_volume: "0.6",
      paid_fee: "0.01",
      trades_count: 1,
      trades: [{ uuid: "cancel-trade", volume: "0.4", price: "100", fee: "0.01", created_at: "2026-12-12T00:02:00Z" }],
    }));
    throw new Error(`unexpected method ${init.method}`);
  });
  const repository = new InMemoryExecutionRepository();
  const service = new ExecutionService(repository, new UpbitExchangeExecutionPort(client), true);
  let record = await service.createIntent({ strategyId: "synthetic", market: "KRW-BTC", side: "SELL", orderType: "LIMIT", requestedQuantity: "1", limitPrice: "100" });
  record = await service.approveRisk(record.executionId, "risk-synthetic");
  record = await service.queue(record.executionId);
  record = await service.submit(record.executionId);
  record = await service.requestCancel(record.executionId);
  record = await service.cancel(record.executionId);
  assert.equal(record.state, "CANCELED");
  assert.equal(record.filledQuantity, "0.4");
  assert.equal(record.totalFee, "0.01");
  assert.equal(repository.fills(record.executionId).length, 1);
  assert.deepEqual(methods, ["POST", "DELETE"]);
});

test("cancel response that confirms an open partial order preserves cancel intent", async () => {
  const methods = [];
  let identifier;
  const client = mutationClient(async (_url, init) => {
    methods.push(init.method);
    if (init.method === "POST") {
      identifier = JSON.parse(init.body).identifier;
      return jsonResponse(orderFixture({ identifier }));
    }
    return jsonResponse(orderFixture({
      identifier,
      state: methods.filter((method) => method === "DELETE").length === 1 ? "wait" : "cancel",
      executed_volume: "0.4",
      remaining_volume: "0.6",
      trades_count: 1,
      trades: [{ uuid: "open-partial-trade", volume: "0.4", price: "100", fee: "0.01", created_at: "2026-12-12T00:02:30Z" }],
    }));
  });
  const repository = new InMemoryExecutionRepository();
  const service = new ExecutionService(repository, new UpbitExchangeExecutionPort(client), true);
  let record = await service.createIntent({ strategyId: "synthetic", market: "KRW-BTC", side: "SELL", orderType: "LIMIT", requestedQuantity: "1", limitPrice: "100" });
  record = await service.approveRisk(record.executionId, "risk-synthetic");
  record = await service.queue(record.executionId);
  record = await service.submit(record.executionId);
  record = await service.requestCancel(record.executionId);
  record = await service.cancel(record.executionId);
  assert.equal(record.state, "CANCEL_REQUESTED");
  assert.equal(record.filledQuantity, "0.4");
  assert.equal(repository.fills(record.executionId).length, 1);
  record = await service.cancel(record.executionId);
  assert.equal(record.state, "CANCELED");
  assert.equal(record.filledQuantity, "0.4");
  assert.equal(repository.fills(record.executionId).length, 1);
  assert.deepEqual(methods, ["POST", "DELETE", "DELETE"]);
});

test("ambiguous cancel is queried before retrying and preserves cancel intent across restart", async () => {
  const repository = new InMemoryExecutionRepository();
  const methods = [];
  let identifier;
  const client = mutationClient(async (_url, init) => {
    methods.push(init.method);
    if (init.method === "POST") {
      identifier = JSON.parse(init.body).identifier;
      return jsonResponse(orderFixture({ uuid: "accepted-order", identifier }));
    }
    if (init.method === "DELETE" && methods.filter((method) => method === "DELETE").length === 1) throw new Error("cancel response lost");
    if (init.method === "GET") return jsonResponse(orderFixture({ uuid: "accepted-order", identifier }));
    return jsonResponse(orderFixture({ uuid: "accepted-order", identifier, state: "cancel" }));
  });
  let service = new ExecutionService(repository, new UpbitExchangeExecutionPort(client), true);
  let record = await service.createIntent({ strategyId: "synthetic", market: "KRW-BTC", side: "SELL", orderType: "LIMIT", requestedQuantity: "1", limitPrice: "100" });
  record = await service.approveRisk(record.executionId, "risk-synthetic");
  record = await service.queue(record.executionId);
  record = await service.submit(record.executionId);
  record = await service.requestCancel(record.executionId);
  record = await service.cancel(record.executionId);
  assert.equal(record.state, "RECONCILIATION_REQUIRED");
  assert.deepEqual(methods, ["POST", "DELETE"]);

  service = new ExecutionService(repository, new UpbitExchangeExecutionPort(client), true);
  [record] = await service.replayRecovery();
  assert.equal(record.state, "CANCEL_REQUESTED");
  assert.deepEqual(methods, ["POST", "DELETE", "GET"]);
  [record] = await service.replayRecovery();
  assert.equal(record.state, "CANCELED");
  assert.deepEqual(methods, ["POST", "DELETE", "GET", "DELETE"]);
});

test("malformed exchange fills fail closed instead of entering the execution ledger", async () => {
  const port = new UpbitExchangeExecutionPort(mutationClient(async () => jsonResponse(orderFixture({
    state: "cancel",
    executed_volume: "0.4",
    trades_count: 1,
    trades: [{ uuid: "wrong-volume", volume: "0.3", price: "100", fee: "0", created_at: "2026-12-12T00:03:00Z" }],
  }))));
  await assert.rejects(port.getOrder({ executionId: "execution-1", clientOrderId: "client-order-1", exchangeOrderId: "upbit-order-1" }), /UPBIT_EXECUTED_VOLUME_MISMATCH/);
});

test("repeated partial-fill reconciliation is idempotent and full fills map terminally", async () => {
  const partialOrder = orderFixture({ state: "wait", executed_volume: "0.4", remaining_volume: "0.6", paid_fee: "0.01", trades_count: 1, trades: [{ uuid: "repeat-trade", volume: "0.4", price: "100", fee: "0.01", created_at: "2026-12-12T00:04:00Z" }] });
  const repository = new InMemoryExecutionRepository();
  let identifier;
  const client = mutationClient(async (_url, init) => {
    if (init.method === "POST") {
      identifier = JSON.parse(init.body).identifier;
      return jsonResponse(orderFixture({ identifier }));
    }
    return jsonResponse({ ...partialOrder, identifier });
  });
  const port = new UpbitExchangeExecutionPort(client);
  const service = new ExecutionService(repository, port, true);
  let record = await service.createIntent({ strategyId: "synthetic", market: "KRW-BTC", side: "SELL", orderType: "LIMIT", requestedQuantity: "1", limitPrice: "100" });
  record = await service.approveRisk(record.executionId, "risk-repeat-fill");
  record = await service.queue(record.executionId);
  record = await service.submit(record.executionId);
  record = await service.reconcile(record.executionId);
  assert.equal(record.state, "PARTIALLY_FILLED");
  record = await service.reconcile(record.executionId);
  assert.equal(record.state, "PARTIALLY_FILLED");
  assert.equal(repository.fills(record.executionId).length, 1);

  const filledPort = new UpbitExchangeExecutionPort(mutationClient(async () => jsonResponse(orderFixture({
    state: "done",
    executed_volume: "1",
    remaining_volume: "0",
    paid_fee: "0.02",
    trades_count: 1,
    trades: [{ uuid: "full-trade", volume: "1", price: "100", fee: "0.02", created_at: "2026-12-12T00:05:00Z" }],
  }))));
  const snapshot = await filledPort.getOrder({ executionId: "execution-1", clientOrderId: "client-order-1", exchangeOrderId: null });
  assert.equal(snapshot.state, "FILLED");
  assert.equal(snapshot.fills[0].quantity, "1");
});

test("explicit opt-in cannot sign or transmit any mutation, including direct transport calls", async () => {
  let calls = 0;
  const client = new UpbitOrderMutationRestClient({
    credentials, baseUrl, enableMutationTransport: true,
    nonce: () => { calls++; return "synthetic"; },
    fetchImpl: async () => { calls++; return jsonResponse(orderFixture()); },
  });
  await assert.rejects(client.createOrderMutation({ market: "KRW-BTC", identifier: "client-order-1", side: "ask", ord_type: "market", volume: "1" }), { name: "LiveMutationDisabledError" });
  await assert.rejects(client.cancelOrderMutation({ uuid: "upbit-order-1" }), { name: "LiveMutationDisabledError" });
  await assert.rejects(client.request("/v1/order", {}, undefined, "DELETE"), { name: "LiveMutationDisabledError" });
  const port = new UpbitExchangeExecutionPort(client);
  assert.deepEqual(await port.submitOrder(requestFixture()), { status: "REJECTED", reasonCode: "UPBIT_MUTATION_DISABLED" });
  assert.deepEqual(await port.cancelOrder({ ...requestFixture(), exchangeOrderId: "upbit-order-1" }),
    { status: "UNKNOWN", reasonCode: "UPBIT_MUTATION_DISABLED" });
  assert.equal(calls, 0);
});

test("accepted Upbit orders that terminate as cancel become closed and preserve any returned fills", async () => {
  const { SqliteDatabase } = require("../dist/packages/storage/src/index.js");
  const { SqliteDurableExecutionRepository } = require("../dist/packages/storage/src/durable-execution.js");
  const repositoryFactories = [
    { name: "memory", create: () => ({ repository: new InMemoryExecutionRepository(), close: () => {} }) },
    { name: "sqlite", create: () => {
      const db = new SqliteDatabase(":memory:");
      return { repository: new SqliteDurableExecutionRepository(db), close: () => db.close() };
    } },
  ];
  const scenarios = [
    { name: "FOK limit buy without a fill", request: requestFixture({ side: "BUY" }), order: {}, expectedQuantity: "0", expectedFillCount: 0 },
    { name: "limit sell canceled outside the engine", request: requestFixture({ side: "SELL" }), order: {}, expectedQuantity: "0", expectedFillCount: 0 },
    { name: "market sell without a fill", request: requestFixture({ side: "SELL", orderType: "MARKET", limitPrice: null }), order: {}, expectedQuantity: "0", expectedFillCount: 0 },
    {
      name: "market buy canceled after a fill",
      request: requestFixture({ side: "BUY", orderType: "MARKET", requestedQuantity: null, requestedQuoteAmount: "101", limitPrice: null }),
      order: {
        executed_volume: "1",
        remaining_volume: "0",
        trades_count: 1,
        trades: [{ uuid: "cancelled-market-buy-fill", volume: "1", price: "100", fee: "0.05", created_at: "2026-12-12T00:02:00Z" }],
        paid_fee: "0.05",
      },
      expectedQuantity: "1",
      expectedFillCount: 1,
    },
  ];

  for (const repositoryFactory of repositoryFactories) {
    for (const scenario of scenarios) {
      const { repository, close } = repositoryFactory.create();
      const methods = [];
      let submitted;
      const client = mutationClient(async (_url, init) => {
        methods.push(init.method);
        if (init.method === "POST") {
          submitted = JSON.parse(init.body);
          return jsonResponse(orderFixture({
            uuid: "accepted-order",
            identifier: submitted.identifier,
            side: submitted.side,
            ord_type: submitted.ord_type,
            price: submitted.price ?? null,
          }), 201);
        }
        return jsonResponse(orderFixture({
          uuid: "accepted-order",
          identifier: submitted.identifier,
          side: submitted.side,
          ord_type: submitted.ord_type,
          price: submitted.price ?? null,
          state: "cancel",
          ...scenario.order,
        }));
      });
      try {
        const service = new ExecutionService(repository, new UpbitExchangeExecutionPort(client), true);
        let record = await service.createIntent({
          strategyId: "synthetic",
          market: "KRW-BTC",
          side: scenario.request.side,
          orderType: scenario.request.orderType,
          requestedQuantity: scenario.request.requestedQuantity,
          requestedQuoteAmount: scenario.request.requestedQuoteAmount,
          limitPrice: scenario.request.limitPrice,
        });
        record = await service.approveRisk(record.executionId, "synthetic-risk");
        record = await service.queue(record.executionId);
        record = await service.submit(record.executionId);
        assert.equal(record.state, "ACCEPTED", `${repositoryFactory.name}: ${scenario.name} accepted`);

        [record] = await service.replayRecovery();

        assert.equal(record.state, "CANCELED", `${repositoryFactory.name}: ${scenario.name} terminal state`);
        assert.equal(record.filledQuantity, scenario.expectedQuantity, `${repositoryFactory.name}: ${scenario.name} filled quantity`);
        assert.equal(repository.fills(record.executionId).length, scenario.expectedFillCount, `${repositoryFactory.name}: ${scenario.name} fill rows`);
        assert.deepEqual(await service.listActiveExecutions(), [], `${repositoryFactory.name}: ${scenario.name} closed active set`);
        assert.deepEqual(methods, ["POST", "GET"], `${repositoryFactory.name}: ${scenario.name} transport calls`);
      } finally {
        close();
      }
    }
  }
});
