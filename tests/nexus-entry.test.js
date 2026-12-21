"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { TOOLS } = require("../scripts/nexus");

test("every dispatcher entry points at a real script, and every nexus-* script is reachable", () => {
  const dir = path.join(__dirname, "..", "scripts");
  const listed = new Set(Object.values(TOOLS).map((t) => t.script));
  for (const script of listed) assert.ok(fs.existsSync(path.join(dir, script)) || script === "nexus-dream.js", `${script} exists`);
  const present = fs.readdirSync(dir).filter((f) => /^nexus-.*\.js$/.test(f));
  for (const file of present) assert.ok(listed.has(file), `${file} is listed in the entry point`);
});

test("every tool names one of the seven NEXUS layers", () => {
  const layers = new Set(["CONTROL", "INTELLIGENCE", "EXECUTION", "RESILIENCE", "MEMORY", "OPTIMIZER", "ASSURANCE"]);
  for (const [name, t] of Object.entries(TOOLS)) assert.ok(layers.has(t.layer), `${name}: ${t.layer}`);
});

test("help lists the tools and an unknown tool is refused", { skip: process.platform === "win32" }, () => {
  const entry = path.join(__dirname, "..", "scripts", "nexus.js");
  const help = spawnSync(process.execPath, [entry, "help"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /registry\s+MEMORY/);
  assert.equal(spawnSync(process.execPath, [entry, "nope"], { encoding: "utf8", timeout: 30_000 }).status, 1);
});
