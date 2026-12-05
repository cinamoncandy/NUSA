"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { decide, main, isControllerActivation } = require("../scripts/release-verdict.js");

const S = "a".repeat(40);
const T = "b".repeat(40);
const ctl = { activation: "controller", controllerOutcome: "DEPLOYED", controllerActiveSha: S, controllerRuntimeOk: "true" };
const ok = { sourceSha: S, backupJob: "success", releaseJob: "success", deploymentResult: "DEPLOYED", healthSha: S, healthOk: "true", ...ctl };

test("only an explicit controller run where every fact agrees is a deployment", () => {
  assert.deepEqual(decide(ok), { deployed: true, result: "DEPLOYED", reason: "ALL_FACTS_AGREE" });
  assert.equal(decide({ ...ok, ...ctl }).deployed, true);
});

test("controller activation is the sole accepted mode and missing or unknown modes fail closed", () => {
  assert.equal(isControllerActivation("controller"), true);
  for (const activation of [undefined, null, "", "helper", "unknown", "Controller", false, true]) {
    assert.equal(isControllerActivation(activation), false, String(activation));
  }
  for (const activation of [undefined, null, ""]) {
    const result = decide({ ...ok, activation });
    assert.deepEqual([result.deployed, result.result, result.reason], [false, "FAILED", "ACTIVATION_MISSING"]);
  }
  for (const activation of ["helper", "unknown", "Controller", false, true]) {
    const result = decide({ ...ok, activation });
    assert.deepEqual([result.deployed, result.result, result.reason], [false, "FAILED", "ACTIVATION_UNSUPPORTED"]);
  }
  const missingEnv = main({
    SOURCE_SHA: S, BACKUP_JOB: "success", RELEASE_JOB: "success", DEPLOYMENT_RESULT: "DEPLOYED",
    HEALTH_SHA: S, HEALTH_OK: "true", CONTROLLER_OUTCOME: "DEPLOYED", CONTROLLER_ACTIVE_SHA: S, CONTROLLER_RUNTIME_OK: "true",
  });
  assert.deepEqual([missingEnv.v.deployed, missingEnv.v.reason], [false, "ACTIVATION_MISSING"]);
  const helperEnv = main({
    SOURCE_SHA: S, BACKUP_JOB: "success", RELEASE_JOB: "success", DEPLOYMENT_RESULT: "DEPLOYED",
    HEALTH_SHA: S, HEALTH_OK: "true", ACTIVATION: "helper", CONTROLLER_OUTCOME: "DEPLOYED",
    CONTROLLER_ACTIVE_SHA: S, CONTROLLER_RUNTIME_OK: "true",
  });
  assert.deepEqual([helperEnv.v.deployed, helperEnv.v.reason], [false, "ACTIVATION_UNSUPPORTED"]);
});


test("the verdict tests detect removal of the controller-only activation guard", () => {
  const source = fs.readFileSync("scripts/release-verdict.js", "utf8").replace(/\r\n/g, "\n");
  const guard = `  if (!isControllerActivation(i.activation)) {
    const missing = i.activation === undefined || i.activation === null || i.activation === "";
    return no("FAILED", missing ? "ACTIVATION_MISSING" : "ACTIVATION_UNSUPPORTED");
  }
`;
  assert.ok(source.includes(guard), "the fail-closed controller guard must remain present");
  const mutatedSource = source.replace(guard, "");
  assert.notEqual(mutatedSource, source, "the mutation fixture must remove the controller guard");

  const mutatedModule = { exports: {} };
  const requireStub = () => ({});
  const sandbox = {
    module: mutatedModule,
    exports: mutatedModule.exports,
    require: requireStub,
    process: { env: {}, stdout: { write() {} }, exit() {} },
  };
  vm.runInNewContext(mutatedSource, sandbox, { filename: "release-verdict-mutated.js" });
  const missingActivation = { ...ok, activation: undefined };
  assert.equal(mutatedModule.exports.decide(missingActivation).deployed, true, "removing the guard would incorrectly accept a missing mode");
  assert.equal(decide(missingActivation).deployed, false, "the real verdict must reject the same input");
});

test("protected main moved is SUPERSEDED, never a deployment", () => {
  const v = decide({ ...ok, deploymentResult: "SKIPPED_MAIN_MOVED", healthSha: T });
  assert.deepEqual([v.deployed, v.result], [false, "SUPERSEDED"]);
});

test("a skipped or missing release job or backup is not a deployment", () => {
  for (const releaseJob of ["skipped", "", undefined, "weird"]) assert.equal(decide({ ...ok, releaseJob }).deployed, false, String(releaseJob));
  for (const backupJob of ["failure", "skipped", "cancelled", "", undefined]) assert.equal(decide({ ...ok, backupJob }).deployed, false, String(backupJob));
});

test("the receipt must say DEPLOYED: any other or missing word fails", () => {
  for (const deploymentResult of ["FAILED", "FAILED_ACTIVATION_IDENTITY", "", undefined, "deployed"]) assert.equal(decide({ ...ok, deploymentResult }).deployed, false, String(deploymentResult));
  assert.equal(decide({ ...ok, releaseJob: "failure" }).deployed, false);
  assert.equal(decide({ ...ok, releaseJob: "cancelled" }).deployed, false);
});

test("the public health must show exactly the released build", () => {
  assert.equal(decide({ ...ok, healthSha: T }).reason, "HEALTH_SHA_MISMATCH");
  for (const healthSha of ["", undefined, null, "abc", "A".repeat(40)]) assert.equal(decide({ ...ok, healthSha }).reason, "HEALTH_SHA_MISSING", String(healthSha));
});

