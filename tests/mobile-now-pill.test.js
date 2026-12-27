"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (name) => require(path.join(__dirname, "..", "dist/apps/mobile/src", `${name}.js`));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", file), "utf8").replace(/\r\n/g, "\n");
const p = load("nowPillModel");
const { buildStageLine, stageNodes } = load("stageLineModel");
const at = 1_798_000_000_000;
const c = (decision, order, fill) => ({ decision, order, fill });

test("the pill grows only for a real rise; a first value, a lost value and a restarted counter are not events", () => {
  assert.deepEqual({ ...p.pillEvent(c(127, 3, 3), c(128, 3, 3), "WAITING", at, null) }, { kind: "DECISION", title: "128번째 판단", detail: "최근 결과: 기다림", at });
  assert.equal(p.pillEvent(c(120, 3, 3), c(128, 3, 3), null, at, null).title, "판단 8번 늘어 128번");
  for (const [before, after] of [[c(null, null, null), c(9, 9, 9)], [c(9, 9, 9), c(null, null, null)], [c(900, 9, 9), c(1, 0, 0)], [c(5, 1, 1), c(5, 1, 1)], [c(1.5, 1, 1), c(3, 1, 1)], [c(-1, 1, 1), c(3, 1, 1)]]) assert.equal(p.pillEvent(before, after, null, at, null), null);
  assert.equal(p.pillEvent(c(1, 1, 1), c(2, 2, 2), "WAITING", at, null).kind, "FILL");
  assert.equal(p.pillEvent(c(1, 1, 1), c(2, 2, 1), "WAITING", at, null).kind, "ORDER");
  assert.match(p.pillEvent(c(1, 1, 1), c(1, 1, 2), null, at, null).title, /모의/);
});

test("frequent decisions are said at most once a minute; orders and fills always", () => {
  assert.equal(p.pillEvent(c(1, 0, 0), c(2, 0, 0), null, at, at - p.DECISION_GAP_MS + 1), null);
  assert.equal(p.pillEvent(c(1, 0, 0), c(2, 0, 0), null, at, at - p.DECISION_GAP_MS).kind, "DECISION");
  assert.equal(p.pillEvent(c(1, 0, 0), c(2, 1, 0), null, at, at - 1).kind, "ORDER");
});

test("a smaller event never replaces a shown fill, and a shown event ends", () => {
  const fill = { kind: "FILL", title: "", detail: null, at }, decision = { kind: "DECISION", title: "", detail: null, at: at + 1000 };
  assert.equal(p.nextPill(fill, decision, at + 1000), fill);
  assert.equal(p.nextPill(decision, fill, at + 1000), fill);
  assert.equal(p.nextPill(fill, null, at + p.PILL_MS.FILL), null);
  assert.equal(p.nextPill(fill, decision, at + p.PILL_MS.FILL), decision);
});

test("at rest the pill shows the server's counts and never a 0 that was not reported; its shape fits every width", () => {
  const some = p.pillRest(stageNodes(buildStageLine({ eventCount: 5, decisionCount: 0 }).stages));
  assert.deepEqual({ ...some }, { text: "판단 0 · 주문 — · 체결 —", spoken: "판단 0, 주문 알 수 없음, 체결 알 수 없음" });
  assert.doesNotMatch(p.pillRest(stageNodes(buildStageLine({}).stages)).text, /0/);
  for (const width of [0, 280, 320, 360, 412, 720]) for (const kind of [null, "DECISION", "ORDER", "FILL"]) {
    const s = p.pillShape(kind, width);
    assert.ok(s.width > 0 && s.width <= (width || 320) - 40 && s.height <= p.PILL_ROW_HEIGHT && s.radius <= s.height / 2, `${kind} ${width}`);
  }
});

test("the pill hook: a reconnect is never an event, a real rise is, and it goes away by itself", (t) => {
  const mobile = require("node:module").createRequire(path.join(__dirname, "..", "apps/mobile/package.json"));
  const Module = require("node:module"), original = Module._resolveFilename, reactFile = mobile.resolve("react");
  Module._resolveFilename = function resolve(request, ...rest) { return request === "react" ? reactFile : original.call(this, request, ...rest); };
  let usePillEvent;
  try { ({ usePillEvent } = load("usePillEvent")); } finally { Module._resolveFilename = original; }
  const React = mobile("react"), { act, create } = mobile("react-test-renderer"), was = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = was; });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: at });
  const Probe = ({ live, counts, category = null }) => usePillEvent(live, counts, category)?.title ?? "없음";
  let view;
  const show = (live, counts, category) => act(() => { const e = React.createElement(Probe, { live, counts, category }); if (view) view.update(e); else view = create(e); });
  show(true, c(5, 1, 1)); assert.equal(view.toJSON(), "없음");
  show(true, c(5, 1, 2)); assert.equal(view.toJSON(), "2번째 모의 체결");
  show(true, c(6, 1, 2)); assert.equal(view.toJSON(), "2번째 모의 체결", "the fill stays");
  act(() => { t.mock.timers.tick(p.PILL_MS.FILL); }); assert.equal(view.toJSON(), "없음");
  show(true, c(6, 1, 2), "WAITING"); assert.equal(view.toJSON(), "없음", "a new outcome alone is not an event");
  show(true, c(6, 2, 2)); assert.equal(view.toJSON(), "2번째 모의 주문");
  show(true, c(6, 2, 2), "FILLED"); assert.equal(view.toJSON(), "2번째 모의 주문", "and does not end one");
  show(false, c(6, 2, 2)); assert.equal(view.toJSON(), "없음", "nothing is said without live data");
  show(true, c(9, 9, 9)); assert.equal(view.toJSON(), "없음", "what happened while away is not said to happen now");
  act(() => { view.unmount(); });
});

