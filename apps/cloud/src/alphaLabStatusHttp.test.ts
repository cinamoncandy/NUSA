import assert from "node:assert/strict";
import test from "node:test";
import { handleAlphaLabStatusHttp } from "./alphaLabStatusHttp";

const tokenVerifier = Object.freeze({
  verify: (token: string) => token === "owner-read"
    ? Object.freeze({ userId: "owner", scopes: Object.freeze(["dashboard:read"]) })
    : undefined,
});
const snapshot = Object.freeze({ schemaVersion: 1, hypotheses: Object.freeze([]) });

test("Alpha Lab status requires an authenticated GET dashboard read", () => {
  const loadSnapshot = () => snapshot;
  assert.equal(handleAlphaLabStatusHttp({ method: "GET", headers: {} }, { tokenVerifier, loadSnapshot }).status, 401);
  assert.equal(handleAlphaLabStatusHttp({ method: "POST", headers: { authorization: "Bearer owner-read" } }, { tokenVerifier, loadSnapshot }).status, 405);
});

test("returns only the validated status projection", () => {
  const response = handleAlphaLabStatusHttp(
    { method: "GET", headers: { authorization: "Bearer owner-read" } },
    { tokenVerifier, loadSnapshot: () => snapshot },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), snapshot);
  assert.equal(response.headers["cache-control"], "no-store, max-age=0");
});

test("corrupt registry projections fail closed instead of looking empty or successful", () => {
  const response = handleAlphaLabStatusHttp(
    { method: "GET", headers: { authorization: "Bearer owner-read" } },
    { tokenVerifier, loadSnapshot: () => { throw new Error("REGISTRY_ROW_HASH_MISMATCH"); } },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "ALPHA_LAB_STATUS_UNAVAILABLE" });
});

test("rejects a source that tries to add measurements to the phone payload", () => {
  const response = handleAlphaLabStatusHttp(
    { method: "GET", headers: { authorization: "Bearer owner-read" } },
    { tokenVerifier, loadSnapshot: () => ({ ...snapshot, returns: 0.5 }) },
  );
  assert.equal(response.status, 503);
});
