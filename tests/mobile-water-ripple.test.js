"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (name) => require(path.join(__dirname, "..", "dist/apps/mobile/src", `${name}.js`));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", file), "utf8").replace(/\r\n/g, "\n");
const w = load("waterRippleModel");
const { apparentRadius } = load("dotSphereModel");
const { WATER_SHADER } = load("waterShader");
const BORN = 1_798_000_000_000;

test("the water starts under the middle of the sphere, is mirrored just below it and reaches a little beyond its square", () => {
  for (const [size, wide] of [[280, 280], [320, 320], [340, 393], [360, 800]]) {
    const f = w.waterFrame(size, wide), radius = apparentRadius(size * 0.33), bottom = size / 2 + radius;
    assert.ok(f.top > size / 2 && f.top < bottom, "the sphere stands in it");
    assert.ok(f.top + f.line > bottom && f.top + f.line < bottom + size * 0.03, `${size}: the mirror line is right under the sphere`);
    assert.ok(f.width >= size && f.width <= Math.min(wide, size * 1.3) + 1e-9, "never wider than the screen");
    assert.ok(Math.abs(f.top + f.height - size - f.room) < 1e-9 && f.room < size * 0.15);
    assert.equal(f.cx, f.width / 2);
  }
  for (const bad of [0, 100, Number.NaN]) assert.equal(w.waterFrame(bad), null);
  assert.equal(w.waterFrame(340, Number.NaN).width, 340);
});

test("every ripple grows, sinks and ends, and the same event lands on the same spot", () => {
  const f = w.waterFrame(340);
  for (let i = 0; i < 97; i += 1) for (const ripple of [w.tickRipple(BORN + i * 1000, BORN), w.fillRipple(BORN)]) {
    const life = ripple.kind === "FILL" ? w.FILL_RIPPLE_MS : w.TICK_RIPPLE_MS;
    let last = null;
    for (let t = life * 0.07; t < life; t += life / 9) {
      const r = w.ringOf(ripple, BORN + t, f);
      assert.ok(r.x > 0 && r.x < f.width && r.y > f.line && r.y < f.height && r.height > 0 && r.height <= 1);
      if (last) assert.ok(r.radius > last.radius && r.height < last.height);
      last = r;
    }
    assert.ok(w.ringOf(ripple, BORN + 1, f).height < 0.01, "it rises, it does not flash");
    assert.equal(w.ringOf(ripple, BORN + life, f), null);
    assert.equal(w.ringOf(ripple, BORN - 1, f), null);
  }
  assert.deepEqual(w.tickRipple(BORN, 5), w.tickRipple(BORN, 5));
  assert.ok(w.ringOf(w.fillRipple(BORN), BORN + 1500, f).radius > w.ringOf(w.tickRipple(BORN, BORN), BORN + 1500, f).radius);
});

test("a dot shows upside down on calm water, lower dots nearer, and only what stands over the water", () => {
  const f = w.waterFrame(340);
  let last = f.line;
  for (const above of [10, 40, 80, 120]) {
    const at = w.mirrored(150, f.line - above, f, 0, [], 0);
    assert.equal(at.x, 150); assert.ok(at.y > last); last = at.y;
  }
  assert.equal(w.mirrored(150, f.line + 5, f, 0), null, "already in the water");
  assert.equal(w.mirrored(150, f.line - 900, f, 0), null, "too high to be seen in it");
  const deep = w.mirrored(150, f.line - (f.height - f.line) * 0.95 / w.SQUASH, f, 0, [], 0);
  assert.ok(deep.opacity < 0.12, "it fades out instead of ending at an edge");
});