test("what happened while the app was in the background is not said to happen now (independent review P2)", (t) => {
  const mobile = require("node:module").createRequire(path.join(__dirname, "..", "apps/mobile/package.json"));
  const Module = require("node:module"), original = Module._resolveFilename, reactFile = mobile.resolve("react");
  Module._resolveFilename = function resolve(request, ...rest) { return request === "react" ? reactFile : original.call(this, request, ...rest); };
  let usePillEvent, useFreshCounts;
  try { ({ usePillEvent } = load("usePillEvent")); ({ useFreshCounts } = load("useFreshCounts")); } finally { Module._resolveFilename = original; }
  const React = mobile("react"), { act, create } = mobile("react-test-renderer"), was = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = was; });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: at });
  const Probe = ({ front, live, counts, made }) => usePillEvent(useFreshCounts(front && live, made), counts, null)?.title ?? "없음";
  let view;
  const show = (front, counts, made, live = true) => { act(() => { const e = React.createElement(Probe, { front, live, counts, made }); if (view) view.update(e); else view = create(e); }); return view.toJSON(); };
  assert.equal(show(true, c(10, 1, 1), 100), "없음");
  assert.equal(show(true, c(10, 1, 2), 200), "2번째 모의 체결");
  assert.equal(show(false, c(10, 1, 2), 200), "없음", "the shown event ends when the app leaves");
  assert.equal(show(true, c(10, 1, 2), 200), "없음", "back, still the old snapshot");
  assert.equal(show(true, c(11, 2, 3), 300), "없음", "the first new snapshot is only the new starting point");
  assert.equal(show(true, c(11, 2, 4), 400), "4번째 모의 체결", "the next real rise is shown");
  assert.equal(show(false, c(11, 2, 5), 500), "없음", "a snapshot that arrives in the background is not an event");
  assert.equal(show(true, c(11, 2, 6), 600), "없음");
  assert.equal(show(true, c(11, 2, 6), null, false), "없음", "a lost connection is the same");
  assert.equal(show(true, c(11, 2, 7), 700), "없음");
  assert.equal(show(true, c(11, 2, 8), 800), "8번째 모의 체결");
  act(() => { view.unmount(); });
  assert.match(read("instrumentNow.tsx"), /const foreground = useForeground\(\);\n  const fresh = useFreshCounts\(shown && foreground, snapshotAt\)/);
  assert.match(read("nowView.tsx"), /snapshotAt=\{blocked \? null : snapshot\?\.generatedAt \?\? null\}/);
});

test("the real 지금 view keeps rendering when the connection drops, the screen dims and the app leaves and returns (independent review P2)", (t) => {
  const ts = require("typescript"), src = path.join(__dirname, "..", "apps/mobile/src"), dist = path.join(__dirname, "..", "dist/apps/mobile/src");
  const mobile = require("node:module").createRequire(path.join(__dirname, "..", "apps/mobile/package.json"));
  const React = mobile("react"), { act, create } = mobile("react-test-renderer"), was = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = was; });
  const listeners = new Set(), seen = {};
  const AppState = { currentState: "active", addEventListener: (_name, fn) => { listeners.add(fn); return { remove: () => listeners.delete(fn) }; } };
  const reactNative = new Proxy({ AppState, StyleSheet: { create: (x) => x } }, { get: (o, k) => k in o ? o[k] : String(k) });
  const stub = new Proxy({}, { get: (_o, k) => k === "useReducedMotion" ? () => true : k === "__esModule" ? true : (props) => { seen[k] = props; return null; } });
  const cache = new Map();
  const loadSource = (id) => {
    if (cache.has(id)) return cache.get(id).exports;
    const file = [`${id}.tsx`, `${id}.ts`].map((n) => path.join(src, n)).find((n) => fs.existsSync(n)), module = { exports: {} };
    cache.set(id, module);
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    new Function("module", "exports", "require", code)(module, module.exports, (request) => {
      if (request === "react-native") return reactNative;
      if (!request.startsWith(".")) return mobile(request);
      const name = request.slice(2);
      if (["useForeground", "useFreshCounts", "usePillEvent"].includes(name)) return loadSource(name);
      return fs.existsSync(path.join(dist, `${name}.js`)) && !fs.existsSync(path.join(src, `${name}.tsx`)) ? require(path.join(dist, `${name}.js`)) : stub;
    });
    return module.exports;
  };
  const { InstrumentNow } = loadSource("instrumentNow");
  const errors = [], original = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  t.after(() => { console.error = original; });
  let view;
  const show = (extra, fill, snapshotAt) => act(() => {
    const e = React.createElement(InstrumentNow, { tone: "NORMAL", headline: "지켜보는 중", sub: null, dim: false, live: true, fillCount: fill, lastMarketEventAt: at, stages: buildStageLine({}).stages, counts: c(5, 1, fill), snapshotAt, ...extra });
    if (view) view.update(e); else view = create(e);
  });
  const app = (state) => act(() => { for (const fn of listeners) fn(state); });
  const pill = () => seen.NowPill.event?.kind ?? null;
  show({}, 1, 1); assert.equal(pill(), null);
  show({ live: false }, 1, 1); show({ dim: true }, 1, 1);
  show({}, 4, 2); assert.equal(pill(), null, "the first value after a drop is a new starting point");
  app("background"); show({}, 6, 3); app("active"); show({}, 7, 4);
  assert.equal(pill(), null, "the first value after the background is a new starting point");
  show({}, 8, 5); assert.equal(pill(), "FILL", "a rise after that is shown");
  assert.deepEqual(errors.filter((e) => /hook/i.test(e)), []);
  act(() => view.unmount());
  assert.equal(listeners.size, 0);
});

