"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const m = require("../dist/apps/mobile/src/latticeSphereModel.js");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("the lattice is the same 162 nodes and 480 edges every time, all on the unit sphere, every edge once", () => {
  const a = m.buildLattice(), b = m.buildLattice();
  assert.equal(a, b, "built once");
  assert.equal(a.vertices.length, m.LATTICE_NODE_COUNT);
  assert.equal(a.edges.length, m.LATTICE_EDGE_COUNT);
  for (const v of a.vertices) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9);
  assert.equal(new Set(a.edges.map(([p, q]) => `${p}-${q}`)).size, a.edges.length);
  for (const [p, q] of a.edges) assert.ok(p < q && p >= 0 && q < a.vertices.length);
  // every node has 5 or 6 neighbours (an icosphere)
  const deg = new Array(a.vertices.length).fill(0);
  for (const [p, q] of a.edges) { deg[p] += 1; deg[q] += 1; }
  assert.ok(deg.every((d) => d === 5 || d === 6));
});

test("rotate and unrotate are inverses, so a ring origin stays on the same spot of the sphere as it turns", () => {
  for (const p of [[0, 0, 1], [0.6, 0.64, 0.48], [-0.3, 0.2, -0.93]]) {
    const q = m.unrotate(m.rotate(p, 0.9, m.LATTICE_TILT), 0.9, m.LATTICE_TILT);
    for (let i = 0; i < 3; i += 1) assert.ok(Math.abs(q[i] - p[i]) < 1e-9);
  }
});

test("the sphere turns only while live and allowed to move; otherwise one fixed pose", () => {
  assert.equal(m.latticeYaw(50, false, true), m.LATTICE_REST_YAW, "no data");
  assert.equal(m.latticeYaw(50, true, false), m.LATTICE_REST_YAW, "reduce-motion or the OS has not answered");
  assert.equal(m.latticeYaw(Number.NaN, true, true), m.LATTICE_REST_YAW);
  assert.ok(m.latticeYaw(10, true, true) > m.LATTICE_REST_YAW);
});

test("it never lights by itself: no pulse, no light; a pulse is a ring that travels and fades; a fill washes the whole sphere briefly", () => {
  const v = [0, 0, 1];
  assert.deepEqual(m.nodeLight(v, [], 1000), { light: 0, order: 0 });
  assert.equal(m.pulseLight(0, -5), 0);
  assert.equal(m.pulseLight(0, m.LATTICE_PULSE_MS + 1), 0);
  assert.ok(m.pulseLight(0, 10) > 0.9, "the origin lights at the start");
  assert.ok(m.pulseLight(0, m.LATTICE_PULSE_MS * 0.5) < 0.05, "and has been passed by the ring later");
  assert.ok(m.pulseLight(Math.PI * 0.5, m.LATTICE_PULSE_MS * 0.5 / 1.05 * 1.0) > 0.3, "the ring is over the equator around half way");
  const order = { born: 0, order: true, origin: [0, 0, 1] };
  assert.ok(m.nodeLight(v, [order], 10).order > 0.9);
  assert.equal(m.nodeLight(v, [{ ...order, order: false }], 10).order, 0);
  assert.equal(m.fillWash(-1), 0);
  assert.ok(m.fillWash(200) > 0.5);
  assert.equal(m.fillWash(m.LATTICE_FILL_MS + 1), 0);
});

test("pulses come only from real rises, capped, with the last ones as order pulses", () => {
  const o = [0, 0, 1];
  assert.equal(m.pulsesForCounts(null, 5, null, 1, 0, o).length, 0, "no previous count: nothing");
  assert.equal(m.pulsesForCounts(5, 5, 1, 1, 0, o).length, 0);
  assert.equal(m.pulsesForCounts(5, 3, 1, 0, 0, o).length, 0, "a fall is not a rise");
  assert.equal(m.pulsesForCounts(0, 100, 0, 0, 0, o).length, m.LATTICE_MAX_PULSES);
  const p = m.pulsesForCounts(0, 3, 0, 1, 1000, o);
  assert.deepEqual(p.map((x) => x.order), [false, false, true]);
  assert.ok(p[1].born > p[0].born, "staggered");
  assert.equal(m.pulsesForCounts(0, 1.5, 0, 0, 0, o).length, 0, "non-integers are ignored");
});

