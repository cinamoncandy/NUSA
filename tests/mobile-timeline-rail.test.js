"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const m = { exports: {} };
new Function("module", "exports", ts.transpileModule(read("apps/mobile/src/timelineDotModel.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(m, m.exports);
const { timelineDot, timelineLine } = m.exports;

test("dot colour follows the event's own tone and kind", () => {
  assert.equal(timelineDot({ tone: "NOW", kind: "DECISION" }), "NOW");
  assert.equal(timelineDot({ tone: "ATTENTION", kind: "DECISION" }), "ATTENTION");
  assert.equal(timelineDot({ tone: "NORMAL", kind: "LOSS_LIMIT" }), "ATTENTION");
  assert.equal(timelineDot({ tone: "MUTED", kind: "FILL" }), "MUTED");
  assert.equal(timelineDot({ tone: "NORMAL", kind: "FILL" }), "FILL");
  assert.equal(timelineDot({ tone: "NORMAL", kind: "START" }), "PLAIN");
});

test("the connector starts at the first dot, ends at the last, and a lone event has none", () => {
  assert.deepEqual(timelineLine(0, 3), { above: false, below: true });
  assert.deepEqual(timelineLine(1, 3), { above: true, below: true });
  assert.deepEqual(timelineLine(2, 3), { above: true, below: false });
  assert.deepEqual(timelineLine(0, 1), { above: false, below: false });
});

test("source pin: the rail is drawn from tokens, hidden from screen readers, and the row text is unchanged", () => {
  const v = read("apps/mobile/src/recordsView.tsx");
  assert.match(v, /testID="timeline-rail"/);
  assert.match(v, /importantForAccessibility="no-hide-descendants" testID="timeline-rail"/);
  assert.doesNotMatch(v, /#[0-9A-Fa-f]{6}\b/);
  assert.match(v, /accessibilityLabel=\{`오늘: /);
});
