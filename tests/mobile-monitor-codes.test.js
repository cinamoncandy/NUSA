"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const root = path.join(__dirname, ".."), read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const { monitorCode } = require(path.join(root, "dist/apps/mobile/src/monitorCopy.js"));
const union = (file, type) => [...new RegExp(`export type ${type} =([^;]+);`).exec(read(`packages/contracts/src/${file}`))[1].matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]);

test("every event, stage, alert and run state of the 재현 and 실계좌 contracts has plain Korean", () => {
  const all = [...["RealReadOnlyEventType", "RealReadOnlyAlertCode", "RealReadOnlyAlertSeverity"].flatMap((t) => union("realReadOnlyObservability.ts", t)),
    ...["ShadowObservabilityRuntimeStatus", "ShadowObservabilityStage", "ShadowObservabilityEventStatus", "ShadowObservabilityEventType"].flatMap((t) => union("shadowObservabilityReadOnly.ts", t))];
  assert.ok(all.length > 45);
  all.push(...union("evolutionLearningSupervisor.ts", "EvolutionLearningSupervisorOutcome"), ...["PaperLearningReadOnlyStage", "PaperLearningReadOnlyStatus", "PaperLearningRuntimeStatus"].flatMap((t) => union("paperLearningReadOnly.ts", t)));
  // The action and conclusion unions are written inside the PAPER event contract, the attention and freshness words inside the 학습 screen.
  for (const m of read("packages/contracts/src/paperLearningReadOnly.ts").matchAll(/(?:action|side|outcome)\??: ((?:"[A-Z]+"(?: \| )?)+)/g)) all.push(...m[1].match(/[A-Z]+/g));
  for (const m of read("apps/mobile/src/systemLearningSupervisorView.tsx").matchAll(/Readonly<\{ label: ((?:"[A-Z]+"(?: \| )?)+)/g)) all.push(...m[1].match(/[A-Z]+/g));
  for (const must of ["REDUCE", "PROMOTE", "PERIOD_REJECTED", "REGRESSION", "AGING", "WATCH"]) assert.ok(all.includes(must), must);
  for (const code of all) assert.match(monitorCode(code), /[가-힣]/, code);
  assert.notEqual(monitorCode("HALTED"), monitorCode("PAUSED"), "a safety stop never reads as a pause");
  assert.equal(monitorCode("SOME_NEW_SERVER_CODE"), "SOME_NEW_SERVER_CODE", "an unknown code stays visible");
});

/** The two screens with their real code and plain elements in place of the native parts. */
function texts(file, name, snapshot) {
  const ts = require("typescript"), mobile = require("node:module").createRequire(path.join(root, "apps/mobile/package.json"));
  const React = mobile("react"), { act, create } = mobile("react-test-renderer");
  const native = { RefreshControl: () => null, ScrollView: "ScrollView", Text: "Text", View: "View", StyleSheet: { create: (x) => x, hairlineWidth: 1 } };
  const colors = new Proxy({}, { get: () => "#fff" });
  const parts = { "./components": { NusaButton: () => null, NusaCard: ({ children }) => React.createElement("View", null, children), StatusChip: ({ label }) => React.createElement("Text", null, label) }, "./ThemeProvider": { useTheme: () => ({ theme: { colors } }) } };
  const code = ts.transpileModule(read(`apps/mobile/src/${file}`), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (r) => r === "react-native" ? native : parts[r] ?? (r.startsWith("./") ? require(path.join(root, "dist/apps/mobile/src", `${r.slice(2)}.js`)) : mobile(r)));
  const was = globalThis.IS_REACT_ACT_ENVIRONMENT; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let view; act(() => { view = create(React.createElement(mod.exports[name], { snapshot, refreshing: false, onRefresh() {} })); });
  const out = view.root.findAll((n) => n.type === "Text").map((n) => n.children.filter((c) => typeof c === "string").join(""));
  act(() => view.unmount()); globalThis.IS_REACT_ACT_ENVIRONMENT = was;
  return out;
}

test("재현: codes read in Korean, what the server did not say is 알 수 없음, and unknown codes stay", () => {
  const event = { id: "1", eventType: "BLOCKED", stage: "RISK", occurredAt: 1_798_000_000_000, status: "FAIL", reasonCodes: ["NEW_CODE"] };
  const out = texts("shadowObservabilityMonitorView.tsx", "ShadowObservabilityMonitorView", { runtimeStatus: "HALTED", symbol: "KRW-BTC", strategyId: "s1", marketFreshness: "STALE", generatedAt: 1_798_000_000_000, sessionId: null, marketConnection: null, blockers: [],
    admission: { closedCandleCount: 1, duplicateCandleCount: 0, staleCandleCount: 0, outOfOrderCandleCount: 0 }, events: [event, { ...event, id: "2", stage: undefined }], counters: { signalCount: 0, hypotheticalOrderCount: 0, hypotheticalFillCount: 0, actualBrokerCallCount: 0 } });
  for (const want of ["안전 정지", "막힘 · 위험 확인", "막힘", "NEW_CODE", "알 수 없음", "오래됨"]) assert.ok(out.includes(want), `${want} in ${out.join("|")}`);
  assert.ok(!out.some((t) => /HALTED|BLOCKED|SHADOW|READ ONLY|UNKNOWN|STALE/.test(t)), out.join("|"));
});

test("실계좌: alerts, blockers and events read in Korean and never as a zero balance", () => {
  const out = texts("realReadOnlyMonitorView.tsx", "RealReadOnlyMonitorView", { runtimeStatus: "DEGRADED", freshness: "UNKNOWN", connection: { code: "TIMEOUT", lastSuccessfulRefreshAt: null, lastErrorAt: null }, credentialReadiness: { configured: true },
    account: { maskedAccountReference: null, observedAt: null, observedCashKrw: null, observedLockedKrw: null, openOrderCount: null, observedAssets: [] }, reconciliation: { status: "UNKNOWN", observedAt: null, changedCurrencies: [], openOrderDifferenceCount: null },
    alerts: [{ code: "AUTH_FAILURE", severity: "CRITICAL", raisedAt: 1_798_000_000_000, reason: "r" }], blockers: ["ACCOUNT_DATA_STALE", "NEW_CODE"], events: [{ id: "1", eventType: "CONNECTION_LOST", occurredAt: 1_798_000_000_000, reason: "r" }],
    counters: { refreshCount: 0, errorCount: 0, reconciliationCount: 0, orderMutationCount: 0, withdrawalCount: 0, transferCount: 0 } });
  const text = out.join("|");
  for (const want of ["인증 실패", "긴급 · ", "계좌 정보 오래됨", "NEW_CODE", "연결 끊김", "알 수 없음"]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.doesNotMatch(text, /AUTH_FAILURE|CRITICAL|CONNECTION_LOST|READ_ONLY|UNKNOWN/);
});

test("a PAPER step without a conclusion is unknown, never 변경 없음, and server reasons stay", () => {
  const { eventSummary } = require(path.join(root, "dist/apps/mobile/src/paperEventSummary.js"));
  const base = { id: "1", cycleId: "c", stage: "LEARNING", status: "PASS", occurredAt: 1, market: "KRW-BTC" };
  assert.equal(eventSummary(base), "관측 세부 정보 없음");
  assert.match(eventSummary({ ...base, evidence: { score: 0.5 } }), /학습 결론 알 수 없음 · 점수 0\.5 · 근거 없음/);
  assert.match(eventSummary({ ...base, evidence: { outcome: "UNCHANGED", evidenceId: "e1" } }), /학습 결론 변경 없음 .* 근거 e1/);
  assert.equal(eventSummary({ ...base, gates: [{ name: "PERMISSION", status: "FAIL", reason: "PAPER_TRADE_PERMISSION_ABSENT" }] }), "관문 PERMISSION 실패 (PAPER_TRADE_PERMISSION_ABSENT)");
  assert.match(eventSummary({ ...base, decision: { action: "HOLD", allocation: 0.1, confidence: 0.2 }, reason: "SOME_CODE" }), /^판단 지켜보기 · 비중 10% · 확신 20% · 이유 SOME_CODE$/);
});