test("nodes are dimmer and greyer without data; back nodes are small and faint", () => {
  assert.ok(m.nodeOpacity(1, false) < m.nodeOpacity(1, true));
  assert.ok(m.nodeOpacity(-0.5, true) < m.nodeOpacity(0.5, true));
  assert.ok(m.nodeRadius(-0.5, 1) < m.nodeRadius(0.9, 1));
});

test("source pin: 지금 draws the sphere from the counts it has, never for the still islands, and the sphere reads no data of its own", () => {
  const now = read("instrumentNow.tsx");
  assert.match(now, /<LatticeSphere decisionCount=\{live \? decisionCount : null\} orderCount=\{live \? orderCount : null\} fillCount=\{live \? fillCount : null\} live=\{live && tone === "NORMAL"\}/);
  assert.doesNotMatch(now, /IslandCore/, "the island is gone from 지금");
  const sphere = read("latticeSphere.tsx");
  assert.doesNotMatch(sphere, /fetch\(|decisionTrace|Math\.random/);
  assert.match(sphere, /const moving = reducedMotion === false;/, "still until the OS answers and under reduce-motion");
  assert.match(sphere, /live \? nodeLight\(v, shown, now\) : \{ light: 0, order: 0 \}/, "no light without data");
  assert.doesNotMatch(read("latticeSphereModel.ts"), /Math\.random|Date\.now/, "pure");
});

test("without motion nothing travels: a rise is a brief still highlight, then nothing", () => {
  assert.equal(m.staticPulseMs(-1), Number.POSITIVE_INFINITY);
  assert.equal(m.staticPulseMs(0), 40);
  assert.equal(m.staticPulseMs(m.LATTICE_STATIC_MS - 1), 40, "the same early frame the whole time");
  assert.equal(m.staticPulseMs(m.LATTICE_STATIC_MS), Number.POSITIVE_INFINITY);
  assert.ok(m.pulseLight(0, m.staticPulseMs(10)) > 0.9, "the origin is lit");
  assert.equal(m.pulseLight(0, m.staticPulseMs(m.LATTICE_STATIC_MS + 5)), 0, "and then it is gone");
  const src = read("latticeSphere.tsx");
  assert.match(src, /if \(!active \|\| !moving\) return undefined;/, "no frame loop without motion");
  assert.match(src, /moving \? now - p\.born : staticPulseMs\(now - p\.born\)/);
  assert.match(src, /const turning = moving && live && !still;/);
  assert.match(src, /t\.acc \+= /, "the angle is kept when turning stops, so it never jumps");
  assert.doesNotMatch(src.slice(src.indexOf("const scene = useMemo")), /pulses\.current = /, "the scene memo has no side effects on the pulses");
});

test("the plain nodes are drawn as a few point sets, not one element per node", () => {
  const src = read("latticeSphere.tsx");
  assert.match(src, /import \{[^}]*\bPoints\b[^}]*\} from "@shopify\/react-native-skia"/);
  assert.match(src, /scene\.plain\.map\(\(pts, b\) =>/);
  assert.doesNotMatch(src, /scene\.nodes\.map/, "no per-node element list");
});

test("source pin: the records corner sphere lights nothing, never turns, and does not catch touches", () => {
  const view = read("recordsView.tsx");
  assert.match(view, /<LatticeSphere decisionCount=\{null\} orderCount=\{null\} live=\{hb != null\} still width=\{CORNER_SIZE\}/, "still: it never turns on a screen without a health signal");
  assert.match(view, /<View style=\{styles\.corner\} pointerEvents="none" testID="records-sphere">/);
});