test("no mobile source calls a hook inside a condition", () => {
  const src = path.join(__dirname, "..", "apps/mobile/src");
  const found = fs.readdirSync(src, { recursive: true }).map(String).filter((n) => /\.tsx?$/.test(n))
    .filter((n) => /(&&|\|\||\?\?|\?)\s*use[A-Z]\w*\(/.test(fs.readFileSync(path.join(src, n), "utf8")));
  assert.deepEqual(found, []);
});

test("the statement settles letter by letter, keeps its length and spaces, and ends as the real text", () => {
  const { decodeText, DECODE_MS } = load("decodeTextModel"), text = "시세를 모으고 있어요";
  for (let ms = 0; ms < DECODE_MS; ms += 50) {
    const out = [...decodeText(text, ms)];
    assert.equal(out.length, [...text].length);
    [...text].forEach((letter, i) => { if (letter === " ") assert.equal(out[i], " "); });
  }
  assert.notEqual(decodeText(text, 0), text);
  for (const ms of [DECODE_MS, 1e9, Number.NaN]) assert.equal(decodeText(text, ms), text);
  assert.match(read("instrumentNow.tsx"), /accessibilityLabel=\{`모의투자\. \$\{headline\}/, "a screen reader hears only the real text");
});

test("the net uses the sphere's own dots, stays on it, and ends", () => {
  const m = load("decisionLinksModel"), { apparentRadius } = load("dotSphereModel"), links = m.buildLinks(), size = 340;
  assert.ok(links.nodes.length > 30 && links.nodes.length < 90);
  assert.equal(new Set(links.edges.map(String)).size, links.edges.length);
  for (let ms = 0; ms < m.LINKS_MS; ms += 100) for (const yaw of [0.6, 3, 40]) {
    const s = m.linkScene(links, ms, yaw, size);
    for (const d of s.dots) assert.ok(Math.hypot(d.x - size / 2, d.y - size / 2) <= apparentRadius(size * 0.33) + 0.5 && d.opacity >= 0 && d.opacity <= 1);
    assert.ok(s.signal >= 0 && s.signal <= 1);
  }
  for (const ms of [-1, m.LINKS_MS, Number.NaN]) assert.equal(m.linkScene(links, ms, 0, size), null);
});

test("the pill takes no more height than the stage row it replaced, so the three tiles stay above the menu", () => {
  const [, top, bottom] = /wrap: \{ marginTop: (-?\d+), marginBottom: (-?\d+) \}/.exec(read("nowPill.tsx"));
  const stageRow = 12 + 4 + 23 + 18; // mark, its margin, number, label in instrumentNow.tsx
  assert.ok(p.PILL_ROW_HEIGHT + Number(top) + Number(bottom) <= stageRow);
});

test("source pin: no random source, no motion under reduce-motion, and no condition values the server does not send", () => {
  const all = ["nowPill.tsx", "nowPillModel.ts", "usePillEvent.ts", "useFreshCounts.ts", "decisionLinks.tsx", "decisionLinksModel.ts", "decodeText.tsx", "decodeTextModel.ts"].map(read).join("\n");
  assert.doesNotMatch(all, /Math\.random|fetch\(|눌림|거래량|AI가/);
  assert.match(read("nowPill.tsx"), /if \(reducedMotion !== false\) \{ for \(const \[value, end\] of to\) value\.setValue\(end\); return undefined; \}/);
  assert.match(read("decisionLinks.tsx"), /const animate = live && reducedMotion === false && eventAt != null;/);
  assert.match(read("decisionLinks.tsx"), /cancelAnimationFrame\(handle\)/);
});
