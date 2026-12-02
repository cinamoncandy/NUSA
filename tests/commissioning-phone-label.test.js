"use strict";
// CP4 D2 (WO-RISK-20261202-COMMISSIONING-CP4-DRY-RUN): the phone label "시운전 · 전략 증거 아님" and the rule that strategy summaries never include the
// commissioning account (design section 6 C6, CP3 design T5/T6). Synthetic rows and a throw-away database; no network, no secret.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { COMMISSIONING_LABEL, isCommissioningMarked, strategySummaryOrders, parseOrderHistory, buildOrderHistoryViewModel } = require("../dist/apps/mobile/src/orderHistory.js");
const { paperAccountIdForCapital } = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");
const { COMMISSIONING_PAPER_ACCOUNT_ID } = require("../dist/apps/cloud/src/commissioningAccount.js");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const row = (id, extra = {}) => ({ id, market: "KRW-BTC", side: "BUY", quantity: 0.00018, price: 50_000_000, fee: 4.5, filledAt: "2026-12-02T03:00:00.000Z", status: "FILLED", fills: [{ id: `${id}-f1`, quantity: 0.00018, price: 50_000_000, filledAt: "2026-12-02T03:00:00.000Z" }], ...extra });
const view = (rows) => buildOrderHistoryViewModel({ rawOrders: rows, query: "", filter: "ALL", sort: "TIME_DESC", page: 1, referenceAt: "2026-12-02T04:00:00.000Z" });

test("T3 the label text is exactly the one the owner asked for, and every commissioning marker is recognised (fail closed)", () => {
  assert.equal(COMMISSIONING_LABEL, "시운전 · 전략 증거 아님");
  const marked = [
    { permitClass: "COMMISSIONING" }, { permitClass: " commissioning " }, { permitClass: "SOMETHING_NEW" }, { permitClass: 7 }, { permitClass: "" },
    { grantId: "g1" }, { grantId: 0 }, { commissioning: { permitClass: "COMMISSIONING", grantId: "g1" } }, { commissioning: true },
    { accountId: COMMISSIONING_PAPER_ACCOUNT_ID }, { accountId: "Paper-Commissioning-2" }, { accountId: null }, { accountId: 5 },
  ];
  for (const extra of marked) assert.equal(isCommissioningMarked(row("m", extra)), true, JSON.stringify(extra));
  for (const extra of [{}, { permitClass: "PERMIT" }, { permitClass: "statistical" }, { grantId: null }, { accountId: paperAccountIdForCapital(100_000) }]) assert.equal(isCommissioningMarked(row("s", extra)), false, JSON.stringify(extra));
  assert.equal(isCommissioningMarked(null), false);
});

test("T3 a parsed commissioning order is flagged, and the view model carries it to the screen", () => {
  const rows = [row("o-strategy"), row("o-comm", { permitClass: "COMMISSIONING", grantId: "g1" }), row("o-odd", { permitClass: "NEW_CLASS" })];
  const model = view(rows);
  assert.equal(model.state, "READY");
  assert.deepEqual(Object.fromEntries(model.orders.map((o) => [o.id, o.commissioning])), { "o-strategy": undefined, "o-comm": true, "o-odd": true });
  assert.equal("commissioning" in parseOrderHistory([row("p")])[0], false, "a strategy record keeps its exact shape (persisted checksums)");
});

test("T3 strategy summaries never include a commissioning order (design C6)", () => {
  const entries = parseOrderHistory([row("a"), row("b", { permitClass: "COMMISSIONING" }), row("c", { grantId: "g9" }), row("d", { accountId: COMMISSIONING_PAPER_ACCOUNT_ID }), row("e")]);
  const summary = strategySummaryOrders(entries);
  assert.deepEqual(summary.map((o) => o.id), ["a", "e"]);
  assert.equal(summary.reduce((sum, o) => sum + o.quantity * o.price, 0), 2 * 0.00018 * 50_000_000);
  assert.deepEqual(strategySummaryOrders(parseOrderHistory([row("x", { grantId: "g" })])), []);
});

test("T3 the screens: the order view renders the label for a commissioning order, from one component, with the same text", () => {
  const label = read("apps/mobile/src/commissioningLabel.tsx");
  assert.match(label, /import \{ COMMISSIONING_LABEL \} from "\.\/orderHistory";/, "one source of the text");
  assert.match(label, /testID="commissioning-label"/);
  assert.match(label, /\{COMMISSIONING_LABEL\}/);
  assert.ok(!label.includes("시운전"), "the text lives only in orderHistory.ts");
  const orderView = read("apps/mobile/src/orderHistoryView.tsx");
  assert.match(orderView, /import \{ CommissioningLabel \} from "\.\/commissioningLabel";/);
  assert.match(orderView, /\{order\.commissioning \? <CommissioningLabel \/> : null\}/, "shown per order row, which also holds that order's fills");
  const model = read("apps/mobile/src/orderHistory.ts");
  assert.equal(model.split('"시운전 · 전략 증거 아님"').length - 1, 1);
});

test("T3 no strategy screen can receive the commissioning account: every strategy projection reads one account, scoped by account_id", () => {
  // The cloud's strategy projections (orders, portfolio, P&L) come from the strategy loop only; the phone views read that projection.
  const runtime = read("apps/cloud/src/runtime.ts");
  assert.match(runtime, /buildReadOnlyOrders\(paperSnapshot\)/);
  assert.match(runtime, /buildReadOnlyPortfolio\(paperSnapshot, primaryMarket\)/);
  // Every SQL read of the PAPER ledger tables is scoped by account_id (so a second account can never leak into the first).
  const loop = read("apps/cloud/src/paperTradingExecutionLoop.ts");
  const selects = loop.match(/(?:SELECT|DELETE)[^`"']*?FROM cloud_paper_(?:accounts|account_history|fill_ledger)[^`"']*/g) ?? [];
  assert.ok(selects.length >= 8, `found ${selects.length} statements`);
  for (const sql of selects) assert.match(sql, /WHERE\s+account_id\s*=\s*\?/, sql);
  // The phone views that show P&L read only the strategy projection and name no commissioning source.
  for (const file of ["nowView.tsx", "homeView.tsx", "paperLearningMonitorView.tsx", "portfolioView.tsx"]) assert.ok(!/commissioning/i.test(read(`apps/mobile/src/${file}`)), `${file} reads no commissioning source`);
});
