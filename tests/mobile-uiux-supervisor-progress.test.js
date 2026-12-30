const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const home = fs.readFileSync(path.join(root, "apps/mobile/src/homeView.tsx"), "utf8");
const contract = fs.readFileSync(path.join(root, "packages/contracts/src/operationalProgress.ts"), "utf8");

test("Canonical HOME does not restore the retired Supervisor progress panel", () => {
  assert.doesNotMatch(home, /<SupervisorProgressPanel/);
  assert.doesNotMatch(home, /home-supervisor-progress-attention/);
  assert.match(home, /testID="home-master-rail"/);
  assert.match(home, /testID="home-now"/);
  assert.match(home, /testID="account-hero-card"/);
  assert.match(home, /testID="ai-card"/);
  assert.match(home, /testID="home-risk-status"/);
  assert.match(home, /testID="home-decision-stage"/);
  assert.match(home, /testID="home-paper-performance"/);
  assert.match(home, /testID="home-paper-learning"/);
  assert.match(home, /PAPER ONLY · LIVE NONE · AI ZERO AUTHORITY/);
});

test("Supervisor progress remains a truthful reusable read-only projection", () => {
  assert.match(contract, /authority: "READ_ONLY"/);
  assert.match(contract, /scope: "OPERATIONAL_EVIDENCE_ONLY"/);
});
