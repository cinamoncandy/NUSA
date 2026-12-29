"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const DIST = path.join(__dirname, "..", "dist/apps/mobile/src"), SRC = path.join(__dirname, "..", "apps/mobile/src");
const s = require(path.join(DIST, "dotSphereModel.js")), m = require(path.join(DIST, "sphereMotionModel.js"));
const DOTS = s.fibonacciDots(), SIZE = 340, C = SIZE / 2, S = SIZE * 0.33;
const len = (v) => Math.hypot(...v);

test("the dots start on the water, never go back, stay inside the drawing and end exactly on the sphere", () => {
  for (const d of DOTS) {
    assert.equal(m.gatherProgress(d, 0), 0);
    assert.equal(m.gatherProgress(d, m.GATHER_S), 1);
    assert.equal(m.gatherPoint(d, 1), d);
    assert.ok(m.gatherPoint(d, 0)[1] < -1, "under the sphere");
    let last = 0;
    for (let t = 0; t <= m.GATHER_S + 0.001; t += 0.05) {
      const g = m.gatherProgress(d, t), p = s.project(m.gatherPoint(d, g), 0.6, C, C, S);
      assert.ok(g >= last - 1e-9 && g <= 1 + 1e-9); last = g;
      assert.ok(p.x > 0 && p.x < SIZE && p.y > 0 && p.y < SIZE, "never cut by the edge");
    }
  }
  const low = DOTS.at(-1), high = DOTS[0];
  assert.ok(m.gatherProgress(low, 0.8) > m.gatherProgress(high, 0.8), "built from the bottom up");
  assert.deepEqual([m.gatherBody(0), m.gatherBody(m.GATHER_S)], [0, 1]);
  assert.deepEqual([m.gathering(null), m.gathering(0), m.gathering(m.GATHER_S)], [false, true, false]);
});

test("coming back to the tab does not play it every time", () => {
  assert.equal(m.gatherDue(null, 5), true);
  assert.equal(m.gatherDue(1000, 1000 + m.GATHER_GAP_MS - 1), false);
  assert.equal(m.gatherDue(1000, 1000 + m.GATHER_GAP_MS), true);
});

test("breathing and pushes stay small, and an event is over when its wave is over", () => {
  const target = DOTS[100];
  for (let t = 0; t < 20; t += 0.37) for (const d of DOTS) assert.ok(Math.abs(m.swell(d, t)) <= m.SWELL + 1e-9);
  assert.ok(m.tickPush(target, target, 0.02) < -0.05, "a tick dents where it lands");
  for (const age of [-1, Number.NaN, s.TICK_RING_S, 9]) assert.equal(m.tickPush(target, target, age), 0);
  for (let t = 0; t < 3; t += 0.05) for (const d of DOTS) { assert.ok(Math.abs(m.tickPush(d, target, t)) <= m.TICK_DENT + m.TICK_LIFT); const f = m.fillPush(d, target, t); assert.ok(f >= 0 && f <= m.FILL_LIFT); }
  assert.equal(m.fillPush(target, target, 2.3), 0);
  assert.equal(m.pushed(target, 0), target);
  assert.ok(Math.abs(len(m.pushed(target, 0.1)) - 1.1) < 1e-9);
});

test("the entrance runs into the idle turn: every dot keeps moving the same way and never slower than the idle turn", () => {
  const dt = 1 / 60;
  for (const d of DOTS.filter((v, i) => i % 7 === 0 && Math.hypot(v[0], v[2]) > 0.2)) {
    let turn = m.turnTo(m.RESTING, 0, 1, 0), last = null;
    for (let t = 0; t < 5; t += dt) {
      turn = m.turnTo(turn, t * 1000, 1, 0);
      const at = m.gatherPoint(d, m.gatherProgress(d, t)), side = Math.atan2(at[2], at[0]) - turn.yaw;
      if (last != null) { let step = side - last; step = Math.atan2(Math.sin(step), Math.cos(step)); assert.ok(step <= -m.TURN_SPEED * dt * 0.98, `at ${t.toFixed(2)} s: ${step / dt} rad/s`); }
      last = side;
    }
  }
});

