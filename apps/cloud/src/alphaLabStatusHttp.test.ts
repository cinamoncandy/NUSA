import assert from "node:assert/strict";
import test from "node:test";
import type { AlphaLabStatusSnapshotV2 } from "../../../packages/contracts/src/alphaLabStatusV2";
import { ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV } from "./alphaLabStatusV2Source";
import { alphaLabStatusSchemaValuesFromUrl, handleAlphaLabStatusHttp } from "./alphaLabStatusHttp";

const tokenVerifier = Object.freeze({
  verify: (token: string) => token === "owner-read"
    ? Object.freeze({ userId: "owner", scopes: Object.freeze(["dashboard:read"]) })
    : undefined,
});
const snapshot = Object.freeze({ schemaVersion: 1, hypotheses: Object.freeze([]) });

test("Alpha Lab status requires an authenticated GET dashboard read", () => {
  const loadSnapshot = () => snapshot;
  const missing = handleAlphaLabStatusHttp({ method: "GET", headers: {} }, { tokenVerifier, loadSnapshot });
  const wrongMethod = handleAlphaLabStatusHttp({ method: "POST", headers: { authorization: "Bearer owner-read" } }, { tokenVerifier, loadSnapshot });
  return Promise.all([missing, wrongMethod]).then(([unauthenticated, method]) => {
    assert.equal(unauthenticated.status, 401);
    assert.equal(method.status, 405);
  });
});

test("the no-schema v1 response keeps its existing serialized shape", async () => {
  const response = await handleAlphaLabStatusHttp(
    { method: "GET", headers: { authorization: "Bearer owner-read" } },
    { tokenVerifier, loadSnapshot: () => snapshot },
  );
  assert.equal(response.status, 200);
  assert.equal(response.body, JSON.stringify(snapshot));
  assert.deepEqual(JSON.parse(response.body), snapshot);
  assert.equal(response.headers["cache-control"], "no-store, max-age=0");
});

test("corrupt registry projections fail closed instead of looking empty or successful", async () => {
  const response = await handleAlphaLabStatusHttp(
    { method: "GET", headers: { authorization: "Bearer owner-read" } },
    { tokenVerifier, loadSnapshot: () => { throw new Error("REGISTRY_ROW_HASH_MISMATCH"); } },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "ALPHA_LAB_STATUS_UNAVAILABLE" });
});

test("rejects a source that tries to add measurements to the phone payload", async () => {
  const response = await handleAlphaLabStatusHttp(
    { method: "GET", headers: { authorization: "Bearer owner-read" } },
    { tokenVerifier, loadSnapshot: () => ({ ...snapshot, returns: 0.5 }) },
  );
  assert.equal(response.status, 503);
});

const snapshotV2: AlphaLabStatusSnapshotV2 = Object.freeze({
  schemaVersion: 2,
  hypotheses: Object.freeze([Object.freeze({
    id: "cohort1-momentum-5d",
    shortNameKo: "5일 모멘텀",
    research: Object.freeze({ state: "REGISTERED", nextLookDate: "2026-12-25", lastVerdictCode: null }),
    recording: Object.freeze({ status: "RECORDING", lastGoodObservationDay: "2026-12-24", okDays: 19, noDataDays: 0, interruption: null }),
    evaluation: Object.freeze({ points: Object.freeze([Object.freeze({
      pointIndex: 1, evaluationDay: "2026-12-25", minimumOkDays: 20, windowFromDay: "2026-12-06", lowSample: true, status: "NOT_DUE",
    })]) }),
    review: null,
  })]),
});

test("schema=2 serves the validated published snapshot without exposing it to v1 callers", async () => {
  let v1Loads = 0;
  let v2Loads = 0;
  const deps = {
    tokenVerifier,
    loadSnapshot: () => { v1Loads += 1; return snapshot; },
    loadSnapshotV2: async () => { v2Loads += 1; return snapshotV2; },
  };
  const v1 = await handleAlphaLabStatusHttp({ method: "GET", headers: { authorization: "Bearer owner-read" } }, deps);
  const v2 = await handleAlphaLabStatusHttp({ method: "GET", headers: { authorization: "Bearer owner-read" } }, deps, ["2"]);
  assert.equal(v1.body, JSON.stringify(snapshot));
  assert.equal(v2.status, 200);
  assert.equal(v2.body, JSON.stringify(snapshotV2));
  assert.equal(v1Loads, 1);
  assert.equal(v2Loads, 1);
});

test("schema=2 rejects invalid or unavailable published snapshots without a partial body", async () => {
  const unavailable = await handleAlphaLabStatusHttp(
    { method: "GET", headers: { authorization: "Bearer owner-read" } },
    { tokenVerifier, loadSnapshot: () => snapshot, loadSnapshotV2: () => { throw new Error("SOURCE_UNAVAILABLE"); } },
    ["2"],
  );
  const invalid = await handleAlphaLabStatusHttp(
    { method: "GET", headers: { authorization: "Bearer owner-read" } },
    { tokenVerifier, loadSnapshot: () => snapshot, loadSnapshotV2: () => ({ ...snapshotV2, extra: true }) },
    ["2"],
  );
  for (const response of [unavailable, invalid]) {
    assert.equal(response.status, 503);
    assert.deepEqual(JSON.parse(response.body), { error: "ALPHA_LAB_STATUS_UNAVAILABLE" });
  }
});

test("the route's default publisher source stays disabled and returns only the fixed unavailable response", async () => {
  const prior = process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV];
  delete process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV];
  try {
    const response = await handleAlphaLabStatusHttp(
      { method: "GET", headers: { authorization: "Bearer owner-read" } },
      { tokenVerifier, loadSnapshot: () => snapshot },
      ["2"],
    );
    assert.equal(response.status, 503);
    assert.deepEqual(JSON.parse(response.body), { error: "ALPHA_LAB_STATUS_UNAVAILABLE" });
  } finally {
    if (prior === undefined) delete process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV];
    else process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV] = prior;
  }
});

test("unsupported or repeated schema values are rejected after the same GET/auth gate", async () => {
  const deps = { tokenVerifier, loadSnapshot: () => snapshot, loadSnapshotV2: () => snapshotV2 };
  const unsupported = await handleAlphaLabStatusHttp({ method: "GET", headers: { authorization: "Bearer owner-read" } }, deps, ["1"]);
  const repeated = await handleAlphaLabStatusHttp({ method: "GET", headers: { authorization: "Bearer owner-read" } }, deps, ["2", "2"]);
  const unauthenticated = await handleAlphaLabStatusHttp({ method: "GET", headers: {} }, deps, ["bogus"]);
  const wrongMethod = await handleAlphaLabStatusHttp({ method: "POST", headers: { authorization: "Bearer owner-read" } }, deps, ["2"]);
  assert.equal(unsupported.status, 400);
  assert.equal(repeated.status, 400);
  assert.equal(unauthenticated.status, 401);
  assert.equal(wrongMethod.status, 405);
});

test("route selector parsing distinguishes omitted, supported, empty, and repeated schema parameters", () => {
  assert.deepEqual(alphaLabStatusSchemaValuesFromUrl("/api/alpha-lab/status"), []);
  assert.deepEqual(alphaLabStatusSchemaValuesFromUrl("/api/alpha-lab/status?schema=2"), ["2"]);
  assert.deepEqual(alphaLabStatusSchemaValuesFromUrl("/api/alpha-lab/status?schema="), [""]);
  assert.deepEqual(alphaLabStatusSchemaValuesFromUrl("/api/alpha-lab/status?schema=2&schema=2"), ["2", "2"]);
});
