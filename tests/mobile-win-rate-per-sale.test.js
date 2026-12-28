const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildPaperLearningScreen } = require("../dist/apps/mobile/src/paperLearningScreen.js");
const { buildPerformanceScreen } = require("../dist/apps/mobile/src/performanceModel.js");
const { projectPaperAccounting } = require("../dist/apps/cloud/src/paperAccountingLedger.js");
const { describePaperOrderReason } = require("../dist/apps/mobile/src/paperOrderReason.js");
const { codePaperDecisionOutcome } = require("../dist/apps/cloud/src/paperDecisionOutcome.js");

const T = 1_800_000_000_000;
/** One server cycle as runtime.ts records it: FILL, then PNL with the account's running total, then LEARNING. */
const cycle = (n, side, total, at = T + n * 60_000) => [
  ...(side ? [{ id: `c${n}:FILL`, cycleId: `c${n}`, stage: "FILL", occurredAt: at, market: "KRW-BTC", status: "PASS", fill: { side, quantity: 1, price: 100, fee: 1 } }] : []),
  { id: `c${n}:PNL`, cycleId: `c${n}`, stage: "PNL", occurredAt: at, market: "KRW-BTC", status: "PASS", account: { cash: 1000, equity: 1000 + total, realizedPnL: total, unrealizedPnL: 0 } },
  ...(side ? [{ id: `c${n}:LEARNING`, cycleId: `c${n}`, stage: "LEARNING", occurredAt: at, market: "KRW-BTC", status: "PASS" }] : []),
];
const perf = (...cycles) => buildPaperLearningScreen(cycles.flat(), "RUNNING").performance;

test("a loss after a big win counts as a loss although the running total is still positive", () => {
  const p = perf(cycle(1, "BUY", 0), cycle(2, "SELL", 100), cycle(3, "BUY", 100), cycle(4, "SELL", 70), cycle(5, "BUY", 70), cycle(6, "SELL", 50));
  assert.equal(p.winRate, 1 / 3);
  assert.equal(p.expectancy, 50 / 3, "the mean of +100, -30 and -20");
  assert.equal(p.realizedPnL, 50);
});

test("a win after a big loss counts as a win although the running total is still negative", () => {
  const p = perf(cycle(1, "BUY", 0), cycle(2, "SELL", -100), cycle(3, "BUY", -100), cycle(4, "SELL", -80));
  assert.equal(p.winRate, 0.5);
  assert.equal(p.expectancy, -40);
});

test("a purchase alone has no result, so there is no win rate yet", () => {
  const p = perf(cycle(1, null, 0), cycle(2, "BUY", 0));
  assert.equal(p.winRate, null);
  assert.equal(p.expectancy, null);
  assert.equal(buildPerformanceScreen(p, true, [], T, cycle(2, "BUY", 0)).rows.find((row) => row.label === "승률").value, "아직 없음");
});

test("a sale without an earlier total, or tied with a different one, is left out instead of guessed", () => {
  assert.equal(perf(cycle(1, "SELL", 500)).winRate, null, "500 may be the result of older sales");
  assert.equal(perf(cycle(1, "SELL", 500), cycle(2, "BUY", 500), cycle(3, "SELL", 490)).winRate, 0);
  assert.equal(perf(cycle(1, null, 0), cycle(2, "SELL", 10, T + 120_000), cycle(3, "SELL", 5, T + 120_000)).winRate, null);
});

test("the order in which events arrive does not change the result", () => {
  const events = [cycle(1, "BUY", 0), cycle(2, "SELL", 100), cycle(3, "BUY", 100), cycle(4, "SELL", 70)].flat();
  assert.deepEqual(buildPaperLearningScreen([...events].reverse(), "RUNNING").performance, buildPaperLearningScreen(events, "RUNNING").performance);
});

test("the server ledger really reports a running total that only a sale moves", () => {
  const fill = (id, side, price, at) => ({ id, orderId: `o${id}`, market: "KRW-BTC", side, quantity: 1, price, fee: 0, filledAt: at });
  const fills = [fill("1", "BUY", 100, 1), fill("2", "SELL", 110, 2), fill("3", "BUY", 100, 3), fill("4", "SELL", 95, 4)];
  assert.deepEqual(projectPaperAccounting(1_000, fills).journal.map((row) => row.realizedPnLAfter), [0, 10, 10, 5]);
});

test("every trade permission refusal of the server has its own plain Korean text", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "apps", "cloud", "src", "paperTradePermissionGuard.ts"), "utf8");
  const codes = [...new Set([...source.matchAll(/"(PAPER_TRADE_PERMISSION_[A-Z_]+)"/g)].map((match) => match[1]))];
  assert.equal(codes.length, 10, "a new or renamed code needs its own text");
  const texts = codes.map((code) => {
    const reason = describePaperOrderReason(codePaperDecisionOutcome({ status: "BLOCKED", reason: code }));
    assert.notEqual(reason.category, "UNKNOWN", code);
    assert.match(reason.text, /매매 허가.*주문하지 않았습니다/, code);
    assert.doesNotMatch(reason.text, /[A-Z]/, code);
    return reason.text;
  });
  assert.equal(new Set(texts).size, 10);
});

test("two different totals in the same millisecond never decide a sale by their order (automatic independent review)", () => {
  const start = cycle(1, "BUY", 0), a = cycle(2, "BUY", 40, T + 200_000), b = cycle(3, "BUY", 90, T + 200_000), sale = cycle(4, "SELL", 60, T + 300_000);
  // The total before the sale is either 40 or 90: the sale is a win or a loss, so it is left out.
  for (const order of [[start, a, b, sale], [start, b, a, sale], [sale, b, a, start]]) { const p = perf(...order); assert.equal(p.winRate, null); assert.equal(p.expectancy, null); }
  // The sale's own cycle with two totals in one millisecond.
  const own = (first, second) => [...cycle(4, "SELL", first, T + 300_000), { ...cycle(4, "SELL", second, T + 300_000)[1], id: "c4:PNL2" }];
  for (const twice of [own(60, 10), own(10, 60)]) assert.equal(perf(start, twice).winRate, null);
  // Another cycle sold in between: its total is missing, or came only after this sale's, so part of the change may be its own.
  const other = cycle(3, "SELL", 30, T + 250_000);
  assert.equal(perf(start, [other[0]], sale).winRate, null);
  assert.equal(perf(start, [other[0], { ...cycle(3, "SELL", 60, T + 300_001)[1] }], sale).expectancy, null);
  assert.equal(perf(start, other, sale).expectancy, 30, "+30 and +30 when both totals are there");
  // The same total twice is no doubt.
  assert.equal(perf(start, a, cycle(3, "BUY", 40, T + 200_000), sale).expectancy, 20);
});
