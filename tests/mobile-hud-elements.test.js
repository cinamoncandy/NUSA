const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { buildDataStamp } = require("../dist/apps/mobile/src/dataStampModel.js");

test("the data stamp is the snapshot age on a whole-unit scale, and nothing for a missing or future time", () => {
  const s = buildDataStamp(1_000_000 - 12_000, 1_000_000);
  assert.deepEqual({ ...s }, { label: "SNAPSHOT", age: "12초 전", note: "서버 집계 · 서버가 시작된 뒤부터 센 값" });
  assert.equal(buildDataStamp(undefined, 1), null);
  assert.equal(buildDataStamp(Number.NaN, 1), null);
  assert.equal(buildDataStamp(0, 1), null);
  assert.equal(buildDataStamp(2_000_000, 1_000_000), null, "a time in the future is not shown");
});

test("the home screen shows the stamp only for a live snapshot and keeps the plain footnote otherwise", () => {
  const src = fs.readFileSync("apps/mobile/src/nowView.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /const dataStamp = stale \|\| snapshot == null \? null : buildDataStamp\(snapshot\.generatedAt, Date\.now\(\)\);/);
  assert.match(src, /dataStamp == null \? <Text style=\{styles\.footnote\}>숫자는 서버가 시작된 뒤부터 센 값이에요<\/Text>/);
  assert.match(src, /testID="now-data-stamp"/);
});

test("glass cards carry four corner brackets that stay inside the rounded edge", () => {
  const src = fs.readFileSync("apps/mobile/src/aiKit.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /<Path path=\{cornerTicksPath\(size\.width, size\.height, radius\)\}/);
  const body = src.match(/export function cornerTicksPath[\s\S]*?\n}\n/)[0];
  assert.equal((body.match(/`M /g) || []).length, 4, "one bracket per corner");
  assert.match(body, /Math\.max\(7, Math\.round\(radius \* 0\.4\)\)/, "inset grows with the radius");
  assert.doesNotMatch(body, /#[0-9a-fA-F]{3,6}\b/);
});