test("the swell moves the mirror gently, and a ripple pushes it only near its ring", () => {
  const f = w.waterFrame(340), y = f.line - 60;
  let most = 0, step = 0, before = null;
  for (let t = 0; t < 40; t += 1 / 30) {
    const at = w.mirrored(170, y, f, t), still = w.mirrored(170, y, f, t, [], 0);
    most = Math.max(most, Math.hypot(at.x - still.x, at.y - still.y));
    if (before) step = Math.max(step, Math.hypot(at.x - before.x, at.y - before.y));
    before = at;
  }
  assert.ok(most > 9 && most < 340 * 0.1, `moves ${most} px`);
  assert.ok(step < 3, `never jumps: ${step} px in one frame`);
  const ring = w.ringOf(w.fillRipple(BORN), BORN + 1200, f);
  const push = (x, yy) => { const a = w.slopeAt(x, yy, f, 0, [ring], 0); return Math.hypot(...a); };
  assert.ok(push(ring.x + ring.radius + 5, ring.y) > 0.1);
  assert.ok(push(ring.x, ring.y) < 0.01 && push(ring.x + ring.radius + 80, ring.y) < 0.01);
});

test("the drawn surface uses the same waves as the mirrored dots", () => {
  const f = w.waterFrame(340, 393), terms = WATER_SHADER.split("\n").filter((l) => l.trim().startsWith("w = cos("));
  assert.equal(terms.length, w.WAVES.length);
  const sum = new Function("q", "time", "bend", "crowd", `const { cos, pow } = Math; let w, x = 0, y = 0; const add = (a, b) => { x += w * a; y += w * b; };\n${terms.map((l) => l.replace(/s \+= w \* float2\(/, "add(")).join("\n")}\nreturn [x, y];`);
  for (const [px, py, time] of [[40, 30, 0], [200, 60, 3.3], [350, 120, 71]]) {
    const near = py / f.height, depth = 1 / (near + 0.3), across = (px - f.cx) / f.size * depth * 1.7;
    const [x, y] = sum({ x: across, y: depth }, time, 0.6 * Math.sin(1.7 * across - 0.4 * time), depth * depth / f.height), mine = w.slopeAt(px, py, f, time);
    const k = (0.5 + 0.5 * near) * w.SWELL_HEIGHT;
    assert.ok(Math.abs(x * k - mine[0]) < 2e-3 && Math.abs(y * k - mine[1]) < 2e-3, `${px},${py}: ${[x * k, y * k]} against ${mine}`);
  }
  const uniforms = w.waterUniforms(f, { dots: [], rim: 1, body: 1, wake: 1, glow: 1 }, []);
  const size = { float: 1, float2: 2, float4: 4 };
  const declared = [...WATER_SHADER.matchAll(/uniform (float[24]?) (\w+)(?:\[(\d+)\])?;/g)];
  assert.deepEqual(declared.map((d) => d[2]).sort(), Object.keys(uniforms).sort());
  for (const [, type, name, count] of declared) assert.equal([uniforms[name]].flat().length, size[type] * Number(count ?? 1), name);
});

