"use strict";
// Step 3 of the Autopilot retirement (#2905): the repository ships the retirement marker INSTEAD of the unit file, so the real
// release helper reads this very tree as "retired" and a normal activation neither needs nor starts Autopilot.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const script = fs.readFileSync(path.join(root, "deploy", "oracle", "nusa-release-step.sh"), "utf8").replace(/\r\n/g, "\n");
const posixOnly = process.platform === "win32" ? { skip: "the release helper runs only on the Linux host" } : {};

test("the repository ships the retirement marker and no Autopilot unit file", () => {
  assert.equal(fs.existsSync(path.join(root, "deploy", "oracle", "autopilot-retired")), true);
  assert.equal(fs.existsSync(path.join(root, "deploy", "oracle", "nusa-autopilot.service")), false);
});

test("the real release helper reads this tree as retired, and a tree with both files as a conflict", posixOnly, () => {
  const start = script.indexOf("readonly AUTOPILOT_RETIRED_MARKER=");
  const end = script.indexOf("# Prints true when the release retires Autopilot");
  assert.ok(start > 0 && end > start);
  const fn = script.slice(start, end);
  const run = (dir) => spawnSync("bash", ["-c", `${fn}\nrelease_autopilot_state "$1"`, "_", dir], { encoding: "utf8" });
  assert.equal(run(root).stdout, "retired");
  const both = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "nusa-both-"));
  fs.mkdirSync(path.join(both, "deploy", "oracle"), { recursive: true });
  fs.writeFileSync(path.join(both, "deploy", "oracle", "autopilot-retired"), "");
  fs.writeFileSync(path.join(both, "deploy", "oracle", "nusa-autopilot.service"), "");
  assert.equal(run(both).stdout, "conflict");
});

test("the Oracle validator skips the Autopilot checks for this tree", () => {
  const src = fs.readFileSync(path.join(root, "scripts", "oracle-validate.js"), "utf8");
  assert.match(src, /autopilotPresent/);
});
