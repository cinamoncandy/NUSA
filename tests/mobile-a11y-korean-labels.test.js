"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", f), "utf8").replace(/\r\n/g, "\n");

test("the three disclosure buttons that showed an English-only name now have a Korean accessibility label", () => {
  assert.match(read("homeView.tsx"), /accessibilityLabel="이 판단의 근거"/);
  assert.match(read("paperLearningMonitorView.tsx"), /accessibilityLabel="최근 사이클과 이벤트 타임라인"/);
  assert.match(read("supervisorProgressPanel.tsx"), /accessibilityLabel=\{`\$\{expanded \? "증거 접기" : "증거 펼치기"\}, 커밋 \$\{snapshot\.headSha\.slice\(0, 8\)\}`\}/);
});
