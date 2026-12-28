"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const SRC = path.join(__dirname, "..", "apps/mobile/src"), DIST = path.join(__dirname, "..", "dist/apps/mobile/src");
const read = (file) => fs.readFileSync(path.join(SRC, file), "utf8").replace(/\r\n/g, "\n");
const { hasHangul, koreanFace, plainText } = require(path.join(DIST, "monoTextModel.js"));
const mobile = require("node:module").createRequire(path.join(__dirname, "..", "apps/mobile/package.json"));
const React = mobile("react"), { act, create } = mobile("react-test-renderer");

/** Runs one source view with everything it draws replaced by plain elements, so its real conditions decide what is on the screen. */
function loadView(name, stubs) {
  const code = ts.transpileModule(read(`${name}.tsx`), { fileName: `${name}.tsx`, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const native = new Proxy({ StyleSheet: { create: (x) => x, hairlineWidth: 1 }, useWindowDimensions: () => ({ width: 390, height: 800 }) }, { get: (o, k) => k in o ? o[k] : String(k) });
  const element = new Proxy({}, { get: (_o, k) => k === "__esModule" ? true : ({ children, refreshControl: _r, ...props }) => React.createElement(String(k), props, children) });
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (id) => {
    if (id === "react-native") return native;
    if (!id.startsWith(".")) return mobile(id);
    const file = id.slice(2);
    if (stubs[file]) return stubs[file];
    return fs.existsSync(path.join(DIST, `${file}.js`)) ? require(path.join(DIST, `${file}.js`)) : element;
  });
  return mod.exports;
}

test("Korean never uses the mono face or its spacing; codes, times and numbers keep it", () => {
  for (const text of ["알 수 없음", "PAPER · 연결 대기", "위험 요약", "ㄱ"]) { assert.equal(hasHangul(text), true, text); assert.deepEqual({ ...koreanFace(text) }, { fontFamily: undefined, letterSpacing: 0 }); }
  for (const text of ["12:30", "3 / 9", "PAPER", "—", ""]) { assert.equal(hasHangul(text), false, text); assert.equal(koreanFace(text), null); }
  assert.equal(plainText(["판단 ", 3, null, [" · ", "주문"]]), "판단 3 · 주문");
  const { MonoText } = loadView("monoText", { fieldFonts: { fieldFonts: { mono: { fontFamily: "Mono" }, monoMedium: { fontFamily: "MonoMedium" } } } });
  const styleOf = (props, ...children) => { let view; act(() => { view = create(React.createElement(MonoText, props, ...children)); }); return Object.assign({}, ...view.root.findByType("Text").props.style.flat().filter(Boolean)); };
  assert.deepEqual(styleOf({ style: { letterSpacing: 1 } }, "12:30"), { fontFamily: "Mono", letterSpacing: 1 });
  assert.deepEqual(styleOf({ medium: true, style: { color: "red" } }, "PAPER"), { fontFamily: "MonoMedium", color: "red" });
  assert.deepEqual(styleOf({ style: { letterSpacing: 1 } }, "판단 ", 3), { letterSpacing: 0 });
});

/** A card title or value that says 알 수 없음 (the screen's own introduction may still explain the word). */
const UNKNOWN_CARD = /"(value|right|title)":"[^"]*알 수 없음/;

test("the 자산 screen says once that nothing is known, and still shows every card when the server answers", () => {
  const ledger = { isLocalPaperActive: () => false, isLocalPaperLedgerDisplayable: () => false, buildLocalPortfolio: () => null };
  const { PortfolioView } = loadView("portfolioView", { localPaperLedger: ledger, localPaperLedgerHooks: { useLocalPaperSnapshot: () => null, useLocalPaperMarkPrice: () => null }, ThemeProvider: { useTheme: () => ({ theme: { colors: {} } }) } });
  const base = { snapshot: null, investmentPercent: 10, positions: undefined, riskSummary: undefined, paperSnapshotAvailable: false, error: null, refreshing: false, onRefresh() {}, onOpenPaperLearning() {} };
  const draw = (props) => { let view; act(() => { view = create(React.createElement(PortfolioView, { ...base, ...props })); }); return { json: JSON.stringify(view.toJSON(), (key, value) => (key === "refreshControl" ? undefined : value)), notices: view.root.findAllByType("StateNotice"), has: (id) => view.root.findAll((n) => typeof n.type === "string" && n.props.testID === id).length > 0 }; };
  const unknown = draw({});
  assert.equal(unknown.notices.length, 1);
  assert.match(unknown.notices[0].props.detail, /모르는 값은 0으로 채우지 않습니다/);
  assert.match(unknown.notices[0].props.detail, /자산, 손익, 포지션, 위험 값/);
  assert.doesNotMatch(unknown.json, UNKNOWN_CARD);
  assert.ok(unknown.has("portfolio-paper-learning"), "the way to the evidence stays");
  assert.ok(unknown.has("portfolio-upbit-read-only"));
  assert.match(unknown.json, /연결 안 됨/);
  assert.doesNotMatch(unknown.json, /DISCONNECTED/);
  const failed = draw({ error: "x [TIMEOUT /api/paper-operations @ 2026-12-26T15:10:00.000Z]" });
  assert.equal(failed.notices.length, 1);
  assert.match(failed.notices[0].props.detail, /제시간에 답하지 않았습니다[\s\S]*TIMEOUT/, "the cause and its evidence are kept");
  const partly = draw({ paperSnapshotAvailable: true });
  for (const id of ["portfolio-supervisor-summary", "portfolio-server-positions", "portfolio-server-risk-summary", "portfolio-account-breakdown"]) assert.ok(partly.has(id), `${id} is shown when the server answered, even without a value`);
  assert.match(partly.json, UNKNOWN_CARD);
  assert.ok(draw({ positions: [] }).has("portfolio-server-positions"), "one known value brings the cards back");
  // Any snapshot at all, also an unreadable one, keeps every card (automatic independent review).
  for (const account of [{ available: false, reason: "MARKET_DATA_UNAVAILABLE" }, { equity: "broken" }]) for (const paperSnapshotAvailable of [true, false]) {
    const answered = draw({ snapshot: { account, openOrderCount: 0 }, paperSnapshotAvailable });
    for (const id of ["portfolio-supervisor-summary", "portfolio-server-positions", "portfolio-server-risk-summary", "portfolio-account-breakdown"]) assert.ok(answered.has(id), id);
  }
});

test("source pin: one top on every tab, no tab numbers, the same thin title", () => {
  for (const file of fs.readdirSync(SRC).filter((n) => n.endsWith(".tsx"))) assert.doesNotMatch(read(file), /index="0\d \/ |>0\d \/ /, file);
  assert.match(read("instrumentNow.tsx"), /headline: \{ fontSize: 38, lineHeight: 46, fontWeight: "300"/);
  assert.match(read("nowView.tsx"), /<View style=\{styles\.topRow\}>/);
  // Measured on the emulator (head 45e444b1): with 36 dp in these three gaps the tiles were 17.2 dp too low and the menu cut their values.
  const gap = (file, style, name) => Number(new RegExp(`  ${style}: \\{[^\\n]*?${name}: (\\d+)`).exec(read(file))[1]);
  assert.ok(gap("nowView.tsx", "topRow", "paddingTop") + gap("instrumentNow.tsx", "statement", "paddingTop") + gap("instrumentNow.tsx", "action", "marginTop") <= 36 - 17.2);
});
