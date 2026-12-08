"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const { runWalkForwardRequest } = require("./walk-forward-runner.js");
const { verifyWalkForwardResult } = require("./walk-forward-verifier.js");
const { GAUNTLET_RESOURCE_LIMITS } = require("./walk-forward-resource-budget.js");

function persistTrialRecord(payload) {
  const acknowledgement = new Int32Array(workerData.acknowledgementBuffer);
  Atomics.store(acknowledgement, 0, 0);
  parentPort.postMessage({ type: "trial-record", payload });
  const waitResult = Atomics.wait(acknowledgement, 0, 0, 30_000);
  if (waitResult === "timed-out" || Atomics.load(acknowledgement, 0) !== 1) {
    throw new Error("trial ledger persistence failed");
  }
}

try {
  const request = workerData.request;
  const result = runWalkForwardRequest(request, {
    repositoryRoot: workerData.repositoryRoot,
    resourceBudget: { ...GAUNTLET_RESOURCE_LIMITS, enforced: true },
    onTrialRecord: persistTrialRecord
  });
  const verification = result.status === "FAIL" && result.windows?.length === 0 && result.failureKind !== "CANDIDATE_TRIAL_FAILED"
    ? { status: "SKIPPED_REQUEST_INVALID", errors: [] }
    : verifyWalkForwardResult(request, result);
  const value = { result, verification };
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > GAUNTLET_RESOURCE_LIMITS.resultBytes) {
    parentPort.postMessage({ type: "resource-limit", limit: "RESULT_BYTES" });
  } else {
    parentPort.postMessage({ type: "result", value });
  }
} catch {
  parentPort.postMessage({ type: "failure", failureCode: "GAUNTLET_WORKER_FAILED" });
} finally {
  parentPort.close();
}
