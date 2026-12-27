"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

test("source pins: the frozen sphere is still, takes no touch, has no props from the server, and uses tokens only", () => {
  const c = read("apps/mobile/src/frozenLockSphere.tsx");
  assert.match(c, /pointerEvents="none"/);
  assert.match(c, /DashPathEffect/, "dashed rim");
  assert.doesNotMatch(c, /Animated|requestAnimationFrame|useEffect|fetch\(|Math\.random\(|snapshot|#[0-9A-Fa-f]{6}\b/);
  const v = read("apps/mobile/src/safetyView.tsx");
  assert.match(v, /<FrozenLockSphere \/>/);
  // The three rows that said the same thing are one fact row now (owner 2026-12-27); the fact itself comes from the model.
  assert.doesNotMatch(v, /label="모드"|label="바꾸는 곳"/);
  assert.match(v, /row\.label === "실거래" \|\| row\.label === "AI"/);
  assert.match(read("apps/mobile/src/safetyScreenModel.ts"), /label: "실거래", hint: "모의투자만 해요\. 앱 안에 실거래를 켜는 곳이 없어요", value: "잠김 · 영구"/);
});

test("model: front dots only, darker than the live sphere, deterministic", () => {
  const ts = require("typescript");
  const m = { exports: {} };
  const dot = { exports: {} };
  const compile = (f, mod, req) => new Function("module", "exports", "require", ts.transpileModule(read(f), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(mod, mod.exports, req);
  compile("apps/mobile/src/dotSphereModel.ts", dot, require);
  compile("apps/mobile/src/frozenSphereModel.ts", m, (n) => (n === "./dotSphereModel" ? dot.exports : require(n)));
  const F = m.exports;
  const a = F.frozenSphereBatches(80, 80, 60), b = F.frozenSphereBatches(80, 80, 60);
  assert.deepEqual(a, b);
  const total = a.reduce((n, g) => n + g.length, 0);
  assert.ok(total > 100 && total < F.FROZEN_DOT_COUNT, "only the front side");
  for (const g of a) for (const p of g) assert.ok(Math.hypot(p.x - 80, p.y - 80) <= 60 * 1.3);
  assert.ok(F.FROZEN_DOT_OPACITY.every((o, i) => o <= [0.28, 0.5, 0.75, 0.95][i] * 0.6), "dark");
  assert.equal(F.frozenSphereBatches(0, 0, 0).reduce((n, g) => n + g.length, 0), 0);
});
