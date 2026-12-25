"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
// auraModel is pure TypeScript; load it by stripping types with the repo compiler output when present, else transpile in memory.
const ts = require("typescript");
const src = read("apps/mobile/src/auraModel.ts");
const m = { exports: {} };
new Function("module", "exports", ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(m, m.exports);
const A = m.exports;
const c = (o) => ({ lastMarketEventAt: 1, decisionCount: 5, fillCount: 0, ...o });

test("no event on first reading, missing counters or no change", () => {
  assert.equal(A.detectAuraEvent(null, c({}), false), null);
  assert.equal(A.detectAuraEvent(c({}), c({}), false), null);
  assert.equal(A.detectAuraEvent(c({ fillCount: null }), c({ fillCount: 3 }), false), null, "null to a number is not a rise");
  assert.equal(A.detectAuraEvent(c({}), c({ decisionCount: null }), false), null);
});

test("event kinds: tick, pass, stop and the strongest wins", () => {
  assert.equal(A.detectAuraEvent(c({}), c({ lastMarketEventAt: 2 }), false), "TICK");
  assert.equal(A.detectAuraEvent(c({}), c({ decisionCount: 6 }), false), "PASS");
  assert.equal(A.detectAuraEvent(c({}), c({ decisionCount: 6 }), true), "STOP");
  assert.equal(A.detectAuraEvent(c({}), c({ decisionCount: 6, lastMarketEventAt: 2, fillCount: 1 }), true), "FILL");
});

test("pulse fades linearly and a stronger pulse keeps its colour", () => {
  const p = { kind: "FILL", at: 1000 };
  assert.equal(A.auraPulseLevel(p, 1000), 1);
  assert.ok(Math.abs(A.auraPulseLevel(p, 1000 + A.AURA_DECAY_MS / 2) - 0.5) < 1e-9);
  assert.equal(A.auraPulseLevel(p, 1000 + A.AURA_DECAY_MS), 0);
  assert.equal(A.auraPulseLevel(p, 500), 0, "a clock that went backwards draws nothing");
  assert.equal(A.mergeAuraPulse(p, "TICK", 1100).kind, "FILL");
  assert.equal(A.mergeAuraPulse(p, "TICK", 1000 + A.AURA_DECAY_MS + 1).kind, "TICK");
  assert.equal(A.auraAnimating(p, 1000 + A.AURA_DECAY_MS), false);
});

test("frame: idle light, amber when stopped, none from pulses under reduced motion", () => {
  assert.deepEqual(A.auraFrame(null, 0, false, false), { kind: "IDLE", level: A.AURA_IDLE });
  assert.equal(A.auraFrame(null, 0, true, false).level, A.AURA_IDLE_STOPPED);
  assert.equal(A.auraFrame({ kind: "FILL", at: 0 }, 0, false, true).kind, "IDLE");
  assert.equal(A.auraFrame({ kind: "FILL", at: 0 }, 0, false, false).kind, "FILL");
});

test("toRgba parses a token and refuses anything else", () => {
  assert.equal(A.toRgba("#C4F54A", 0.5), "rgba(196,245,74,0.5)");
  assert.equal(A.toRgba("red", 1), "rgba(0,0,0,0)");
  assert.equal(A.toRgba("#C4F54A", 9), "rgba(196,245,74,1)");
});

test("source pin: the aura never takes touch, uses tokens only, loops only while fading, and sits behind the scroll", () => {
  const comp = read("apps/mobile/src/backgroundAura.tsx");
  assert.match(comp, /pointerEvents="none"/);
  assert.doesNotMatch(comp, /#[0-9A-Fa-f]{6}\b|setInterval|Math\.random\(|Blur/);
  assert.match(comp, /if \(auraAnimating\(pulse\.current, n\)\) raf = requestAnimationFrame\(step\)/);
  const now = read("apps/mobile/src/nowView.tsx");
  assert.ok(now.indexOf("<BackgroundAura") > now.indexOf("<AiBackdrop") && now.indexOf("<BackgroundAura") < now.indexOf("<ScrollView"));
  assert.match(now, /blocked \|\| stale \|\| heartbeat == null \? null : <BackgroundAura/);
});