test("study markers: one per study, front-facing, spread out, numbered clockwise from the top, the same every time", () => {
  assert.deepEqual(m.studyMarkers(0, m.LATTICE_REST_YAW, m.LATTICE_TILT), []);
  assert.deepEqual(m.studyMarkers(Number.NaN, m.LATTICE_REST_YAW, m.LATTICE_TILT), []);
  const a = m.studyMarkers(8, m.LATTICE_REST_YAW, m.LATTICE_TILT), b = m.studyMarkers(8, m.LATTICE_REST_YAW, m.LATTICE_TILT);
  assert.equal(a.length, 8);
  assert.deepEqual(a, b);
  assert.equal(new Set(a.map((k) => k.node)).size, 8, "distinct nodes");
  const ang = a.map((k) => { const t = Math.atan2(k.x, k.y); return t < 0 ? t + Math.PI * 2 : t; });
  assert.deepEqual([...ang].sort((x, y) => x - y), ang, "clockwise from the top");
  for (let i = 0; i < a.length; i += 1) for (let j = i + 1; j < a.length; j += 1) assert.ok(Math.hypot(a[i].x - a[j].x, a[i].y - a[j].y) > 0.2, "markers do not sit on top of each other");
  assert.equal(m.studyMarkers(99, m.LATTICE_REST_YAW, m.LATTICE_TILT).length <= 16, true, "capped");
});

