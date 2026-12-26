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
  assert.match(control.guidance, /483c45fa/);
  assert.match(control.guidance, /MAIN\/Codex/);
  assert.match(control.guidance, /review is not a release approval/);
  assert.match(control.guidance, /applied to host no/);
  const oft = entry("oft-implementation-pr-3725-state");
  assert.match(oft.guidance, /748f1569/);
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
  assert.match(oft.guidance, /no SELL decision/);
  assert.match(oft.guidance, /REQUALIFICATION_REQUIRED/);
  assert.match(oft.guidance, /design input only/);
});
