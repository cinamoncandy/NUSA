const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const dist = (file) => require(path.join(root, "dist/apps/mobile/src", file));
const names = (list) => Object.fromEntries(list.map((name) => [name, name]));

/** Renders one real screen file with plain host elements; pure models come from the compiled app code. */
function render(file, name, props) {
  const mobile = path.join(root, "apps/mobile/node_modules");
  const React = require(path.join(mobile, "react"));
  const renderer = require(path.join(mobile, "react-test-renderer"));
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const stubs = {
    react: React,
    "react-native": { ...names(["RefreshControl", "ScrollView", "Text", "View"]), StyleSheet: { create: (styles) => styles, hairlineWidth: 1 } },
    "./components": names(["NusaButton", "NusaCard", "StatusChip"]),
    "./ThemeProvider": { useTheme: () => ({ theme: { colors: {} } }) },
    "./designSystem": { labelFont: (v) => v, readableFont: (v) => v },
  };
  const code = ts.transpileModule(fs.readFileSync(path.join(root, "apps/mobile/src", file), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (id) => stubs[id] ?? dist(`${id.slice(2)}.js`));
  let tree;
  renderer.act(() => { tree = renderer.create(React.createElement(mod.exports[name], props)); });
  return tree.root.findAllByType("Text").map((node) => node.children.join(""));
}

const steps = (stage, deviceCredentialAvailable, serverAddressKnown) => render("ownerConnectionExperience.tsx", "OwnerConnectionExperience", { stage, deviceCredentialAvailable, serverAddressKnown, onAuthenticateOwner() {}, onRecoverWithPairing() {} }).filter((text) => /^(완료|지금|다음|확인 필요|DONE|NOW|NEXT)$/.test(text));

test("a phone that was never registered does not read as approved", () => {
  for (const stage of ["VERIFY_DEVICE", "SECURE_SESSION"]) assert.deepEqual(steps(stage, false), ["완료", "지금", "다음", "다음"], stage);
});

test("the first step is the server address, never a claim that the server was checked", () => {
  assert.deepEqual(steps("VERIFY_DEVICE", false, false), ["지금", "다음", "다음", "다음"], "no address yet: nothing is done");
  assert.deepEqual(steps("VERIFY_DEVICE", false, true), ["완료", "지금", "다음", "다음"]);
  const source = fs.readFileSync(path.join(root, "apps/mobile/src/ownerConnectionExperience.tsx"), "utf8"), settings = fs.readFileSync(path.join(root, "apps/mobile/src/settingsView.tsx"), "utf8");
  assert.doesNotMatch(source, /서버 확인"/); assert.match(settings, /serverAddressKnown=\{Boolean\(canonicalEndpoint \|\| settings\.paperEndpoint\)\}/);
});

test("the learning screen explains itself without internal names", () => {
  const source = fs.readFileSync(path.join(root, "apps/mobile/src/paperLearningMonitorView.tsx"), "utf8"), start = source.indexOf("const dataSourceMessage"), copy = source.slice(start, source.indexOf("function sourceTone")).match(/(?:title|body): "[^"]*"/g);
  assert.ok(copy.length >= 12);
  for (const line of copy) assert.doesNotMatch(line, /projection|snapshot|endpoint|runtime|\/api\/|RUNNING|HALTED|PAUSED|ERROR|MARKET_DATA|kill switch|Settings|mobile/i, line);
});

test("a registered phone reads as approved and registered; only the connection is left", () => {
  for (const stage of ["VERIFY_OWNER", "SECURE_SESSION"]) assert.deepEqual(steps(stage, true), ["완료", "완료", "완료", "지금"], stage);
});

test("after a failure no step is claimed as done", () => {
  assert.deepEqual(steps("VERIFY_DEVICE", true), ["완료", "지금", "다음", "다음"], "while the phone is still checked it is never shown as approved");
  for (const known of [true, false]) assert.deepEqual(steps("BLOCKED", known), Array(4).fill("확인 필요"));
});

const now = Date.now();
const real = (observedAssets) => ({
  mode: "REAL_READ_ONLY", runtimeStatus: "HEALTHY", generatedAt: now, freshness: "FRESH", connection: { code: "CONNECTED", lastSuccessfulRefreshAt: now, lastErrorAt: null },
  credentialReadiness: { configured: true, maskedCredentialHint: null }, account: { maskedAccountReference: null, observedAt: now, observedCashKrw: 0, observedLockedKrw: null, openOrderCount: 0, observedAssets },
  reconciliation: { status: "MATCH", observedAt: now, changedCurrencies: [], openOrderDifferenceCount: 0 }, alerts: [], blockers: [], events: [], counters: {},
});

test("a small real holding is never shown as 0, and an unread value is not a number", () => {
  const line = (asset) => render("realReadOnlyMonitorView.tsx", "RealReadOnlyMonitorView", { snapshot: real([asset]), refreshing: false, onRefresh() {} }).find((text) => text.includes("평균매수가"));
  assert.equal(line({ currency: "BTC", available: 0.00012345, locked: 0.00000001, avgBuyPrice: 145_230_000, unitCurrency: "KRW" }), "0.00012345 · 잠금 0.00000001 · 평균매수가 ₩145,230,000");
  assert.equal(line({ currency: "SHIB", available: 1_234_567.5, locked: 0, avgBuyPrice: 0.0123, unitCurrency: "KRW" }), "1,234,567.5 · 잠금 0 · 평균매수가 ₩0.0123");
  assert.equal(line({ currency: "ETH", available: 1, locked: null, avgBuyPrice: 0.0321, unitCurrency: "BTC" }), "1 · 잠금 알 수 없음 · 평균매수가 0.0321 BTC");
});

test("the recorded fill keeps a small price, and turnover is an amount, not a rate", () => {
  const { eventSummary } = dist("paperEventSummary.js");
  assert.match(eventSummary({ id: "a", cycleId: "c", stage: "FILL", occurredAt: 1, market: "KRW-SHIB", status: "PASS", fill: { side: "BUY", quantity: 10, price: 0.0123, fee: 0.07 } }), /@ ₩0\.0123 /);
  assert.equal(dist("monitorCopy.js").monitorLabel("TURNOVER"), "거래 대금");
});
