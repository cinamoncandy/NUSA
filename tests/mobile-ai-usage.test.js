"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("the NEXUS lesson states what the records really hold: no dev run reported tokens or credits, and the lesson exists (update it when one does)", () => {
  const yaml = require("js-yaml");
  const real = yaml.load(fs.readFileSync(".aipos/nexus/registry.yaml", "utf8"));
  const entry = real.entries.find((e) => e.id === "ai-call-cost-utility-evidence");
  assert.ok(entry);
  assert.equal(entry.status, "VERIFIED");
  assert.match(entry.guidance, /cost stays unknown/);
  assert.match(entry.guidance, /never call AI use a success/);
  const lines = fs.readFileSync(".aipos/nexus/measurements.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const claimed = /null in all (\d+) lines/.exec(entry.guidance);
  assert.ok(claimed, "the lesson names how many lines it checked");
  assert.equal(lines.length, Number(claimed[1]), "a new measurement line means the lesson must be rechecked");
  assert.ok(lines.every((l) => l.measured_tokensReported === null && l.measured_creditsReported === null), "if a run reports tokens or credits, update the lesson and show the number");
});
