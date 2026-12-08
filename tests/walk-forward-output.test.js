"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeExclusiveOutput } = require("../scripts/lib/write-exclusive-output.js");

test("walk-forward output is published atomically without replacing an existing result", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-output-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const output = path.join(directory, "result.json");

  writeExclusiveOutput(output, "{\"status\":\"PASS\"}\n");
  assert.equal(fs.readFileSync(output, "utf8"), "{\"status\":\"PASS\"}\n");
  assert.deepEqual(fs.readdirSync(directory), ["result.json"]);

  assert.throws(() => writeExclusiveOutput(output, "{\"status\":\"FAIL\"}\n"), { code: "EEXIST" });
  assert.equal(fs.readFileSync(output, "utf8"), "{\"status\":\"PASS\"}\n");
  assert.deepEqual(fs.readdirSync(directory), ["result.json"]);
});
