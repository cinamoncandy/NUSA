"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const yaml = require("js-yaml");
const { LOOKS } = require("../scripts/alpha-lab/breadth-look.js");

// Independent literals: they do not come from LOOKS, so shifting a date in either place breaks a test.
const EXPECTED_RUN_AT = Object.freeze({
  L30: "2027-01-05T03:00:00.000Z",
  L60: "2027-02-04T03:00:00.000Z",
  L90: "2027-03-07T03:00:00.000Z",
  L183: "2027-06-07T03:00:00.000Z",
});
const WORKFLOW = ".github/workflows/research-breadth-look.yml";
const GATE_STEP = "Enforce default branch and registered run time";

function loadWorkflow() {
  return yaml.load(fs.readFileSync(WORKFLOW, "utf8").replace(/\r\n/g, "\n"));
}

function gateScript() {
  const parsed = loadWorkflow();
  const step = Object.values(parsed.jobs).flatMap((job) => job.steps || []).find((candidate) => candidate.name === GATE_STEP);
  assert.ok(step, "the date gate step exists");
  assert.equal(step["continue-on-error"], undefined, "the gate must not ignore its own failure");
  return step.run;
}

const bashWithGnuDate = (() => {
  const probe = spawnSync("bash", ["-c", 'date -u -d "2027-01-05T03:00:00Z" +%s'], { encoding: "utf8" });
  return probe.status === 0 && probe.stdout.trim() === String(Date.parse("2027-01-05T03:00:00Z") / 1000);
})();

// Runs the REAL gate step in bash. `date -u +%s` (the current time) is replaced by FAKE_NOW; every other date call is the real date.
function runGate({ look, now, ref = "refs/heads/main" }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "breadth-gate-"));
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const realDate = spawnSync("bash", ["-c", "command -v date"], { encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(bin, "date"), `#!/usr/bin/env bash
if [ "$#" -eq 2 ] && [ "$1" = "-u" ] && [ "$2" = "+%s" ]; then echo "$FAKE_NOW"; exit 0; fi
exec ${JSON.stringify(realDate)} "$@"
`, { mode: 0o755 });
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", gateScript()], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, LOOK: look, GITHUB_REF: ref, FAKE_NOW: String(now) },
    });
    return { status: result.status, stdout: result.stdout };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the look workflow can only be started by hand, with exactly the four registered looks", () => {
  const parsed = loadWorkflow();
  const triggers = parsed.on ?? parsed[true];
  assert.deepEqual(Object.keys(triggers), ["workflow_dispatch"], "no schedule, push or other trigger may be added");
  assert.deepEqual(triggers.workflow_dispatch.inputs.look.options, ["L30", "L60", "L90", "L183"]);
});

test("the workflow's date table matches the code's registered times and the independent literals", () => {
  const text = gateScript();
  for (const [look, runAt] of Object.entries(EXPECTED_RUN_AT)) {
    assert.equal(LOOKS[look].runAt, runAt, `${look}: the code's runAt equals the registered literal`);
    const yamlValue = new RegExp(`${look}\\) run_at="([^"]+)"`).exec(text)?.[1];
    assert.ok(yamlValue, `${look}: the workflow has a run_at`);
    assert.equal(new Date(yamlValue).toISOString(), runAt, `${look}: the workflow's run_at equals the registered literal`);
  }
});

test("the real workflow gate refuses before the registered time, opens exactly at it, and refuses unknown looks and other branches", { skip: bashWithGnuDate ? false : "needs bash with GNU date" }, () => {
  for (const [look, runAt] of Object.entries(EXPECTED_RUN_AT)) {
    const at = Date.parse(runAt) / 1000;
    const before = runGate({ look, now: at - 1 });
    assert.notEqual(before.status, 0, `${look}: one second early is refused`);
    assert.match(before.stdout, /BREADTH_LOOK_NOT_YET_OPEN/);
    assert.equal(runGate({ look, now: at }).status, 0, `${look}: opens exactly at the registered time`);
    assert.equal(runGate({ look, now: at + 86400 }).status, 0, `${look}: stays open afterwards`);
    assert.notEqual(runGate({ look, now: at + 86400, ref: "refs/heads/feature" }).status, 0, `${look}: a non-main ref is refused even when open`);
  }
  const unknown = runGate({ look: "L31", now: Date.parse("2030-01-01T00:00:00Z") / 1000 });
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stdout, /UNKNOWN_BREADTH_LOOK/);
  assert.notEqual(runGate({ look: "", now: Date.parse("2030-01-01T00:00:00Z") / 1000 }).status, 0, "an empty look is refused");
});
