"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const root = path.join(__dirname, "..");
const m = require(path.join(root, "dist/apps/mobile/src/learningPanelsModel.js"));
const { RESEARCH_STUDY_SCHEDULE } = require(path.join(root, "dist/apps/cloud/src/researchStudySchedule.js"));
const served = () => m.withUpcomingLooks(m.parseStudySchedule(RESEARCH_STUDY_SCHEDULE) ?? undefined);
const nextOf = (iso, list = served()) => m.buildStudyTimeline(Date.parse(iso), list).find((r) => r.next);

test("the next verdict is the next registered look, not the one in 2028", () => {
  assert.deepEqual([nextOf("2026-12-28T08:00:00Z").id, nextOf("2026-12-28T08:00:00Z").dateLabel], ["폭필터1", "2027-01-05"]);
  assert.match(nextOf("2026-12-28T08:00:00Z").status, /^설계 고정됨 · 8일 남음$/);
  assert.equal(nextOf("2027-01-05T03:00:01Z").id, "신호선별");
  assert.equal(nextOf("2027-02-01T00:00:00Z").dateLabel, "03-07", "the current year is left out");
  assert.deepEqual([nextOf("2027-04-01T00:00:00Z").id, nextOf("2027-04-01T00:00:00Z").dateLabel], ["RET48", "2028-03-31"], "another year is written");
  assert.equal(nextOf("2026-12-28T08:00:00Z", m.withUpcomingLooks()).id, "폭필터1", "also with the built-in list");
});

test("a verdict day is the Korean day", () => {
  const late = [{ id: "a", name: "a", verdictAtMs: Date.parse("2027-01-04T15:00:00Z"), frozen: true }];
  assert.equal(m.buildStudyTimeline(Date.parse("2027-01-02T00:00:00Z"), late)[0].dateLabel, "01-05");
});

test("a look the server sends itself is not shown twice, and no look claims a result", () => {
  const own = [{ id: "폭필터1", name: "서버 이름", verdictAtMs: 1, frozen: true }];
  assert.deepEqual(m.withUpcomingLooks(own).map((s) => s.id), ["폭필터1", "신호선별", "폭필터3"]);
  assert.equal(m.withUpcomingLooks(own)[0].name, "서버 이름");
  for (const r of m.buildStudyTimeline(Date.parse("2027-12-01T00:00:00Z"), m.UPCOMING_LOOKS)) assert.equal(r.status, "판정 시점이 지났어요 · 앱에 아직 결과가 없어요");
});

test("the dates are the registered ones", () => {
  const read = (f) => fs.readFileSync(path.join(root, "docs", f), "utf8"), iso = (id) => new Date(m.UPCOMING_LOOKS.find((s) => s.id === id).verdictAtMs).toISOString().slice(0, 16);
  const breadth = read("RESEARCH_PREREG_AMENDMENT_2026-11-26_BREADTH_STAGED_LOOKS.md");
  assert.ok(breadth.split("\n").find((l) => l.startsWith("| L30 |")).includes(`${iso("폭필터1")}Z`) && breadth.split("\n").find((l) => l.startsWith("| L90 |")).includes(`${iso("폭필터3")}Z`));
  assert.ok(read("RESEARCH_PREREG_2026-11-20_SIGNAL_SCREEN_60M_V2.md").includes(`may not start before **${iso("신호선별")}Z**`));
});
