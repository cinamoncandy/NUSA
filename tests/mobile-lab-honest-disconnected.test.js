"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (name) => require(path.join(__dirname, "..", "dist/apps/mobile/src", `${name}.js`));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile", file), "utf8").replace(/\r\n/g, "\n");
const { buildPaperLearningScreen } = load("paperLearningScreen");
const { buildLearningScreen } = load("learningScreenModel");
const { buildStudyTimeline } = load("learningPanelsModel");
const { fieldWord } = load("fieldWords");

const state = (over) => ({ ...buildPaperLearningScreen([], "RUNNING", "PROJECTION_EMPTY"), dataSource: "SERVER_STREAM", status: "RUNNING", halt: null, latestRisk: null, ...over });

test("records on this phone never read as a running server; server records still do", () => {
  const evidence = { outcome: "PROMOTE" };
  for (const status of ["RUNNING", "PAUSED"]) {
    const local = buildLearningScreen(state({ dataSource: "LOCAL_FALLBACK", status, latestEvidence: evidence }));
    assert.equal(local.headline, "이 휴대폰의 기록만 보여요", status);
    assert.match(local.sub, /서버가 돌고 있는지는 여기서 알 수 없어요/);
    assert.equal(local.tone, "ATTENTION");
    assert.doesNotMatch(local.headline + local.sub, /돌고 있어요|평가 결론이 있어요/);
  }
  const empty = buildLearningScreen(state({ dataSource: "PROJECTION_EMPTY" }));
  assert.equal(empty.headline, "아직 서버 기록이 없어요");
  assert.equal(buildLearningScreen(state({ latestEvidence: evidence })).headline, "모의투자 연계가 돌고 있어요");
});

test("a halt or an error still comes before the phone-only notice, and so does the designed collect-only pause", () => {
  assert.equal(buildLearningScreen(state({ dataSource: "LOCAL_FALLBACK", status: "HALTED" })).tone, "LOSS");
  assert.equal(buildLearningScreen(state({ dataSource: "LOCAL_FALLBACK", status: "ERROR" })).headline, "PAPER 연계에 오류가 있어요");
  assert.equal(buildLearningScreen(state({ dataSource: "LOCAL_FALLBACK", status: "PAUSED" }), { collectOnly: true }).headline, "수집 전용이라 판단은 쉬어요");
});

test("a past study says only what the app has: the text is the same with no connection, an old snapshot or a live one", () => {
  const now = Date.parse("2026-12-30T00:00:00Z");
  const rows = buildStudyTimeline(now);
  for (const row of rows) {
    assert.equal(row.status, row.id.startsWith("호가") ? "판정 시점이 지났어요 · 결과를 아직 받지 못했어요" : "판정 시점이 지났어요 · 앱에 아직 결과가 없어요", row.id);
    assert.doesNotMatch(row.status, /서버가|안 보냈|연결하면|확인하세요/, row.id);
  }
  // GRILL P2: the model takes no freshness or connection input, so an old heartbeat cannot change the claim.
  assert.doesNotMatch(read("src/learningPanelsModel.ts") + read("src/learningView.tsx") + read("App.tsx"), /serverSeen/);
  const result = { schemaVersion: 1, studyId: "ML_ORDERBOOK_60M_20261126", status: "HOLDOUT_FAIL", eligible: 3, discoveryPass: false };
  assert.match(buildStudyTimeline(now, undefined, result).find((r) => r.id === "호가3").status, /불합격/);
});

test("the connection card is one plain sentence and a button", () => {
  const app = read("App.tsx");
  const card = app.slice(app.indexOf("function DashboardConnectionRequired"), app.indexOf("export default function App()"));
  assert.match(card, /label="연결 설정 열기"/);
  assert.doesNotMatch(card, /endpoint|토큰|PAPER CONNECTION|\{reason\}/);
});

test("the read-only header shows Korean state words and keeps an unknown code as given", () => {
  const source = read("src/fieldScreensModel.ts");
  const codes = [...new Set([...source.matchAll(/(?:statusWord|eyebrow): "([A-Z_ ]+)"/g)].map((m) => m[1]))];
  assert.ok(codes.length >= 8);
  for (const code of codes) assert.match(fieldWord(code), /[가-힣]/, code);
  assert.equal(fieldWord("SOMETHING_NEW"), "SOMETHING_NEW");
  assert.equal(fieldWord("toString"), "toString");
});