/** The real sphere and the real water drawn together, one frame of 40 ms at a time. */
function scene(t, props) {
  const mobile = require("node:module").createRequire(path.join(__dirname, "..", "apps/mobile/package.json")), React = mobile("react"), { act, create } = mobile("react-test-renderer"), ts = require("typescript");
  const was = globalThis.IS_REACT_ACT_ENVIRONMENT; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let queue = new Map(), id = 0, ts0 = 0, view;
  t.after(() => { act(() => view.unmount()); globalThis.IS_REACT_ACT_ENVIRONMENT = was; delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame; });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: BORN });
  globalThis.requestAnimationFrame = (fn) => { id += 1; queue.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (n) => { queue.delete(n); };
  const effect = props.effect === undefined ? { make: "ok" } : props.effect;
  const canvas = new Proxy({ Skia: { Path: { Make: () => ({ moveTo() {}, lineTo() {} }) }, RuntimeEffect: { Make: () => effect } }, vec: (x, y) => ({ x, y }) }, { get: (o, k) => k in o ? o[k] : String(k) });
  const native = { AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) }, StyleSheet: { create: (x) => x }, Vibration: { vibrate() {} }, Text: "Text", View: "View" };
  const component = (name) => {
    const code = ts.transpileModule(read(`${name}.tsx`), { fileName: `${name}.tsx`, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, mod = { exports: {} };
    new Function("module", "exports", "require", code)(mod, mod.exports, (r) => r === "react-native" ? native : r === "@shopify/react-native-skia" ? canvas : r.startsWith(".") ? load(r.slice(2)) : mobile(r));
    return mod.exports;
  };
  const { WaterRipple } = component("waterRipple"), { DotSphere } = component("dotSphere"), feed = { current: null, listener: null };
  const show = (now) => act(() => {
    const p = { live: true, idle: true, lastMarketEventAt: BORN, fillCount: 3, reducedMotion: false, ...now }, { idle, ...shared } = p;
    const e = React.createElement(React.Fragment, null, React.createElement(WaterRipple, { size: 340, wide: 393, feed, ...shared }), React.createElement(DotSphere, { width: 340, alive: true, feed, idle, ...shared }));
    if (view) view.update(e); else view = create(e);
  });
  const run = (ms) => { for (let at = 0; at < ms; at += 40) act(() => { t.mock.timers.tick(40); ts0 += 40; const now = [...queue.values()]; queue = new Map(); for (const fn of now) fn(ts0); }); };
  const water = () => { const root = view.root.findAll((n) => n.type === "View" && n.props.testID === "now-water")[0]; return { uniforms: root?.findAll((n) => n.type === "Shader")[0]?.props.uniforms, lines: (root?.findAll((n) => n.type === "Points") ?? []).map((n) => n.props) }; };
  const circles = () => view.root.findAll((n) => n.type === "Circle").slice(0, 2).map((n) => ({ ...n.props, ...n.findAll((g) => g.type === "RadialGradient")[0]?.props, r: n.props.r }));
  return { show, run, water, circles, feed, pending: () => queue.size };
}
const picture = (v) => JSON.stringify(v.water());

test("the water mirrors every frame of the sphere, and comes to rest with it when no market event is recent", (t) => {
  const v = scene(t, {});
  v.show({ reducedMotion: null }); assert.deepEqual(v.water().lines, [], "before the OS answers there is no sphere and no mirror of one");
  v.show({}); v.run(1000);
  assert.ok(v.water().uniforms.body < 1 && v.water().lines.length > 0, "the gathering dots are mirrored too");
  v.run(3000);
  const mirroredDots = v.water().lines.reduce((n, l) => n + l.points.length / 2, 0);
  assert.ok(mirroredDots > 60, `${mirroredDots} dots on the water`); assert.ok(v.water().lines.length <= 30, "a handful of drawing calls");
  assert.equal(v.water().uniforms.rim, v.feed.current.rim, "the same frame as the sphere");
  const one = picture(v); v.run(40); assert.notEqual(picture(v), one, "it moves while the sphere does");
  v.show({ idle: false }); v.run(8000);
  assert.equal(v.pending(), 0, "no frame is asked for any more"); const rest = picture(v);
  v.run(2000); assert.equal(picture(v), rest);
});

test("the halo lies behind the big sphere only, fades out inside its square and never pulses", (t) => {
  const v = scene(t, {}); v.show({}); v.run(4000);
  const [halo, body] = v.circles(); assert.equal(halo.r, 170); assert.ok(body.r < halo.r, "drawn first, so everything else lies over it");
  assert.equal(halo.positions.at(-1), 1); assert.match(halo.colors.at(-1), /,0\)$/, "no edge");
  assert.ok(halo.colors.every((c) => Number(c.match(/,([\d.]+)\)$/)[1]) <= 0.2), "faint");
  const before = halo.opacity; v.show({ fillCount: 4 }); for (let i = 0; i < 20; i += 1) { v.run(80); assert.equal(v.circles()[0].opacity, before); }
  assert.match(read("dotSphere.tsx"), /\{alive \? <Circle [^\n]*HALO/);
});

test("a ripple comes only from a real advance, plays to its end and leaves the water still", (t) => {
  const v = scene(t, {}), rings = () => v.water().uniforms.ring.filter((_, i) => i % 4 === 3 && v.water().uniforms.ring[i] > 0).length;
  v.show({}); v.show({ idle: false }); v.run(9000); assert.equal(rings(), 0); assert.equal(v.pending(), 0);
  v.show({ idle: false, lastMarketEventAt: BORN - 5000 }); v.run(400); assert.equal(rings(), 0, "an older time is no event");
  v.show({ idle: false, lastMarketEventAt: BORN - 5000, fillCount: 4 }); v.run(400); assert.equal(rings(), 1); assert.ok(v.water().uniforms.kind.includes(1));
  let before = null; for (let ms = 0; ms < 3000; ms += 400) { const now = picture(v); assert.notEqual(now, before); before = now; v.run(400); }
  v.run(9000); assert.equal(rings(), 0); assert.equal(v.pending(), 0);
  v.show({ idle: false, live: false, lastMarketEventAt: BORN - 5000, fillCount: 5 }); v.run(400); assert.equal(rings(), 0, "no ripple without live data");
});