test("the turn only ever eases: no jump of place or speed when market events begin or end, however late, and it does come to rest", () => {
  let turn = m.turnTo(m.RESTING, 0, 0, 0), speed = 0;
  for (let ms = 16; ms < 20_000; ms += 16) {
    const wake = ms > 3_000 && ms < 9_000 ? 1 : 0, next = m.turnTo(turn, ms, wake, wake), now = (next.yaw - turn.yaw) / 0.016;
    assert.ok(now >= -1e-12 && now <= m.TURN_SPEED + 1e-9); assert.ok(Math.abs(now - speed) < m.TURN_SPEED * 0.03, `${ms}: ${speed} -> ${now}`);
    speed = now; turn = next;
  }
  assert.deepEqual([turn.wake, turn.glow, speed], [0, 0, 0]);
  assert.equal(m.turnTo(turn, turn.at, 1, 1), turn, "no time, no change");
  assert.equal(m.turnTo(turn, turn.at - 5, 1, 1), turn, "a clock that went back changes nothing");
  // The same way in one step or in many, so a slow phone shows the same side.
  const one = m.turnTo({ yaw: 1, wake: 0.8, glow: 0, at: 0 }, 96, 1, 0); let many = { yaw: 1, wake: 0.8, glow: 0, at: 0 };
  for (let ms = 16; ms <= 96; ms += 16) many = m.turnTo(many, ms, 1, 0);
  assert.ok(Math.abs(one.yaw - many.yaw) < 1e-3);
  assert.ok(m.turnTo(turn, turn.at + 60_000, 1, 1).yaw - turn.yaw < m.TURN_SPEED * 0.1, "after a minute at rest it starts from where it stood");
  assert.deepEqual([m.calmAt(null), m.calmAt(0), m.calmAt(m.ENTRANCE_S)], [1, 0, 1]);
  assert.ok(m.calmAt(m.GATHER_S) > 0.2 && m.calmAt(m.GATHER_S) < 0.8, "the breathing has begun before the last dot is home");
});

/** The real component with the canvas parts as plain elements, a hand-driven clock and hand-driven frames. */
function mount(t, props) {
  const mobile = require("node:module").createRequire(path.join(__dirname, "..", "apps/mobile/package.json"));
  const React = mobile("react"), { act, create } = mobile("react-test-renderer"), was = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = was; delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame; });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_798_000_000_000 });
  let queue = new Map(), id = 0, ts0 = 0;
  globalThis.requestAnimationFrame = (fn) => { id += 1; queue.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (n) => { queue.delete(n); };
  const appListeners = new Set();
  const Path = { Make: () => ({ moveTo() {}, lineTo() {} }) };
  const canvas = new Proxy({ Skia: { Path }, vec: (x, y) => ({ x, y }) }, { get: (o, k) => k in o ? o[k] : String(k) });
  const native = { AppState: { currentState: "active", addEventListener: (_n, fn) => { appListeners.add(fn); return { remove: () => appListeners.delete(fn) }; } }, StyleSheet: { create: (x) => x }, Vibration: { vibrate() {} }, Text: "Text", View: "View" };
  const code = ts.transpileModule(fs.readFileSync(path.join(SRC, "dotSphere.tsx"), "utf8"), { fileName: "dotSphere.tsx", compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (r) => r === "react-native" ? native : r === "@shopify/react-native-skia" ? canvas : r.startsWith(".") ? require(path.join(DIST, `${r.slice(2)}.js`)) : mobile(r));
  let view; const base = { live: false, lastMarketEventAt: null, width: SIZE, reducedMotion: false, alive: true, ...props };
  const show = (extra = {}) => act(() => { const e = React.createElement(mod.exports.DotSphere, { ...base, ...extra }); if (view) view.update(e); else view = create(e); });
  const run = (ms) => { for (let at = 0; at < ms; at += 40) act(() => { t.mock.timers.tick(40); ts0 += 40; const now = [...queue.values()]; queue = new Map(); for (const fn of now) fn(ts0); }); };
  const dots = () => view.root.findAll((n) => n.type === "Points").flatMap((n) => n.props.points);
  const all = () => [...dots(), ...view.root.findAll((n) => n.type === "Circle" && n.props.r < 4).map((n) => ({ x: n.props.cx, y: n.props.cy }))];
  const label = () => view.root.findAll((n) => n.type === "View" && /점 구체/.test(n.props.accessibilityLabel ?? ""))[0].props.accessibilityLabel;
  const lowest = () => Math.min(...dots().map((p) => p.y));
  show();
  const remount = () => { act(() => view.unmount()); view = undefined; queue = new Map(); show(); };
  const app = (state) => act(() => { for (const fn of appListeners) fn(state); });
  return { all, label, remount, app, show, run, dots, lowest, pending: () => queue.size, unmount: () => act(() => view.unmount()) };
}

test("without live data only the entrance moves: it ends as the still sphere and asks for no more frames", (t) => {
  const v = mount(t, {});
  assert.ok(v.lowest() > C, "on the water, in the lower half");
  v.run(800); assert.ok(v.pending() > 0);
  v.run(7200);
  assert.equal(v.pending(), 0, "no frame is asked for after it has run out");
  const still = JSON.stringify(v.dots()); assert.ok(v.lowest() < C - S * 0.9);
  v.run(400); assert.equal(JSON.stringify(v.dots()), still);
  v.unmount();
});

test("reduce-motion, an unanswered motion setting and the small spheres", (t) => {
  const v = mount(t, { reducedMotion: null });
  assert.equal(v.dots().length, 0, "nothing is drawn until the OS answers");
  v.show({ reducedMotion: true });
  assert.ok(v.lowest() < C - S * 0.9, "the finished sphere at once");
  assert.equal(v.pending(), 0);
  // The next opening knows the answer (automatic independent review): never the water, not even for a frame, however much later it is.
  for (const later of [1_000, 90_000]) { t.mock.timers.tick(later); v.remount(); assert.ok(v.lowest() < C - S * 0.9, "finished in the first frame while the OS is asked again"); assert.equal(v.pending(), 0); }
  // Motion allowed again: the entrance is back the time after.
  v.show({ reducedMotion: false }); assert.equal(v.pending(), 0);
  v.remount(); assert.equal(v.dots().length, 0);
  v.show({ reducedMotion: false }); v.run(200); assert.ok(v.pending() > 0);
  v.unmount();
});

test("an entrance that is cut off ends as the finished sphere, never on the water (automatic independent review)", (t) => {
  const v = mount(t, {});
  v.run(600);
  assert.ok(v.pending() > 0, "still gathering");
  v.remount();
  assert.ok(v.lowest() < C - S * 0.9, "another tab and back within a minute: finished in the first frame");
  v.run(200); assert.ok(v.lowest() < C - S * 0.9); assert.equal(v.pending(), 0);
  t.mock.timers.tick(61_000);
  v.remount();
  assert.ok(v.lowest() > C, "a minute later it plays again");
  v.run(600); v.app("background"); assert.equal(v.pending(), 0, "no frame while the app is away");
  t.mock.timers.tick(5_000); v.app("active");
  assert.ok(v.lowest() < C - S * 0.9, "back from the background: finished");
  v.unmount();
});

/** How far the dots of one frame are from the nearest dot of the frame before: the middle dot and the worst one (px). */
const steps = (a, b) => { const all = b.map((p) => Math.min(...a.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))).sort((x, y) => x - y); return { middle: all[all.length >> 1], most: all.at(-1) }; };

