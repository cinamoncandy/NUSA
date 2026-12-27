"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const src = (file) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", file), "utf8");
const dist = (file) => require(path.join(__dirname, "..", "dist/apps/mobile/src", file));
const { serverErrorCopy, kstDateTime } = dist("serverErrorCopy.js");
const { monitorLabel, monitorValue } = dist("monitorCopy.js");
const { primaryDestinationDisplayLabels } = dist("navigationContract.js");

test("a failed server request reads as a plain cause first, with the evidence kept in Korean time", () => {
  const raw = "PAPER operations unavailable (502). [BACKEND_FAILURE /api/paper-operations HTTP 502 @ 2026-12-26T15:10:00.000Z]";
  const [cause, evidence, ...rest] = serverErrorCopy(raw).split("\n");
  assert.equal(rest.length, 0);
  assert.match(cause, /서버에 문제가 생겨/);
  assert.equal(evidence, "기술 정보: BACKEND_FAILURE /api/paper-operations HTTP 502 · 12-27 00:10 KST");
  assert.match(serverErrorCopy("x [TIMEOUT /api/paper-operations @ 2026-12-26T15:10:00.000Z]"), /제시간에/);
  assert.match(serverErrorCopy("기기와 서버의 시간이 맞는지 확인하세요. [SCHEMA_MISMATCH /api/paper-operations @ 2026-12-26T15:10:00.000Z]"), /^기기와 서버의 시간이/, "a Korean reason is more exact and stays");
  assert.match(serverErrorCopy("odd [NEW_CODE /x @ not-a-time]"), /^odd\n기술 정보: NEW_CODE \/x$/, "an unknown code keeps its own words and no made-up time");
  assert.equal(serverErrorCopy("연결이 필요합니다."), "연결이 필요합니다.");
  assert.equal(kstDateTime(Number.NaN), null);
});

test("every failure category the client can report has a plain cause", () => {
  const block = /FailureCategory =([\s\S]*?);/.exec(src("personalPaperOperationsClient.ts"))[1];
  const categories = [...block.matchAll(/"([A-Z_]+)"/g)].map((match) => match[1]);
  assert.ok(categories.length >= 9);
  for (const category of categories.filter((name) => name !== "SCHEMA_MISMATCH")) {
    assert.match(serverErrorCopy(`english [${category} /r @ 2026-12-26T15:10:00.000Z]`), /^[^\n]*[가-힣]/, category);
  }
});

test("monitor metric labels are Korean and a server code with no entry stays verbatim", () => {
  for (const file of ["liveReadinessMonitorView.tsx", "realReadOnlyMonitorView.tsx", "shadowObservabilityMonitorView.tsx"]) {
    const view = src(file);
    assert.match(view, /\{monitorLabel\(label\)\}/, file);
    for (const [, label] of view.matchAll(/<Metric label="([^"]+)"/g)) assert.match(monitorLabel(label), /[가-힣]/, `${file} ${label}`);
  }
  assert.equal(monitorValue("BUY"), "매수");
  assert.equal(monitorValue("LEASE_NOT_GRANTED"), "LEASE_NOT_GRANTED");
  assert.match(src("orderHistoryView.tsx"), /monitorValue\(order\.side\)/);
});

test("the tab is read aloud with the name it shows, and the gate dots and safety line are accessible", () => {
  assert.match(src("primaryNavigation.tsx"), /accessibilityLabel=\{primaryDestinationDisplayLabels\[destination\]\}/);
  assert.equal(primaryDestinationDisplayLabels.Home, "지금");
  assert.match(src("gateDots.tsx"), /hit: \{ width: 48, height: 48,/);
  assert.match(src("safetyLine.tsx"), /accessibilityLiveRegion="polite"/);
  assert.match(src("fieldHeader.tsx"), /factLabel: \{ color: fieldPalette\.muted,/);
});
