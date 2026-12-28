"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const src = (file) => fs.readFileSync(path.join(root, "apps/mobile/src", file), "utf8");
const dist = (file) => path.join(root, "dist/apps/mobile/src", file);
const { knownPaperPerformance } = require(dist("paperPerformanceKnown.js"));
const { buildPaperLearningScreen } = require(dist("paperLearningScreen.js"));
const { buildPerformanceScreen } = require(dist("performanceModel.js"));
const { RECORDS_GROUPS } = require(dist("recordsScreenModel.js"));

const event = (id, occurredAt, equity) => ({ id, cycleId: id, market: "KRW-BTC", occurredAt, stage: "PNL", status: "PASS", account: { cash: equity, equity, realizedPnL: 0, unrealizedPnL: 0 } });

test("a failed server response leaves the PAPER result unknown, and a real account event with 0 profit stays a real 0", () => {
  const failed = knownPaperPerformance(buildPaperLearningScreen([], "PAUSED", "UNAVAILABLE"));
  for (const key of ["realizedPnL", "unrealizedPnL", "maxDrawdown", "completedCycles", "filledCycles", "fees", "turnover"]) assert.equal(failed[key], null, key);
  const measured = knownPaperPerformance(buildPaperLearningScreen([event("a", 1_000, 100)], "RUNNING"));
  assert.equal(measured.realizedPnL, 0);
  assert.equal(measured.maxDrawdown, 0);
});

test("a 5% fall from the peak reads as 5%, not as 0 won", () => {
  const state = buildPaperLearningScreen([event("a", 1_000, 100), event("b", 2_000, 95)], "RUNNING");
  const row = buildPerformanceScreen(state.performance, true, [], 2_000, state.timeline).rows.find((r) => r.label === "최대 낙폭");
  assert.equal(row.value, "−5.00%");
  assert.equal(row.tone, "neg");
});

test("the performance screen reads 알 수 없음 when the server sent events but none with an account", () => {
  const { account: _account, ...noAccount } = event("a", 1_000, 100);
  const state = buildPaperLearningScreen([noAccount], "RUNNING");
  const screen = buildPerformanceScreen(state.performance, true, [], 2_000, state.timeline);
  for (const label of ["총 손익", "실현 손익", "평가 손익", "최대 낙폭", "체결 사이클 / 전체"]) assert.equal(screen.rows.find((r) => r.label === label).value, "알 수 없음", label);
  assert.doesNotMatch(screen.headline, /체결이 없어/, "no fill count was measured either");
  const measured = buildPaperLearningScreen([event("a", 1_000, 100)], "RUNNING");
  assert.equal(buildPerformanceScreen(measured.performance, true, [], 2_000, measured.timeline).rows.find((r) => r.label === "총 손익").value, "₩0");
});

test("the monitor shows the result only through the known values", () => {
  const view = src("paperLearningMonitorView.tsx");
  assert.match(view, /knownPaperPerformance\(state\)/);
  assert.doesNotMatch(view, /state\.performance\.(realizedPnL|unrealizedPnL|maxDrawdown|completedCycles|filledCycles|fees|turnover)/);
});

test("records entries whose screen has no content say so", () => {
  const last = RECORDS_GROUPS.at(-1);
  assert.equal(last.title, "준비 중", "they stand together at the end");
  const notReady = last.items.map((item) => item.destination).sort();
  for (const group of RECORDS_GROUPS.slice(0, -1)) for (const item of group.items) assert.notEqual(item.hint, "", item.title);
  assert.match(src("recordsView.tsx"), /준비 중이라 아직 볼 내용이 없어요/, "a screen reader hears it on each entry");
  assert.deepEqual(notReady, ["Help", "Risk", "Strategies", "SystemStatus"]);
  // When one of these screens gets real content, this fails so the hint is updated with it.
  assert.match(fs.readFileSync(path.join(root, "apps/mobile/App.tsx"), "utf8"), /<StrategiesView presentation=\{\{ champion: null, challenger: null, evidenceStatus: "UNAVAILABLE" \}\} \/>/);
  assert.match(src("moreDetailView.tsx"), />준비 중</);
});

