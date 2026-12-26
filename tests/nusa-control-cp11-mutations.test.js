"use strict";
// CP11 mutation check: every new decision of the stage-and-bind seal and unseal is removed or reordered in a COPY of the controller, and the CP11 tests are run
// against that copy through NUSA_CONTROL_UNDER_TEST. Each mutant must make them fail; the unmodified copy must pass. No host, no network, no secret.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "deploy", "control", "nusa-control.js"), "utf8").replace(/\r\n/g, "\n");
const posixOnly = process.platform === "win32" ? { skip: "the controller runs only on the Linux host" } : {};

// One line per mutant, what it breaks (each must make the CP11 tests fail):
//  1 skip stage remount ro      -> the stage stays rw: stage rule check / bind never happens on a rw stage
//  2 bind twice                 -> the second bind of an already bound path fails: no bind-twice allowed
//  3 swap remount and bind      -> bind of a rw stage (rw/rw in both views), remount after bind never reaches the service view (H1 trap)
//  4 mount final directly       -> the CP10 order (H1): no stage, no bind
//  5 bind before writing        -> the final path would show the grant before the stage is sealed
//  6 skip stage rule            -> a stage not ro/ro would be bound (bind must not happen unless stage is proven ro/ro)
//  7 skip final rule            -> a final path that is not ro/ro in the host table would be accepted
//  8 skip grant bytes check     -> a missing or altered grant at the final path would be accepted
//  9 skip file list check       -> extra or missing files at the final path would be accepted
// 10 stage umount before final  -> wrong unmount order
// 11 no remount rw of the stage -> grant files cannot be deleted from a ro stage
// 12 bind not undone            -> the bound final path is left mounted after a failed seal
// 13 no stuck marker            -> an unprovable unseal would not block later grants
// 14 directories not removed    -> stage and grant directory left behind after an unseal
// 15 bind failure ignored       -> a failed bind would continue to the order mode
const mutants = [
  ["skip the remount read-only of the stage", 'mountRc(() => mountOps.remount(stageDir, "ro")) !== 0', "false"],
  ["bind twice", "if (mountRc(() => mountOps.bind(stageDir, grantDir)) !== 0)", "if (mountRc(() => mountOps.bind(stageDir, grantDir)) !== 0 || mountRc(() => mountOps.bind(stageDir, grantDir)) !== 0)"],
  ["swap remount and bind (bind first, remount the bound path afterwards)", 'mountRc(() => mountOps.remount(stageDir, "ro")) !== 0', 'mountRc(() => mountOps.bind(stageDir, grantDir)) !== 0'],
  ["mount the final directory directly, like CP10", "mountOps.mountTmpfs(stageDir)", "mountOps.mountTmpfs(grantDir)"],
  ["bind before writing the grant", "    // A close-only grant is issued already expired", "    mountRc(() => mountOps.bind(stageDir, grantDir));\n    // A close-only grant is issued already expired"],
  ["do not verify the stage with the shared rule", "!isMountPoint(stageDir, info2) || !mountIsReadOnly(stageDir, info2)", "!isMountPoint(stageDir, info2)"],
  ["do not verify the final path with the shared rule", "!isMountPoint(grantDir, info3) || !mountIsReadOnly(grantDir, info3)", "!isMountPoint(grantDir, info3)"],
  ["do not check that the grant file is visible and identical at the final path", "|| readNoFollow(fsx, gp) !== text || readNoFollow(fsx, nonceFile) !== `${body.nonce}\\n`", ""],
  ["do not check the file list at the final path", "[...visible.names].sort().join() !== [path.basename(gp), GRANT_NONCE_NAME].sort().join()", "false"],
  ["unmount the stage before the final bind", 'if (finalMaybe) { mountRc(() => mountOps.umount(grantDir)); finalGone = proveGone(grantDir); } // step 1: the bind first', "if (stageMaybe) mountRc(() => mountOps.umount(stageDir)); if (finalMaybe) { mountRc(() => mountOps.umount(grantDir)); finalGone = proveGone(grantDir); }"],
  ["no remount rw of the stage before deleting", 'if (stageMaybe) mountRc(() => mountOps.remount(stageDir, "rw")); // step 2', ""],
  ["do not undo the bind when the final path is not sealed", "bindIssued = true;\n", "bindIssued = false;\n"],
  ["a stuck unseal writes no marker", "try { atomicWrite(fsx, cfg.stateDir, stuckFile,", "try { if (true) throw new Error('x'); atomicWrite(fsx, cfg.stateDir, stuckFile,"],
  ["do not remove the directories", 'try { fsx.rmdirSync(d); } catch (e) { if (e && e.code !== "ENOENT"', 'try { void d; } catch (e) { if (e && e.code !== "ENOENT"'],
  ["a bind failure is not a refusal", "if (mountRc(() => mountOps.bind(stageDir, grantDir)) !== 0) return undo(\"GRANT_MOUNT_FAILED\", \"the bind to the grant directory failed\");", "mountRc(() => mountOps.bind(stageDir, grantDir));"],
];

function runAgainst(file) {
  const env = { ...process.env, NUSA_CONTROL_UNDER_TEST: file }; delete env.NODE_TEST_CONTEXT; // a child test run must not believe it is nested
  const r = spawnSync(process.execPath, ["-r", path.join(root, "tests", "register-dist.cjs"), "--test", "--test-reporter=tap", "--test-name-pattern=CP11", path.join(root, "tests", "nusa-control-commissioning-grant.test.js")], { cwd: root, env, encoding: "utf8", timeout: 170_000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

test("CP11 mutation: the unmodified copy passes the CP11 tests (control run)", posixOnly, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-cp11-mut-"));
  const f = path.join(dir, "nusa-control.js"); fs.writeFileSync(f, source);
  const r = runAgainst(f);
  assert.equal(r.status, 0, r.out.slice(-1500)); assert.match(r.out, /# pass \d+/);
  fs.rmSync(dir, { recursive: true, force: true });
});

for (const [name, from, to] of mutants) {
  test(`CP11 mutation caught: ${name}`, posixOnly, () => {
    assert.equal(source.split(from).length - 1, 1, `the mutation anchor must occur exactly once: ${from.slice(0, 60)}`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-cp11-mut-"));
    const f = path.join(dir, "nusa-control.js"); fs.writeFileSync(f, source.replace(from, () => to));
    const r = runAgainst(f);
    fs.rmSync(dir, { recursive: true, force: true });
    assert.notEqual(r.status, 0, `the CP11 tests did not notice this mutation: ${name}`);
  });
}
