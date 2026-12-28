const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const dist = (file) => require(path.join(root, "dist/apps/mobile/src", file));
const { krwPrice } = dist("krwPrice.js");
const { buildOrderHistoryViewModel } = dist("orderHistory.js");
const { advanceBanner } = dist("eventBannerModel.js");
const order = (id, price, filledAt = new Date().toISOString()) => ({ id, market: "KRW-SHIB", side: "BUY", quantity: 1000, price, fee: 1, filledAt, status: "FILLED" });

/** The real screen with plain host elements; every model it uses is the compiled app code. */
function renderHistory(rawOrders) {
  const mobile = path.join(root, "apps/mobile/node_modules");
  const React = require(path.join(mobile, "react"));
  const renderer = require(path.join(mobile, "react-test-renderer"));
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const pass = (names) => Object.fromEntries(names.map((name) => [name, name]));
  const stubs = {
    react: React,
    "react-native": { ...pass(["ActivityIndicator", "RefreshControl", "ScrollView", "Text", "View"]), StyleSheet: { create: (styles) => styles, hairlineWidth: 1 } },
    "./components": pass(["NusaButton", "NusaTextField", "StatusChip"]),
    "./uxPrimitives": pass(["InlineNotice", "ScreenHeader", "SegmentedControl"]),
    "./aiKit": pass(["AiShell", "GlassPanel", "PanelLabel"]),
    "./commissioningLabel": pass(["CommissioningLabel"]),
    "./ThemeProvider": { useTheme: () => ({ theme: { colors: {} } }) },
    "./designSystem": { labelFont: (v) => v, readableFont: (v) => v },
  };
  const source = fs.readFileSync(path.join(root, "apps/mobile/src/orderHistoryView.tsx"), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (id) => stubs[id] ?? dist(`${id.slice(2)}.js`));
  let tree;
  renderer.act(() => { tree = renderer.create(React.createElement(mod.exports.OrderHistoryView, { rawOrders, closedTrades: undefined, orderHistoryTruncationPossible: false, error: null, refreshing: false, onRefresh() {} })); });
  const byId = (testID) => tree.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);
  return { byId, act: renderer.act, notices: () => tree.root.findAllByType("InlineNotice").map((node) => `${node.props.title} ${node.props.detail}`), texts: () => tree.root.findAllByType("Text").map((node) => node.children.join("")) };
}

test("a search without a match keeps the search box and the filters, so the person can go back", () => {
  const screen = renderHistory([order("a", 0.0123)]);
  screen.act(() => screen.byId("order-history-search")[0].props.onChangeText("zzz"));
  assert.equal(screen.byId("order-history-no-match").length, 1);
  for (const id of ["order-history-filters", "order-history-periods", "order-history-sorts"]) assert.equal(screen.byId(id).length, 1, id);
  assert.equal(screen.byId("order-history-list").length, 0);
  screen.act(() => screen.byId("order-history-search")[0].props.onChangeText(""));
  assert.equal(screen.byId("order-history-list").length, 1);
});

test("no order at all says so and offers no filters", () => {
  const screen = renderHistory([]);
  assert.match(screen.notices().join("|"), /아직 주문이 없습니다/);
  assert.equal(screen.byId("order-history-search").length, 0);
});

test("a broken record is explained in Korean, without the internal error text", () => {
  const screen = renderHistory([{ id: "x" }]);
  assert.match(screen.notices()[0], /형식이 올바르지 않아/);
  assert.doesNotMatch(screen.notices()[0], /order|invalid/);
});

test("a coin below 1 won keeps its price", () => {
  assert.deepEqual([0.01234, 0.00000456, 12.4, 999.5, 1000, 145_230_000].map(krwPrice), ["₩0.01234", "₩0.00000456", "₩12.4", "₩999.5", "₩1,000", "₩145,230,000"]);
  assert.ok(renderHistory([order("a", 0.0123)]).texts().includes("₩0.0123"));
});

test("the fill banner writes prices by the same rule", () => {
  const event = (id, price) => ({ id, stage: "FILL", occurredAt: 1, market: "KRW-SHIB", status: "PASS", fill: { side: "BUY", quantity: 1, price, fee: 1 } });
  for (const price of [0.01234, 12.4, 999.5, 1000, 145_230_000]) {
    const base = advanceBanner(null, [], false);
    const { banner } = advanceBanner(base.cursor, [event("f", price)], false);
    assert.ok(banner.detail.includes(`체결가 ${krwPrice(price)} ·`), banner.detail);
  }
});

test("오늘 is the Korean calendar day, not the last 24 hours", () => {
  const today = (filledAt) => buildOrderHistoryViewModel({ rawOrders: [order("a", 1, filledAt)], query: "", filter: "ALL", sort: "TIME_DESC", page: 1, period: "TODAY", referenceAt: "2026-12-28T01:00:00.000Z" }).total;
  assert.equal(today("2026-12-27T14:59:59.000Z"), 0, "23:59 KST yesterday, only 10 hours ago");
  assert.equal(today("2026-12-27T15:00:00.000Z"), 1, "00:00 KST today");
});
