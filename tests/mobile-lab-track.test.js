"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const m = { exports: {} };
new Function("module", "exports", ts.transpileModule(read("apps/mobile/src/labTrackModel.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(m, m.exports);
const { buildLabTrack, LAB_STEPS } = m.exports;

test("five steps in the owner's order", () => assert.deepEqual([...LAB_STEPS], ["가설", "데이터", "실험", "검증", "통과"]));

test("registered sits on 가설 with nothing filled", () => {
  const t = buildLabTrack("REGISTERED", null);
  assert.equal(t.current, 0); assert.equal(t.filledBefore, 0); assert.equal(t.ring, "PROGRESS");
});

test("a recorded verdict puts the ring on 검증 and a claimed pass never reaches 통과", () => {
  const t = buildLabTrack("CLAIMED_PASS", "CLAIMED_PASS");
  assert.equal(t.current, 3); assert.equal(t.filledBefore, 3); assert.match(t.label, /확인 전/);
});

test("rings: not enough data is amber, a claimed fail is grey, otherwise white", () => {
  assert.equal(buildLabTrack("OPEN_WITH_VERDICTS", "CLAIMED_NO_INFORMATION_YET").ring, "SHORT_DATA");
  assert.equal(buildLabTrack("OPEN_WITH_VERDICTS", "CLAIMED_NOT_INFORMATIVE").ring, "SHORT_DATA");
  assert.equal(buildLabTrack("CLAIMED_FAIL", null).ring, "FAILED");
  assert.equal(buildLabTrack("OPEN_WITH_VERDICTS", "CLAIMED_FAIL_EARLY").ring, "FAILED");
  assert.equal(buildLabTrack("OPEN_WITH_VERDICTS", "CLAIMED_PASS").ring, "PROGRESS");
});

test("a retired hypothesis has no known position and fills nothing", () => {
  const t = buildLabTrack("RETIRED", "CLAIMED_PASS");
  assert.equal(t.current, null); assert.equal(t.filledBefore, 0); assert.equal(t.ring, "NONE");
});

test("source pin: the panel draws the track from tokens only", () => {
  const p = read("apps/mobile/src/alphaLabStatusPanel.tsx");
  assert.match(p, /<DotTrack state=\{hypothesis\.state\}/);
  assert.doesNotMatch(p, /#[0-9A-Fa-f]{6}\b/);
});
