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

test("it never lights by itself: no pulse, no light; a pulse is a ring that travels and fades", () => {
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

test("owner 2026-12-03: no glow, no growing or shrinking ball and no wriggling lattice; a real rise only slips the lines", () => {
  const src = read("latticeSphere.tsx");
  assert.doesNotMatch(src, /glowIce|glowPink|glowCount|r=\{3 \+ 5 \* n\.l\}/, "no halo around lit nodes and no glowing edges");
  assert.doesNotMatch(src, /shockScale|const shock\b|waveLift/, "the ball never changes size and the nodes never move");
  assert.match(src, /R = size \* 0\.42;/, "a fixed ball radius");
  const model = read("latticeSphereModel.ts");
  assert.doesNotMatch(model, /shockScale|shockSpring|LATTICE_SHOCK|waveLift|LATTICE_WAVE_LIFT/, "the shock and the wave are gone from the model");
});

test("owner 2026-12-03: the orbit dot was cancelled; nothing orbits the ball", () => {
  assert.doesNotMatch(read("latticeSphere.tsx"), /orbitDot|scene\.dots|ORBIT/);
  assert.doesNotMatch(read("latticeSphereModel.ts"), /orbitDot|LATTICE_ORBIT/);
});

test("owner 2026-12-03: the sphere has no event motion; a real rise only changes node colours", () => {
  const src = read("latticeSphere.tsx"), model = read("latticeSphereModel.ts");
  assert.doesNotMatch(src, /glitchShift|magnetPull|waveLift|shockScale|trembleOffset|orbitDot|slip\[/, "nothing slips, leans, ripples, shocks, trembles or orbits");
  assert.doesNotMatch(model, /glitchShift|LATTICE_GLITCH|magnetPull|LATTICE_MAGNET|waveLift|LATTICE_WAVE|shockScale|LATTICE_SHOCK|trembleOffset|orbitDot/, "none of those exist in the model");
  assert.match(src, /R = size \* 0\.42;/, "a fixed ball radius");
  assert.match(src, /rotate\(v, yaw, LATTICE_TILT\)/, "the nodes only follow the turning");
  assert.match(src, /nodeLight\(v, shown, now\)/, "events still colour the nodes");
});

test("owner 2026-12-07: glass shell and back blur; the ball keeps its size", () => {
  const src = read("latticeSphere.tsx"), model = read("latticeSphereModel.ts");
  assert.match(src, /R = size \* 0\.42;/, "a fixed ball radius");
  assert.doesNotMatch(src, /Rim glow|scene\.R \* 1\.12/, "owner 2026-12-07: the rim glow was removed");
  assert.match(src, /Glass shell/, "glass shell");
  assert.doesNotMatch(src, /rgba\(255,255,255,0\.30\)|scene\.R \* 0\.42, cy|scene\.cx - scene\.R \* 0\.42/, "owner 2026-12-08: the highlight spot was removed");
  assert.match(src, /BUCKETS\[b\]!\.z < 0 \? <BlurMask blur=\{LATTICE_BACK_BLUR\}/, "only the back nodes are blurred");
  assert.doesNotMatch(src, /scene\.R \* 1\.19/, "nothing outside the canvas");
  assert.ok(m.LATTICE_BACK_BLUR > 0 && m.LATTICE_BACK_BLUR <= 2);
});

test("owner 2026-12-08: the teal/violet tints (aurora wash and holographic shift) were removed from the ball; event colours are unchanged", () => {
  const src = read("latticeSphere.tsx"), model = read("latticeSphereModel.ts"), ds = read("designSystem.ts");
  assert.doesNotMatch(src, /aurora|SweepGradient colors=\{\["rgba\(150,120,255|iris|tintAngle|110,150,255/, "no teal or violet wash on the ball");
  assert.doesNotMatch(model, /auroraAngle|irisPhase|irisIndex|LATTICE_IRIS_COUNT/, "their helpers are gone");
  assert.doesNotMatch(ds, /iris: Object\.freeze/, "and their palette");
  assert.match(src, /R = size \* 0\.42;/, "a fixed ball radius");
  assert.match(src, /n\.pink \? wavePalette\.pink : latticePalette\.flash/, "event colours are unchanged");
});


test("owner 2026-12-08: afterglow, scan line, fill wash and film grain were removed; the rings and the node colours remain", () => {
  const src = read("latticeSphere.tsx"), model = read("latticeSphereModel.ts");
  assert.doesNotMatch(src, /afterglow|trails\.current|scanLight|scanPosition|scanEnvelope|fillWash|fillAt|grainPoints|grain\./i, "none of the four effects is in the component");
  assert.doesNotMatch(model, /afterglow|LATTICE_AFTERGLOW|fillWash|LATTICE_FILL_MS|scanLight|scanPosition|scanEnvelope|LATTICE_SCAN|grainPoints/i, "none of the four effects is in the model");
  assert.equal(typeof m.afterglow, "undefined");
  assert.equal(typeof m.fillWash, "undefined");
  assert.equal(typeof m.scanLight, "undefined");
  assert.equal(typeof m.grainPoints, "undefined");
  assert.match(src, /nodeLight\(v, shown, now\)/, "events still colour the nodes with the travelling ring");
  assert.match(src, /R = size \* 0\.42;/, "a fixed ball radius");
});

test("owner 2026-12-08 (neural links and thinking dots): event-bound only; short lines from the decision's node, three dots under the ball; no loading claim", () => {
  const src = read("latticeSphere.tsx"), model = read("latticeSphereModel.ts");
  assert.doesNotMatch(model.slice(model.indexOf("Neural links and thinking dots")), /Math\.random|Date\.now/, "pure");
  assert.match(src, /moving && live \? shown\.filter\(\(p\) => !p\.order/, "only with motion and live data, once per decision, never per order");
  assert.match(src, /R = size \* 0\.42;/, "a fixed ball radius");
  assert.match(src, /size \* 0\.045/, "the dots stay inside the canvas under the ball");
  const lat = m.buildLattice();
  const from = m.neuralOriginIndex(lat.vertices, [0, 0, 1]);
  assert.ok(lat.vertices[from][2] > 0.97, "the node facing the viewer");
  assert.equal(m.neuralOriginIndex(lat.vertices, [0, 0, 1]), from, "deterministic");
  const t = m.neuralTargets(lat.vertices, from);
  assert.equal(t.length, m.LATTICE_NEURAL_LINKS);
  assert.ok(!t.includes(from) && new Set(t).size === t.length);
  const d = t.map((i) => m.angleBetween(lat.vertices[from], lat.vertices[i]));
  assert.deepEqual([...d].sort((a, b) => a - b), d, "nearest first");
  assert.deepEqual(m.neuralTargets(lat.vertices, from), t, "fixed for the lattice");
  assert.equal(m.neuralTargets(lat.vertices, 99999).length, 0);
  assert.equal(m.neuralTargets(lat.vertices, from, Number.NaN).length, 0);
  assert.equal(m.neuralTargets(lat.vertices, from, 1000).length, 32, "capped");
  assert.equal(m.neuralAlpha(-1), 0);
  assert.equal(m.neuralAlpha(m.LATTICE_NEURAL_MS + 1), 0);
  assert.equal(m.neuralAlpha(Number.NaN), 0);
  assert.equal(m.neuralAlpha(0), 0);
  assert.ok(m.neuralAlpha(200) > m.neuralAlpha(1200), "quick in, slow out");
  assert.deepEqual(m.thinkingDots(-5), [0, 0, 0], "no decision, no dots");
  assert.deepEqual(m.thinkingDots(m.LATTICE_THINK_MS + 1), [0, 0, 0]);
  assert.deepEqual(m.thinkingDots(Number.NaN), [0, 0, 0]);
  for (let ms = 0; ms <= m.LATTICE_THINK_MS; ms += 25) for (const a of m.thinkingDots(ms)) assert.ok(a >= 0 && a <= 1);
  const [a0, a1, a2] = m.thinkingDots(300 * 1 + 0), [b0, b1, b2] = m.thinkingDots(300 * 2);
  assert.ok(a1 > a0 && a1 > a2, "the second dot leads at one step");
  assert.ok(b2 > b0 && b2 > b1, "the third dot leads at two steps");
});

test("owner 2026-12-08 (event ring): a new decision (pink) or a real fill (red) sends one thin ring out from the ball's edge that grows a little and fades; nothing otherwise", () => {
  const src = read("latticeSphere.tsx"), model = read("latticeSphereModel.ts");
  assert.doesNotMatch(model.slice(model.indexOf("Event ring (owner")), /Math\.random|Date\.now/, "pure");
  assert.match(src, /moving && live \? rings\.current\.flatMap/, "only with motion allowed and live data");
  assert.match(src, /R = size \* 0\.42;/, "the ball keeps its radius");
  assert.match(src, /filter\(\(p\) => !p\.order\)\.map\(\(p\) => \(\{ born: p\.born, kind: "DECISION"/, "decisions ring, orders do not");
  assert.match(src, /fillRise\(lastFills\.current, fillCount\)/, "only a real rise of the fill count rings");
  assert.match(src, /e\.fill \? latticePalette\.fill : latticePalette\.ice/, "colour-meaning rule: fill mint, decision ice");
  assert.equal(m.eventRing(-1), null);
  assert.equal(m.eventRing(m.LATTICE_EVENT_RING_MS + 1), null);
  assert.equal(m.eventRing(Number.NaN), null);
  const start = m.eventRing(0), mid = m.eventRing(m.LATTICE_EVENT_RING_MS / 2), end = m.eventRing(m.LATTICE_EVENT_RING_MS);
  assert.equal(start.radiusScale, 1, "leaves from the edge");
  assert.equal(start.alpha, 0);
  assert.ok(mid.radiusScale > 1 && mid.radiusScale < end.radiusScale, "grows");
  assert.ok(Math.abs(end.radiusScale - (1 + m.LATTICE_EVENT_RING_GROWTH)) < 1e-12);
  assert.ok(mid.alpha > 0 && mid.alpha < 1 && end.alpha === 0, "fades out");
  assert.ok(0.42 * (1 + m.LATTICE_EVENT_RING_GROWTH) + 0.01 < 0.5, "stays inside the canvas");
  for (let ms = 0; ms <= m.LATTICE_EVENT_RING_MS; ms += 40) { const e = m.eventRing(ms); assert.ok(e.alpha >= 0 && e.alpha <= 1); }
});

test("owner 2026-12-08 (core sphere): a small sparse dark ball inside, turning the other way; a new decision lights a few of its nodes; the main ball is untouched", () => {
  const src = read("latticeSphere.tsx"), model = read("latticeSphereModel.ts");
  assert.doesNotMatch(model.slice(model.indexOf("Core sphere (owner")), /Math\.random|Date\.now/, "pure");
  assert.match(src, /R = size \* 0\.42;/, "a fixed ball radius for the main ball");
  assert.match(src, /moving && live \? shown\.filter\(\(p\) => !p\.order\)\.map\(\(p\) => now - p\.born\)\.filter\(\(ms\) => ms >= 0 && ms <= LATTICE_CORE_MS\)/, "the flash needs motion and live data, decisions only");
  const lat = m.buildLattice(), core = m.buildCore();
  assert.equal(lat.vertices.length, m.LATTICE_NODE_COUNT, "the main lattice is unchanged");
  assert.equal(lat.edges.length, m.LATTICE_EDGE_COUNT);
  assert.equal(core.vertices.length, 42);
  assert.equal(core.edges.length, 120);
  assert.equal(m.buildCore(), core, "built once");
  for (const v of core.vertices) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9);
  assert.ok(m.LATTICE_CORE_SCALE > 0.25 && m.LATTICE_CORE_SCALE < 0.45, "a small core");
  assert.equal(m.coreYaw(m.LATTICE_REST_YAW), m.LATTICE_REST_YAW, "same rest pose, still when the ball is still");
  assert.equal(m.coreYaw(Number.NaN), m.LATTICE_REST_YAW);
  const a = m.coreYaw(m.LATTICE_REST_YAW + 1) - m.LATTICE_REST_YAW;
  assert.ok(a < 0 && Math.abs(a) < 1, "the other way, slower");
  assert.equal(m.coreFlash(-1), 0);
  assert.equal(m.coreFlash(m.LATTICE_CORE_MS + 1), 0);
  assert.equal(m.coreFlash(Number.NaN), 0);
  assert.equal(m.coreFlash(0), 0);
  assert.ok(m.coreFlash(150) > m.coreFlash(1200), "quick in, slow out");
  const projected = core.vertices.map((v) => m.rotate(v, m.coreYaw(m.LATTICE_REST_YAW), m.LATTICE_CORE_TILT));
  const lit = m.coreLitNodes(projected);
  assert.equal(lit.length, m.LATTICE_CORE_LIT_NODES);
  assert.ok(lit.every((i) => projected[i][2] > 0.15), "only front-facing nodes");
  assert.deepEqual(m.coreLitNodes(projected), lit, "deterministic");
  assert.equal(m.coreLitNodes(projected, Number.NaN).length, 0);
  assert.equal(m.coreLitNodes(projected, 1000).length <= 16, true, "capped");
});

test("owner 2026-12-08 (neural firing): a new decision's signal runs along the lattice edges hop by hop, on some branches, fading behind the wavefront; brightness only", () => {
  const src = read("latticeSphere.tsx"), model = read("latticeSphereModel.ts");
  assert.doesNotMatch(model.slice(model.indexOf("Neural firing (owner")), /Math\.random|Date\.now/, "pure");
  assert.match(src, /moving && live \? shown\.filter\(\(p\) => !p\.order/, "only with motion and live data, decisions only");
  assert.match(src, /R = size \* 0\.42;/, "a fixed ball radius");
  assert.doesNotMatch(src, /neuralTargets/, "the straight links to the nearest nodes are gone");
  const lat = m.buildLattice();
  const from = m.neuralOriginIndex(lat.vertices, [0, 0, 1]);
  const hops = m.hopDistances(lat, from);
  assert.equal(hops.length, lat.vertices.length);
  assert.equal(hops[from], 0);
  assert.ok(hops.every((h) => h >= 0), "every node is reachable");
  for (const [a, b] of lat.edges) assert.ok(Math.abs(hops[a] - hops[b]) <= 1, "neighbours differ by at most one hop");
  assert.equal(Math.max(...hops) * m.LATTICE_FIRE_HOP_MS < m.LATTICE_NEURAL_MS, true, "the wave reaches everywhere inside the window");
  assert.deepEqual(m.hopDistances(lat, 99999).every((h) => h === -1), true);
  assert.deepEqual(m.hopDistances(lat, Number.NaN).every((h) => h === -1), true);
  // branches: always next to the origin, otherwise a fixed share
  assert.equal(m.fireBranch(1, 2, 7, 0), true);
  assert.equal(m.fireBranch(1, 2, 7, 3), m.fireBranch(2, 1, 7, 3), "order of the ends does not matter");
  let on = 0, total = 0;
  for (const [a, b] of lat.edges) { total += 1; if (m.fireBranch(a, b, 12345, 2)) on += 1; }
  assert.ok(on / total > 0.4 && on / total < 0.7, `about ${m.LATTICE_FIRE_BRANCH_PERCENT}% of the branches carry the signal (${on / total})`);
  assert.notDeepEqual(lat.edges.map(([a, b]) => m.fireBranch(a, b, 1, 2)), lat.edges.map(([a, b]) => m.fireBranch(a, b, 2, 2)), "another decision takes other branches");
  // brightness rides the wavefront
  assert.equal(m.edgeFire(-1, 0, 1), 0);
  assert.equal(m.edgeFire(m.LATTICE_NEURAL_MS + 1, 0, 1), 0);
  assert.equal(m.edgeFire(Number.NaN, 0, 1), 0);
  assert.equal(m.edgeFire(300, 2, 1), 0, "high before low is invalid");
  const at = (hop) => m.edgeFire(m.LATTICE_FIRE_HOP_MS * (hop + 1), hop, hop + 1);
  assert.ok(at(3) > 0.2 && at(3) <= 1, "bright when the front is on the edge");
  assert.ok(m.edgeFire(m.LATTICE_FIRE_HOP_MS * 4, 8, 9) < 0.05, "dark before the front arrives");
  assert.ok(m.edgeFire(m.LATTICE_FIRE_HOP_MS * 12, 1, 2) < 0.05, "dark behind the front");
  assert.ok(m.nodeFire(m.LATTICE_FIRE_HOP_MS * 2, 2) > m.nodeFire(m.LATTICE_FIRE_HOP_MS * 2, 6));
  assert.equal(m.nodeFire(100, -1), 0);
  for (let ms = 0; ms <= m.LATTICE_NEURAL_MS; ms += 50) for (let hop = 0; hop < 12; hop += 1) { const v = m.nodeFire(ms, hop), e = m.edgeFire(ms, hop, hop + 1); assert.ok(v >= 0 && v <= 1 && e >= 0 && e <= 1); }
});

test("owner 2026-12-08 (colour meaning): ice = decision, pink = order, mint = fill/healthy, red = loss/halt, amber = attention; mint exists in the lattice palette and the rings use it", () => {
  const ds = read("designSystem.ts");
  assert.match(ds, /fill: "#7CE3B0"/);
  assert.match(ds, /auroraLow: "rgba\(162,173,184,0\.07\)"/, "the background's low wash is neutral grey, not blue-violet");
  assert.doesNotMatch(read("latticeSphere.tsx"), /calmPalette\.loss/, "red is no longer used for a fill ring");
});

test("owner 2026-12-08 (background and menu icons): the backdrop is a faint dot matrix and the selected tab icon is filled softly", () => {
  const kit = read("aiKit.tsx"), icons = read("tabIcons.tsx");
  assert.match(kit, /<Points points=\{dots\} mode="points" style="stroke" strokeCap="round" strokeWidth=\{1\.6\}/, "dots, not lines");
  assert.doesNotMatch(kit, /p\.moveTo\(x, 0\)/, "the line grid is gone");
  assert.match(icons, /active && paths\[0\]\?\.path != null \? <Path path=\{paths\[0\]\.path\} style="fill"/, "the selected icon has a soft fill");
  assert.match(icons, /strokeWidth=\{1\.8\}/);
});