test("the controller receipt must say DEPLOYED; other outcomes and unknown words fail", () => {
  for (const outcome of ["ROLLED_BACK", "STOPPED_SAFE", "REFUSED", "STOPPED_UNCONFIRMED"]) {
    const v = decide({ ...ok, controllerOutcome: outcome });
    assert.deepEqual([v.deployed, v.result], [false, "FAILED"], outcome);
  }
  assert.equal(decide({ ...ok, controllerOutcome: "SUPERSEDED" }).result, "SUPERSEDED");
  assert.equal(decide({ ...ok, controllerOutcome: "DONE" }).reason, "CONTROLLER_OUTCOME_UNKNOWN");
});

test("a malformed or missing source sha, or missing input, never deploys", () => {
  for (const sourceSha of [undefined, "", "xyz", "A".repeat(40)]) assert.equal(decide({ ...ok, sourceSha }).deployed, false, String(sourceSha));
  assert.equal(decide(undefined).deployed, false);
  assert.equal(decide(null).deployed, false);
});

test("exhaustive combinations of controller facts deploy only when every fact agrees", () => {
  let deployed = 0;
  for (const backupJob of ["success", "failure"]) for (const releaseJob of ["success", "failure", "skipped"]) for (const deploymentResult of ["DEPLOYED", "FAILED", "SKIPPED_MAIN_MOVED", undefined]) for (const healthSha of [S, T, undefined]) for (const controllerOutcome of [undefined, "DEPLOYED", "ROLLED_BACK"]) {
    const result = decide({
      sourceSha: S, backupJob, releaseJob, deploymentResult, healthSha, healthOk: "true", activation: "controller",
      ...(controllerOutcome !== undefined ? { controllerOutcome, controllerActiveSha: S, controllerRuntimeOk: "true" } : {}),
    });
    if (result.deployed) {
      deployed += 1;
      assert.deepEqual([backupJob, releaseJob, deploymentResult, healthSha, controllerOutcome], ["success", "success", "DEPLOYED", S, "DEPLOYED"]);
    }
  }
  assert.equal(deployed, 1);
});

test("command-line text names the result and states NOT DEPLOYED for every non-deployment", () => {
  const good = main({
    SOURCE_SHA: S, BACKUP_JOB: "success", RELEASE_JOB: "success", DEPLOYMENT_RESULT: "DEPLOYED",
    HEALTH_SHA: S, HEALTH_OK: "true", ACTIVATION: "controller", CONTROLLER_OUTCOME: "DEPLOYED",
    CONTROLLER_ACTIVE_SHA: S, CONTROLLER_RUNTIME_OK: "true",
  });
  assert.equal(good.v.deployed, true);
  assert.match(good.text, /^deploymentResult=DEPLOYED$/m);
  assert.doesNotMatch(good.text, /NOT DEPLOYED/);
  const moved = main({ SOURCE_SHA: S, BACKUP_JOB: "success", RELEASE_JOB: "success", DEPLOYMENT_RESULT: "SKIPPED_MAIN_MOVED", HEALTH_SHA: "" });
  assert.match(moved.text, /NOT DEPLOYED: SUPERSEDED \(PROTECTED_MAIN_MOVED\)/);
  const missingActivation = main({ SOURCE_SHA: S, BACKUP_JOB: "success", RELEASE_JOB: "success", DEPLOYMENT_RESULT: "DEPLOYED", HEALTH_SHA: S, HEALTH_OK: "true" });
  assert.match(missingActivation.text, /NOT DEPLOYED: FAILED \(ACTIVATION_MISSING\)/);
});

test("stage_only is reported as STAGED_ONLY: never a deployment, and the run does not fail", () => {
  const result = decide({ ...ok, deploymentResult: "STAGED_ONLY", healthSha: T });
  assert.deepEqual([result.deployed, result.result], [false, "STAGED_ONLY"]);
  assert.match(main({ SOURCE_SHA: S, BACKUP_JOB: "success", RELEASE_JOB: "success", DEPLOYMENT_RESULT: "STAGED_ONLY", HEALTH_SHA: "" }).text, /NOT DEPLOYED: STAGED_ONLY/);
  assert.equal(decide({ ...ok, deploymentResult: "STAGED_ONLY", releaseJob: "failure" }).result, "FAILED");
});

test("controller mode needs an outcome, matching active build, and runtime verification", () => {
  for (const [overrides, reason] of [
    [{ controllerOutcome: undefined }, "CONTROLLER_OUTCOME_MISSING"],
    [{ controllerOutcome: "" }, "CONTROLLER_OUTCOME_MISSING"],
    [{ controllerActiveSha: undefined }, "CONTROLLER_ACTIVE_SHA_MISSING"],
    [{ controllerActiveSha: T }, "CONTROLLER_ACTIVE_SHA_MISMATCH"],
    [{ controllerRuntimeOk: "false" }, "CONTROLLER_RUNTIME_NOT_OK"],
    [{ controllerRuntimeOk: undefined }, "CONTROLLER_RUNTIME_NOT_OK"],
  ]) {
    assert.equal(decide({ ...ok, ...overrides }).reason, reason, JSON.stringify(overrides));
  }
});

test("the public health must say ok:true as well as show the build", () => {
  for (const healthOk of ["false", "", undefined, null, "yes"]) assert.equal(decide({ ...ok, healthOk }).reason, "HEALTH_NOT_OK", String(healthOk));
});