test("with motion reduced the water is one still mirror, and a device without the surface drawing still shows the dots", (t) => {
  const v = scene(t, { effect: null });
  v.show({ reducedMotion: true }); assert.equal(v.water().uniforms, undefined); assert.ok(v.water().lines.length > 0);
  const still = picture(v); v.show({ reducedMotion: true, fillCount: 9, lastMarketEventAt: BORN + 60_000 }); v.run(2000);
  assert.equal(v.pending(), 0); assert.equal(v.water().lines.flatMap((l) => l.points).length > 0, true); assert.ok(still.length > 0);
  assert.equal(v.feed.current.rim, 0);
});

test("a busy market gives calm single ripples, and a fill is never dropped for them", () => {
  let list = [];
  for (let ms = 0; ms < 3000; ms += 100) list = w.pushRipple(list, w.tickRipple(ms, ms));
  const born = list.map((r) => r.born);
  for (let i = 1; i < born.length; i += 1) assert.ok(born[i] - born[i - 1] >= w.TICK_RIPPLE_GAP_MS);
  const withFill = w.pushRipple(list, w.fillRipple(3000));
  assert.equal(withFill.at(-1).kind, "FILL");
  assert.ok(withFill.length <= w.MAX_RIPPLES);
});

test("market ripples never push out a fill that is still on the water", () => {
  let list = [];
  for (const ms of [0, 500, 1000]) list = w.pushRipple(list, w.fillRipple(ms));
  for (const ms of [1100, 2200, 3300]) {
    list = w.pushRipple(list, w.tickRipple(ms, ms));
    assert.equal(list.filter((r) => r.kind === "FILL").length, 3, `${ms}`);
    assert.ok(list.length <= w.MAX_RIPPLES);
  }
  let fills = [];
  for (const ms of [0, 10, 20, 30, 40]) fills = w.pushRipple(fills, w.fillRipple(ms));
  assert.deepEqual(fills.map((r) => r.born), [10, 20, 30, 40], "only a newer fill replaces the oldest one");
  assert.ok(w.pushRipple(fills, w.tickRipple(50, 50)).every((r) => r.kind === "FILL"), "a tick finds no room among four fills");
});

test("source pin: ripples come only from real server advances, frames run only while one is alive, and the sphere does not depend on them", () => {
  const src = read("waterRipple.tsx"), now = read("instrumentNow.tsx");
  assert.match(src, /const animate = live && reducedMotion === false;/, "still without live data, before the OS answers and under reduce-motion");
  assert.match(src, /marketTickAdvanced\(previousMarket\.current, lastMarketEventAt\)/);
  assert.match(src, /fillAdvanced\(previousFill\.current, fillCount\)/);
  assert.match(src, /some\(\(r\) => ripplePhase\(r, now\) != null\)\) handle = requestAnimationFrame\(loop\)/);
  assert.match(src, /cancelAnimationFrame\(handle\)/);
  assert.doesNotMatch(src + read("waterRippleModel.ts") + read("waterShader.ts"), /Math\.random|setInterval|fetch\(/);
  assert.ok(now.indexOf("<WaterRipple ") < now.indexOf("<DotSphere "), "the water is behind the sphere");
  assert.equal((now.match(/feed=\{feed\}/g) ?? []).length, 2, "the water mirrors the sphere on this screen");
  assert.match(now, /<WaterRipple [^\n]*fillCount=\{fresh \? fillCount : null\}/);
  assert.doesNotMatch(read("dotSphere.tsx"), /waterRipple/i, "the sphere does not depend on the water drawing");
});
