"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeExclusiveOutput } = require("../scripts/lib/write-exclusive-output.js");

test("walk-forward output is published only after the complete file is synced and never replaces an existing result", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-output-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const output = path.join(directory, "result.json");
  const contents = "{\"status\":\"PASS\"}\n";
  const originalFsync = fs.fsyncSync;
  const originalLink = fs.linkSync;
  let tempFileSynced = false;
  let completeAtPublish = false;

  fs.fsyncSync = (fd) => {
    if (fs.fstatSync(fd).isFile()) tempFileSynced = true;
    return originalFsync(fd);
  };
  fs.linkSync = (tempPath, finalPath) => {
    assert.equal(finalPath, output);
    assert.equal(tempFileSynced, true, "the temporary file is synced before publication");
    assert.equal(fs.existsSync(finalPath), false, "the final name is absent while bytes are being written");
    assert.equal(fs.readFileSync(tempPath, "utf8"), contents);
    completeAtPublish = true;
    return originalLink(tempPath, finalPath);
  };
  try {
    writeExclusiveOutput(output, contents);
  } finally {
    fs.fsyncSync = originalFsync;
    fs.linkSync = originalLink;
  }

  assert.equal(completeAtPublish, true);
  assert.equal(fs.readFileSync(output, "utf8"), contents);
  assert.deepEqual(fs.readdirSync(directory), ["result.json"]);

  assert.throws(() => writeExclusiveOutput(output, "{\"status\":\"FAIL\"}\n"), { code: "EEXIST" });
  assert.equal(fs.readFileSync(output, "utf8"), contents);
  assert.deepEqual(fs.readdirSync(directory), ["result.json"]);
});

test("failed partial temporary write leaves no visible output or temporary fragment", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-output-fail-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const output = path.join(directory, "result.json");
  const originalWrite = fs.writeFileSync;
  fs.writeFileSync = (target, ...args) => {
    if (typeof target === "number") {
      fs.writeSync(target, "partial");
      throw new Error("synthetic write failure");
    }
    return originalWrite(target, ...args);
  };
  try {
    assert.throws(() => writeExclusiveOutput(output, "partial"), /synthetic write failure/);
  } finally {
    fs.writeFileSync = originalWrite;
  }
  assert.equal(fs.existsSync(output), false);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test("directory-sync failure is reported after only a complete result is published", (t) => {
  if (process.platform === "win32") {
    t.skip("Node does not provide the same directory fsync operation on Windows");
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-output-dir-sync-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const output = path.join(directory, "result.json");
  const contents = "{\"status\":\"PASS\"}\n";
  const originalFsync = fs.fsyncSync;
  fs.fsyncSync = (fd) => {
    if (fs.fstatSync(fd).isDirectory()) {
      const error = new Error("synthetic directory sync failure");
      error.code = "EIO";
      throw error;
    }
    return originalFsync(fd);
  };
  try {
    assert.throws(() => writeExclusiveOutput(output, contents), /synthetic directory sync failure/);
  } finally {
    fs.fsyncSync = originalFsync;
  }
  assert.equal(fs.readFileSync(output, "utf8"), contents);
  assert.deepEqual(fs.readdirSync(directory), ["result.json"]);
});
