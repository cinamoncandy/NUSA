const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("js-yaml");

const real = yaml.load(fs.readFileSync(path.join(__dirname, "..", ".aipos/nexus/registry.yaml"), "utf8"));
const entry = (id) => real.entries.find((e) => e.id === id);

test("the OFT pilot is tracked in layers and none of them is written as done without evidence (2026-12-25)", () => {
  const layers = entry("oft-pilot-approval-layers");
  assert.ok(layers);
  assert.equal(layers.status, "CANDIDATE", "unproven state stays a candidate record");
  for (const word of ["code", "CI", "independent review", "merge", "host apply", "PAPER observation", "economics", "LIVE approval"]) assert.match(layers.guidance, new RegExp(word));
  assert.match(layers.guidance, /INSUFFICIENT/);
  assert.match(layers.guidance, /liveAuthority NONE/);
  assert.match(layers.guidance, /out of pilot scope/);
  assert.doesNotMatch(layers.guidance, /profitable|profit confirmed|ready for live|approved for live/i);
});

test("the control recovery and OFT implementation records name owner, head and next action and separate review from release", () => {
  const control = entry("control-tables-recovery-state");
  assert.match(control.guidance, /head [0-9a-f]{8}/, "names the exact head it was read at");
  assert.match(control.guidance, /MAIN\/Codex/);
  assert.match(control.guidance, /review is not a release approval/);
  // merged code is not an applied server: this stays unverified until a host run after the merge is read
  assert.match(control.guidance, /Applied to host: unverified/);
  const oft = entry("oft-implementation-pr-3725-state");
  assert.match(oft.guidance, /head [0-9a-f]{8}/, "names the exact head it was read at");
  assert.match(oft.guidance, /FLOW/);
  assert.match(oft.guidance, /no pin was loosened/);
  assert.match(oft.guidance, /Next action/);
});

test("the plan tracking record separates core path work from off path work and marks estimates (2026-12-26)", () => {
  const plan = entry("oft-pilot-plan-tracking");
  assert.ok(plan);
  assert.equal(plan.status, "CANDIDATE");
  for (const word of ["Core path", "Off the core path", "next action per owner", "48 h"]) assert.match(plan.guidance, new RegExp(word));
  assert.match(plan.guidance, /removes no OFT blocker/);
  const oft = entry("oft-implementation-pr-3725-state");
  assert.match(oft.guidance, /SELL/);
  assert.match(oft.guidance, /requalif/i);
  assert.match(oft.guidance, /Open:/);
});

test("the chart pattern list is a deferred inactive record that links existing work and claims no evidence (2026-12-26)", () => {
  const deferred = entry("strategy-reference-chart-patterns-deferred");
  assert.ok(deferred);
  assert.equal(deferred.status, "CANDIDATE");
  assert.match(deferred.guidance, /DEFERRED \/ inactive/);
  assert.match(deferred.guidance, /not profit evidence/);
  assert.match(deferred.guidance, /3507/);
  assert.match(deferred.guidance, /3719/);
  assert.match(deferred.guidance, /No work order, owner or deadline/);
  assert.doesNotMatch(deferred.guidance, /profitable|adopted|improves profit/i);
});

test("the research record rules keep the six statuses and create no work from saving (2026-12-26)", () => {
  const rules = entry("strategy-reference-record-rules");
  assert.ok(rules);
  for (const word of ["reference candidate", "deferred hypothesis", "in research", "validation passed", "rejected", "integrated", "source and check date", "overlap and links"]) assert.match(rules.guidance, new RegExp(word));
  assert.match(rules.guidance, /creates no work order, issue, PR, owner or deadline/);
  assert.match(rules.guidance, /No protected holdout/);
  const doc = fs.readFileSync(path.join(__dirname, "..", "docs/design/NUSA_OPPORTUNITY_COST_BASIS_DESIGN.md"), "utf8");
  const section = doc.slice(doc.indexOf("연구 항목 기록 규칙과 상태"), doc.indexOf("층 구분: 위 모든 줄은"));
  for (const status of ["참고 후보", "보류 가설", "연구 중", "검증 통과", "기각", "통합됨"]) assert.match(section, new RegExp(status));
  assert.match(section, /성과는 자료 수가 아니라/);
});
