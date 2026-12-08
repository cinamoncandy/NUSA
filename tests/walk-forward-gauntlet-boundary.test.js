"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function filesBelow(root) {
  if (!fs.existsSync(root)) return [];
  const output = [];
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (/\.(?:[cm]?js|ts|tsx|ya?ml|json)$/.test(entry.name)) output.push(full);
    }
  }
  return output;
}

test("walk-forward Gauntlet code stays outside cloud, mobile, deploy, and release import graphs", () => {
  const repositoryRoot = path.resolve(__dirname, "..");
  const forbiddenRoots = ["apps/cloud", "apps/mobile", "apps/desktop", "packages", "deploy", ".github/workflows"];
  const forbidden = [];
  for (const relativeRoot of forbiddenRoots) {
    for (const file of filesBelow(path.join(repositoryRoot, relativeRoot))) {
      const source = fs.readFileSync(file, "utf8");
      if (/walk-forward-gauntlet|run-walk-forward\.js/.test(source)) forbidden.push(path.relative(repositoryRoot, file));
    }
  }
  assert.deepEqual(forbidden, []);
});