function renderConfirm(props) {
  const mobile = path.join(root, "apps/mobile/node_modules");
  const React = require(path.join(mobile, "react"));
  const renderer = require(path.join(mobile, "react-test-renderer"));
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const stubs = {
    react: React,
    "react-native": { View: "View", StyleSheet: { create: (styles) => styles } },
    "./components": { NusaButton: "NusaButton" },
    "./uxPrimitives": { InlineNotice: "InlineNotice" },
  };
  const code = ts.transpileModule(src("confirmAction.tsx"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (id) => stubs[id] ?? require(id));
  let tree;
  renderer.act(() => { tree = renderer.create(React.createElement(mod.exports.ConfirmAction, props)); });
  const ids = () => tree.root.findAll((node) => node.type === "NusaButton").map((node) => node.props.testID);
  const press = (testID) => renderer.act(() => { tree.root.find((node) => node.type === "NusaButton" && node.props.testID === testID).props.onPress(); });
  return { ids, press };
}

test("a destructive action runs only on the second press, once, and 취소 runs nothing", () => {
  let runs = 0;
  const view = renderConfirm({ label: "설정 초기화", question: "초기화할까요?", detail: "되돌릴 수 없습니다.", confirmLabel: "초기화", testID: "reset", onConfirm: () => { runs += 1; } });
  view.press("reset");
  assert.equal(runs, 0, "the first press only asks");
  assert.deepEqual(view.ids(), ["reset-cancel", "reset-confirm"]);
  view.press("reset-cancel");
  assert.equal(runs, 0);
  assert.deepEqual(view.ids(), ["reset"]);
  view.press("reset");
  view.press("reset-confirm");
  assert.equal(runs, 1);
  assert.deepEqual(view.ids(), ["reset"]);
});

test("settings routes reset, reject and suspend through the question", () => {
  const view = src("settingsView.tsx");
  assert.doesNotMatch(view, /onPress=\{resetSettings\}/);
  assert.match(view, /<ConfirmAction [^\n]*onConfirm=\{resetSettings\}/);
  assert.match(view, /action === "REJECT" \|\| action === "SUSPEND" \? <ConfirmAction /);
});

test("an empty server event list is unknown too, not a measured 0 (automatic independent review P1)", () => {
  const zero = { realizedPnL: 0, unrealizedPnL: 0, fees: 0, turnover: 0, completedCycles: 0, filledCycles: 0, winRate: null, expectancy: null, maxDrawdown: 0 };
  for (const screen of [buildPerformanceScreen(zero, true, [], 2_000, []), buildPerformanceScreen(zero, true)]) {
    for (const label of ["총 손익", "실현 손익", "평가 손익", "최대 낙폭", "수수료", "거래 대금", "체결 사이클 / 전체"]) assert.equal(screen.rows.find((r) => r.label === label).value, "알 수 없음", label);
    assert.doesNotMatch(screen.headline, /체결이 없어/);
  }
});

test("fees and turnover are known only from an account or a fill, the same on both screens (automatic independent review P1)", () => {
  const base = { id: "d", cycleId: "d", market: "KRW-BTC", occurredAt: 1_000, stage: "DECISION", status: "SKIP" };
  const fill = { ...base, id: "f", stage: "FILL", status: "PASS", fill: { side: "BUY", quantity: 2, price: 100, fee: 3 } };
  const read = (events) => {
    const state = buildPaperLearningScreen(events, "RUNNING"), rows = buildPerformanceScreen(state.performance, true, [], 2_000, state.timeline).rows, known = knownPaperPerformance(state);
    return [known.fees, known.turnover, rows.find((r) => r.label === "수수료").value, rows.find((r) => r.label === "거래 대금").value];
  };
  assert.deepEqual(read([base]), [null, null, "알 수 없음", "알 수 없음"], "only a decision: nothing measured the fees");
  assert.deepEqual(read([base, fill]), [3, 200, "₩3", "₩200"]);
  assert.deepEqual(read([event("a", 1_000, 100)]), [0, 0, "₩0", "₩0"], "an account without a fill is a real 0");
});

test("the real account and replay screens put the plain cause first and read their state in Korean (automatic independent review P1)", () => {
  const { monitorValue } = require(dist("monitorCopy.js"));
  for (const file of ["realReadOnlyMonitorView.tsx", "shadowObservabilityMonitorView.tsx"]) assert.match(src(file), /unavailableReason \? serverErrorCopy\(unavailableReason\)/, file);
  assert.match(src("realReadOnlyMonitorView.tsx"), /StatusChip label=\{monitorValue\(status\)\}/);
  const contract = fs.readFileSync(path.join(root, "packages/contracts/src/realReadOnlyObservability.ts"), "utf8");
  for (const type of ["RealReadOnlyRuntimeStatus", "RealReadOnlyConnectionCode", "RealReadOnlyReconciliationStatus", "RealReadOnlyFreshness"]) {
    const codes = [...new RegExp(`export type ${type} =([^;]+);`).exec(contract)[1].matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]);
    assert.ok(codes.length >= 3, type);
    for (const code of codes) assert.match(monitorValue(code), /[가-힣]/, `${type} ${code}`);
  }
});