test("the drawn sphere neither stands still nor jumps after the entrance, whenever the server answers (owner 2026-12-28)", (t) => {
  const at = 1_798_000_000_000;
  for (const answer of [0, 1_000, 2_400, 3_200]) {
    const v = mount(t, answer === 0 ? { live: true, idle: true, lastMarketEventAt: at } : {});
    let before = null;
    for (let ms = 0; ms < 8_000; ms += 40) {
      if (answer > 0 && ms === answer) v.show({ live: true, idle: true, lastMarketEventAt: at });
      v.run(40); const now = v.dots();
      if (before != null && ms > m.GATHER_S * 1000 + 40) { const s = steps(before, now); assert.ok(s.middle > 0.15, `answer ${answer}, ${ms} ms: stands still (${s.middle})`); assert.ok(s.middle < 1.2, `answer ${answer}, ${ms} ms: jumps (${s.middle})`); }
      before = now;
    }
    v.unmount(); t.mock.timers.reset();
  }
  // The answer comes long after the sphere has come to rest: it starts from where it stands.
  const v = mount(t, {}); v.run(12_000); assert.equal(v.pending(), 0); let before = v.dots();
  for (let ms = 0; ms < 2_000; ms += 40) { v.show({ live: true, idle: true, lastMarketEventAt: at }); v.run(40); const now = v.dots(); assert.ok(steps(before, now).middle < 1.2, `${ms}`); before = now; }
  v.unmount();
});

test("the hourly relief grows in smoothly while the dots settle", (t) => {
  const relief = { decision: new Array(24).fill(1), order: new Array(24).fill(0) };
  for (const idle of [true, false]) {
  const v = mount(t, { live: true, idle, relief });
  const top = () => Math.min(...v.all().map((p) => p.y));
  v.run(m.GATHER_S * 1000 + 40); const settled = top(); let last = settled;
  for (let ms = 0; ms < 1600; ms += 40) { v.run(40); assert.ok(Math.abs(top() - last) < 1.5, `${ms} ms: ${last} -> ${top()}`); last = top(); }
  assert.ok(settled - last > 4, "it rises to its full height");
  if (!idle) { v.run(6_000); assert.equal(v.pending(), 0, "and is still again without a recent market event"); }
  v.unmount(); t.mock.timers.reset();
  }
});

