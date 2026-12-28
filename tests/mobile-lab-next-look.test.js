"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const { nextLookText } = require(path.join(__dirname, "..", "dist/apps/mobile/src/labTrackModel.js"));
const at = (iso) => Date.parse(iso);

test("a look day that went by without a result is never called the next one", () => {
  assert.deepEqual({ ...nextLookText("2026-12-25", null, at("2026-12-28T04:00:00Z")) }, { text: "확인일 지남 · 2026-12-25 · 결과를 받지 못했어요", overdue: true });
  assert.deepEqual({ ...nextLookText("2026-12-25", "CLAIMED_FAIL", at("2026-12-28T04:00:00Z")) }, { text: "지난 확인일 · 2026-12-25", overdue: false });
  assert.equal(nextLookText("2027-01-14", null, at("2026-12-28T04:00:00Z")).text, "다음 확인일 · 2027-01-14");
  // The day itself, in Korean time: 2026-12-25 ends at 15:00 UTC.
  assert.equal(nextLookText("2026-12-25", null, at("2026-12-25T14:59:59Z")).overdue, false);
  assert.equal(nextLookText("2026-12-25", null, at("2026-12-25T15:00:00Z")).overdue, true);
  assert.equal(nextLookText(null, null, 0).text, "다음 확인일 · 예정 없음");
  for (const bad of ["2026-02-31", "soon", ""]) assert.equal(nextLookText(bad, null, at("2026-12-28T04:00:00Z")).text, "다음 확인일 · 알 수 없음");
});

test("the Lab panel shows it through the model", () => {
  const panel = fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src/alphaLabStatusPanel.tsx"), "utf8");
  assert.match(panel, /<NextLook date=\{hypothesis\.nextLookDate \?\? null\} verdict=\{hypothesis\.lastVerdictCode \?\? null\} \/>/);
  assert.match(panel, /nextLookText\(date, verdict, Date\.now\(\)\)/);
});
