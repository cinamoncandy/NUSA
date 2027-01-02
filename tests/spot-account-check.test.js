"use strict";
// By hand, without a venue. The way through the real execution service, ledger, adapter and comparison is in spot-execution-link.test.js.
const test = require("node:test"), assert = require("node:assert/strict"), x = require("../dist/apps/execution/src/index.js");
const NOW = Date.UTC(2001, 0, 8), A = "KRW-AAA", iso = (ms) => new Date(ms).toISOString();
const entry = (more = {}) => ({ id: "1", walletId: "w", strategyId: "S", symbol: A, side: "BUY", baseQtyRaw: 50n, quoteQtyRaw: 1_000n, ts: iso(NOW), createdAt: iso(NOW), ...more });
const execution = (more = {}, fills = [], booked = false, lastReason = "RECONCILIATION_MATCH") => ({ fills, booked, lastReason, record: { executionId: "e", strategyId: "S", signalId: "s", market: A, side: "BUY", state: "CANCELED", totalFee: "0", feeCurrency: "KRW", createdAt: iso(NOW - 9_000), updatedAt: iso(NOW - 5_000), ...more } });
const fill = { fillId: "f", executionId: "e", exchangeTradeId: "t", quantity: "0.0000002", price: "1000", fee: null, feeCurrency: null, executedAt: iso(NOW - 6_000) };
const books = (more = {}) => ({ accountId: "w", moved: [{ asset: "KRW", amountRaw: 5_000n }], entries: [entry(), entry({ id: "2", side: "SELL", baseQtyRaw: 20n, quoteQtyRaw: 600n })], booked: [{ strategyId: "S", market: A, heldRaw: 20n }, { strategyId: "T", market: A, heldRaw: 10n }], executions: [], seenAssets: ["AAA", "KRW"], askedAtMs: NOW, answeredAtMs: NOW + 1, readAtMs: NOW + 2, settleMs: 1_000, ...more });
const run = (more) => Object.fromEntries(x.spotExpectedBalances(books(more)).map((b) => { assert.equal(b.expected === null, b.why !== null); if (b.expected !== null) assert.deepEqual([b.expected.accountId, b.expected.asset, b.expected.observedAtMs, b.expected.availableBalanceRaw], ["w", b.asset, NOW, b.expected.walletBalanceRaw]); return [b.asset, b.why ?? b.expected.walletBalanceRaw]; }));

test("coins of all strategies, money in and out, movements of both kinds, and every currency somebody knows", () => {
  assert.deepEqual(run(), { AAA: 30n, KRW: 4_600n });
  assert.deepEqual(run({ seenAssets: ["CCC"], moved: [{ asset: "KRW", amountRaw: 5_000n }, { asset: "KRW", amountRaw: -100n }, { asset: "AAA", amountRaw: 7n }, { asset: "DDD", amountRaw: 3n }] }), { AAA: 37n, CCC: 0n, DDD: 3n, KRW: 4_500n });
  assert.deepEqual(run({ moved: [], entries: [], booked: [], seenAssets: [] }), { KRW: 0n });
  assert.deepEqual(x.spotExpectedBalances(books()).map((b) => b.shortByAtMostRaw), [0n, 4n]);
  assert.deepEqual(run({ askedAtMs: NOW, answeredAtMs: NOW, readAtMs: NOW }), { AAA: 30n, KRW: 4_600n }, "three reads in one millisecond");
});

test("what cannot be compared is null with the reason, for its own asset and for the money", () => {
  for (const state of ["INTENT_CREATED", "QUEUED", "SUBMISSION_UNKNOWN", "ACCEPTED", "PARTIALLY_FILLED", "CANCEL_UNKNOWN"]) assert.deepEqual(run({ executions: [execution({ state })] }), { AAA: "ORDER_OPEN", KRW: "ORDER_OPEN" }, state);
  assert.deepEqual(run({ executions: [execution({ state: "ACCEPTED", market: "KRW-BBB" })] }), { AAA: 30n, BBB: "ORDER_OPEN", KRW: "ORDER_OPEN" }, "an order in another market leaves this coin alone");
  const at = (ms) => run({ executions: [execution({ updatedAt: iso(ms) })] }); assert.deepEqual(at(NOW - 1_001), { AAA: 30n, KRW: 4_600n }); for (const ms of [NOW - 1_000, NOW, NOW + 2]) assert.deepEqual(at(ms), { AAA: "JUST_CHANGED", KRW: "JUST_CHANGED" });
  assert.deepEqual(run({ executions: [execution({ updatedAt: iso(NOW) }, [fill], true)] }), { AAA: "JUST_CHANGED", KRW: "JUST_CHANGED" }, "booked makes no difference to that");
  assert.deepEqual(run({ executions: [execution({}, [fill])] }), { AAA: 50n, KRW: "NOT_BOOKED" }, "the coins are known before the money is"); assert.deepEqual(run({ executions: [execution({ totalFee: null }, [fill])] }), { AAA: 50n, KRW: "NOT_BOOKED" });
  assert.deepEqual(run({ entries: [entry({ quoteQtyRaw: undefined }), books().entries[1]] }), { AAA: 30n, KRW: "AMOUNT_MISSING" });
});

test("books that cannot be are an alarm", () => {
  const no = (more, code) => assert.throws(() => run(more), new RegExp(`SPOT_ACCOUNT_${code}`), `${code}`);
  no({ entries: [entry()] }, "LEDGER_AND_POSITIONS_DIFFER"); no({ booked: [] }, "LEDGER_AND_POSITIONS_DIFFER"); no({ entries: [] }, "LEDGER_AND_POSITIONS_DIFFER");
  no({ entries: [entry(), entry()] }, "LEDGER_INVALID"); no({ entries: [entry({ walletId: "v" })] }, "LEDGER_INVALID"); no({ entries: [entry({ side: "buy" })] }, "LEDGER_INVALID");
  for (const symbol of ["BTC-AAA", "AAA", "KRW-KRW", "KRW-", "KRW-aaa"]) no({ entries: [entry({ symbol })] }, "MARKET_INVALID");
  for (const accountId of ["", " ", null]) no({ accountId }, "ID_INVALID"); for (const wrong of [["aaa"], [""], [null]]) no({ seenAssets: wrong }, "ASSET_INVALID");
  for (const wrong of [{ asset: "krw", amountRaw: 1n }, { asset: "KRW", amountRaw: 1 }, { asset: "KRW" }]) no({ moved: [wrong] }, "MOVEMENT_INVALID");
  for (const key of ["askedAtMs", "answeredAtMs", "readAtMs", "settleMs"]) for (const wrong of [undefined, null, NaN, -1, 1.5, "1"]) no({ [key]: wrong }, "TIMES_INVALID");
  no({ answeredAtMs: NOW - 1 }, "TIMES_INVALID"); no({ readAtMs: NOW }, "TIMES_INVALID"); no({ executions: [execution({ updatedAt: "soon" })] }, "RECORD_INVALID");
});