test("a sphere without `alive` is drawn finished from the first frame", (t) => {
  const v = mount(t, { alive: false });
  assert.ok(v.lowest() < C - S * 0.9);
  assert.equal(v.pending(), 0);
  v.unmount();
});

test("known counts without a recent market event keep the sphere still (independent review)", (t) => {
  const at = 1_798_000_000_000;
  assert.deepEqual([[at, at], [at, at + m.MARKET_RECENT_MS], [at, at + m.MARKET_RECENT_MS + 1], [null, at], [at, null], [Number.NaN, at], [at + m.MARKET_RECENT_MS + 1, at]].map(([a, b]) => m.marketRecent(a, b)), [true, true, false, false, false, false, false]);
  const now = fs.readFileSync(path.join(SRC, "instrumentNow.tsx"), "utf8");
  assert.match(now, /const moving = shown && marketRecent\(lastMarketEventAt, snapshotAt\);/);
  assert.match(now, /<DotSphere [^\n]*turn=\{turn\}[^\n]*\n[^\n]*<DecisionLinks [^\n]*turn=\{turn\}/, "the net turns with the sphere");
  // The market event stays where it is while heartbeats go on arriving: a minute later nothing moves and no frame is asked for.
  const v = mount(t, { live: true, idle: m.marketRecent(at, at), lastMarketEventAt: at });
  v.run(4000); assert.ok(v.pending() > 0, "moves while the event is recent");
  v.show({ live: true, idle: m.marketRecent(at, at + 61_000), lastMarketEventAt: at });
  v.run(4_000); assert.equal(v.pending(), 0, "it slows down and stops");
  const still = JSON.stringify(v.all()); v.run(3000);
  assert.equal(JSON.stringify(v.all()), still); assert.equal(v.pending(), 0);
  v.show({ live: true, idle: m.marketRecent(at + 90_000, at + 91_000), lastMarketEventAt: at + 90_000 });
  assert.ok(v.pending() > 0, "a new event starts it again");
  v.unmount();
});

test("a real fill plays on the sphere also when the last market event is old or unknown, then it is still again (independent review)", (t) => {
  for (const lastMarketEventAt of [1_797_999_000_000, null]) {
    const v = mount(t, { live: true, idle: false, alive: false, lastMarketEventAt, fillCount: 3 });
    v.run(400); const still = JSON.stringify(v.all()); assert.equal(v.pending(), 0, "nothing moves before it");
    assert.match(v.label(), /멈춰 있어요/);
    v.show({ fillCount: 4 });
    assert.ok(v.pending() > 0, "the fill asks for frames");
    assert.match(v.label(), /방금 체결이 생겼어요. 모두 4건/, "the spoken name says the fill while it plays");
    let changed = false; for (let i = 0; i < 40; i += 1) { v.run(80); changed ||= JSON.stringify(v.all()) !== still; }
    assert.ok(changed, "the wave is seen on the dots");
    v.run(12_000); assert.match(v.label(), /멈춰 있어요/); assert.equal(v.pending(), 0); assert.equal(JSON.stringify(v.all()), still);
    v.show({ fillCount: 4, reducedMotion: true }); v.show({ fillCount: 5, reducedMotion: true }); assert.equal(v.pending(), 0, "never under reduce-motion");
    v.unmount(); t.mock.timers.reset();
  }
});

test("source pin: only the big sphere is alive, and its motion model has no clock and no random source", () => {
  const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");
  assert.match(read("instrumentNow.tsx"), /<DotSphere [^\n]*showChip=\{false\} alive \/>/);
  for (const f of ["cornerSphere.tsx", "recordsView.tsx", "screenFrame.tsx", "futuresView.tsx"]) assert.doesNotMatch(read(f), /<DotSphere [^\n]* alive/, f);
  assert.doesNotMatch(read("sphereMotionModel.ts"), /Math\.random|Date\.now/);
});

test("source pin: the net over the sphere uses the turn the sphere drew, never one of its own (automatic independent review)", () => {
  assert.match(fs.readFileSync(path.join(SRC, "decisionLinks.tsx"), "utf8"), /linkScene\(LINKS, now - eventAt, turn\.current\.yaw, size/);
});
