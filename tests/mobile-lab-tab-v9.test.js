"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");

test("Lab tab (UI v9): corner sphere in the head, Alpha Lab status before the old PAPER record, old record folded by default", () => {
  const view = read("apps/mobile/src/learningView.tsx");
  assert.match(view, /<CornerSphere testID="lab-head-sphere" \/>/);
  assert.match(view, /reserve=\{CORNER_SPHERE_RESERVE\}/);
  assert.match(view, /const \[legacyOpen, setLegacyOpen\] = useState\(false\)/, "the old PAPER record starts folded");
  const alpha = view.indexOf("<AlphaLabStatusPanel");
  const toggle = view.indexOf('testID="learning-legacy-toggle"');
  const legacyBlock = view.indexOf("{legacyOpen ? <>");
  const tiles = view.indexOf('testID="learning-result-tiles"');
  const study = view.indexOf("<StudyTimeline");
  assert.ok(alpha > 0 && alpha < toggle, "Alpha Lab status comes before the folded old record");
  assert.ok(toggle < legacyBlock && legacyBlock < tiles, "old PAPER results sit inside the fold");
  assert.ok(tiles < view.indexOf("</> : null}", legacyBlock), "the result tiles are inside the folded block");
  assert.ok(study > view.indexOf("</> : null}", legacyBlock), "the order-book study timeline stays outside the fold");
  assert.match(view, /과거 모의투자 기록/);
  // The risk-block notice is safety text: it must be OUTSIDE the fold and before the toggle.
  const narrow = view.indexOf("model.narrowest ?");
  assert.ok(narrow > 0 && narrow < toggle, "the risk-block line stays visible above the fold toggle");
  assert.equal(view.split("model.narrowest ?").length - 1, 1, "shown once, not duplicated inside the fold");
  // Every old PAPER panel is inside the fold; the toggle is an accessible, large-enough button.
  const foldEnd = view.indexOf("</> : null}", legacyBlock);
  for (const panel of ["<LoopChainStrip", "<CostWaterfall", "<NullComparison", "<PaperResultBars", "<OverfitGate"]) {
    const at = view.indexOf(panel, legacyBlock);
    assert.ok(at > legacyBlock && at < foldEnd, `${panel} sits inside the fold`);
  }
  assert.match(view, /accessibilityRole="button" accessibilityState=\{\{ expanded: legacyOpen \}\}/);
  assert.match(view, /fold: \{[^}]*minHeight: 52/);
  assert.match(view, /<View style=\{styles\.heroSphere\} pointerEvents="none"><CornerSphere testID="lab-head-sphere" \/>/);
});
