"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("Lab: a study shows its name and result before its date, and the list comes before the small sphere", () => {
  const src = read("learningPanels.tsx");
  const view = src.slice(src.indexOf("export function StudyTimeline"), src.indexOf("function SignedBar"));
  const at = (s) => { const i = view.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at("{r.name}</Text>") < at("{r.status}</Text>"));
  assert.ok(at("{r.status}</Text>") < at("판정일 {r.dateLabel}"));
  assert.ok(at("rows.map((r, i)") < at("<StudyLattice"));
  const size = (name) => Number(new RegExp(`  ${name}: \\{[^\\n]*fontSize: readableFont\\((\\d+)\\)`).exec(src)[1]);
  assert.ok(size("evName") > size("evStatus") && size("evStatus") > size("date"));
  assert.match(read("latticeSphere.tsx"), /번호는 위 목록과 같아요/, "the spoken label points at the list where it now is");
});

test("futures: the example button comes last, stays a full touch target and has no box", () => {
  const view = read("futuresView.tsx");
  assert.ok(view.indexOf('testID="futures-preview-toggle"') > view.indexOf('testID="futures-reasons-empty"'));
  const style = /  previewBtn: \{([^\n]*)\}/.exec(view)[1];
  assert.match(style, /minHeight: 48/);
  assert.doesNotMatch(style, /borderWidth/);
});

test("실거래: the locked state is stated once and the read-only footer stays", () => {
  const view = read("safetyView.tsx");
  assert.match(view, /실거래를 켜는 버튼은 없어요/);
  assert.match(view, /liveAuthority=NONE · productionMutationAllowed=false · AI=ZERO_AUTHORITY/);
});