test("source pin: the learning list numbers its rows like the sphere, and the study sphere has no loop and no data of its own", () => {
  const panels = read("learningPanels.tsx");
  assert.match(panels, /<StudyLattice count=\{rows\.length\} nextIndex=\{nextIndex >= 0 \? nextIndex : null\}/);
  assert.match(panels, /\{rows\.map\(\(r, i\) => <View key=\{r\.id\} style=\{styles\.ev\}>/);
  assert.match(panels, /<Text style=\{styles\.evNo\}>\{i \+ 1\}<\/Text>/);
  const src = read("latticeSphere.tsx"), study = src.slice(src.indexOf("export function StudyLattice"));
  assert.doesNotMatch(study, /requestAnimationFrame|setInterval|useEffect|fetch\(|Math\.random|Date\.now/);
});

test("study sphere numbers do not scale with the OS font and the label never names a marker that is not drawn", () => {
  const src = read("latticeSphere.tsx"), study = src.slice(src.indexOf("export function StudyLattice"));
  assert.match(study, /allowFontScaling=\{false\}/);
  assert.match(study, /lineHeight: 14/);
  assert.match(study, /nextIndex == null \|\| nextIndex >= shownCount \? ""/);
  const sixteen = m.studyMarkers(16, m.LATTICE_REST_YAW, m.LATTICE_TILT);
  assert.ok(sixteen.length >= 12, "most of 16 markers fit on the front");
  assert.equal(new Set(sixteen.map((k) => k.node)).size, sixteen.length);
});

test("owner 2026-12-03: no glow on the sphere; a real rise shocks the ball and ripples the lattice instead", () => {
  const src = read("latticeSphere.tsx");
  assert.doesNotMatch(src, /glowIce|glowPink|glowCount|r=\{3 \+ 5 \* n\.l\}/, "no halo around lit nodes and no glowing edges");
  assert.match(src, /shockScale\(shown, /);
  assert.match(src, /waveLift\(lights\[i\]!\.light\)/);
  assert.match(src, /moving && live \? shockScale/, "no shock without motion or without data");
  // no event: exactly 1, so the ball never moves by itself
  assert.equal(m.shockScale([], Infinity, 1000), 1);
  const o = [0, 0, 1], d = { born: 0, order: false, origin: o }, ord = { born: 0, order: true, origin: o };
  let maxD = 0, maxO = 0, minD = 1;
  for (let ms = 0; ms <= m.LATTICE_SHOCK_MS; ms += 10) {
    maxD = Math.max(maxD, m.shockScale([d], Infinity, ms)); minD = Math.min(minD, m.shockScale([d], Infinity, ms)); maxO = Math.max(maxO, m.shockScale([ord], Infinity, ms));
  }
  assert.ok(maxD > 1.02 && maxD < 1 + m.LATTICE_SHOCK_MAX, `decision shock ${maxD}`);
  assert.ok(maxO > maxD, "an order hits harder than a decision");
  assert.ok(minD < 1 && minD > 1 - m.LATTICE_SHOCK_MAX, "one overshoot back, bounded");
  assert.equal(m.shockScale([d], Infinity, m.LATTICE_SHOCK_MS + 1), 1, "settled");
  assert.equal(m.shockScale([{ ...d, born: 500 }], Infinity, 100), 1, "a pulse not yet born does nothing");
  const many = Array.from({ length: 12 }, () => ord);
  for (let ms = 0; ms <= m.LATTICE_SHOCK_MS; ms += 10) assert.ok(Math.abs(m.shockScale(many, ms, ms) - 1) <= m.LATTICE_SHOCK_MAX + 1e-12, "the sum is capped");
  assert.ok(m.shockScale([], 80, 0) > 1, "a fill bounces the ball");
  // the biggest ball plus the biggest lift still sits inside the canvas (radius 0.42 of it)
  assert.ok(0.42 * (1 + m.LATTICE_SHOCK_MAX) * (1 + m.LATTICE_WAVE_LIFT) < 0.5);
  assert.equal(m.waveLift(0), 1); assert.equal(m.waveLift(1), 1 + m.LATTICE_WAVE_LIFT);
  assert.equal(m.waveLift(NaN), 1); assert.equal(m.waveLift(5), 1 + m.LATTICE_WAVE_LIFT); assert.equal(m.waveLift(-1), 1);
});

test("owner 2026-12-03 (Y): after a real rise some bands of lattice lines slip sideways for 0.2 s and snap back; nothing otherwise", () => {
  const src = read("latticeSphere.tsx");
  assert.match(src, /moving && live \? glitchShift\(\(cy - q\[1\]\) \/ R, shown, now\) \* R : 0/, "only with motion and live data");
  assert.match(src, /xy\[a\]!\[0\] \+ slip\[a\]!/, "the lines slip, the nodes do not");
  const model = read("latticeSphereModel.ts");
  assert.doesNotMatch(model.slice(model.indexOf("Glitch (owner")), /Math\.random|Date\.now/, "pure");
  const p = { born: 5000, order: false, origin: [0, 0, 1] };
  assert.equal(m.glitchShift(0.2, [], 5000), 0, "no pulse, no slip");
  assert.equal(m.glitchShift(0.2, [p], 4999), 0, "not born yet");
  assert.equal(m.glitchShift(0.2, [p], 5000 + m.LATTICE_GLITCH_MS), 0, "over after 0.2 s");
  assert.equal(m.glitchShift(NaN, [p], 5050), 0);
  let slipped = 0, still = 0;
  for (let k = 0; k < m.LATTICE_GLITCH_BANDS; k += 1) {
    const y = -1 + ((k + 0.5) / m.LATTICE_GLITCH_BANDS) * 2;
    for (let ms = 0; ms < m.LATTICE_GLITCH_MS; ms += 10) {
      const v = m.glitchShift(y, [p], 5000 + ms);
      assert.ok(Math.abs(v) <= m.LATTICE_GLITCH_SHIFT + 1e-12, "within the cap");
      if (ms === 0) { if (v !== 0) slipped += 1; else still += 1; }
    }
  }
  assert.ok(slipped >= 2 && still >= 2, `some bands slip and some stay (${slipped}/${still})`);
  const many = Array.from({ length: 8 }, (_, i) => ({ ...p, born: 5000 + i * 3 }));
  for (let y = -1; y <= 1; y += 0.1) assert.ok(Math.abs(m.glitchShift(y, many, 5010)) <= m.LATTICE_GLITCH_SHIFT + 1e-12, "many pulses stay capped");
  assert.deepEqual([m.glitchShift(0.3, [p], 5020)], [m.glitchShift(0.3, [p], 5020)], "deterministic");
  assert.ok(0.42 * (1 + m.LATTICE_GLITCH_SHIFT) < 0.5 && m.LATTICE_GLITCH_MS <= m.LATTICE_PULSE_MS, "inside the canvas and inside the frame loop's window");
});
