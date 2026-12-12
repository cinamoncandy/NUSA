import assert from "node:assert/strict";
import test from "node:test";
import { validateAlphaLabStatusSnapshot } from "./alphaLabStatus";

const valid = () => ({ schemaVersion: 1, hypotheses: [{ id: "h-1", shortNameKo: "단기 반전", state: "REGISTERED", nextLookDate: "2026-12-01", lastVerdictCode: null }] });

test("accepts the exact display-only Alpha Lab projection", () => {
  const snapshot = validateAlphaLabStatusSnapshot(valid());
  assert.equal(snapshot.hypotheses[0]?.nextLookDate, "2026-12-01");
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.hypotheses[0]), true);
});

test("rejects performance, numeric, authority, and other extra fields", () => {
  for (const extra of [{ returns: 0.2 }, { alpha: 0.05 }, { liveAuthority: "NONE" }, { price: 100 }]) {
    assert.throws(() => validateAlphaLabStatusSnapshot({ ...valid(), ...extra }));
  }
  assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...valid().hypotheses[0], return: 0.1 }] }));
});

test("rejects duplicate identities, unsupported states, verdicts, and invalid dates", () => {
  const entry = valid().hypotheses[0];
  assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [entry, entry] }));
  assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...entry, state: "UNKNOWN" }] }));
  assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...entry, lastVerdictCode: "MAYBE" }] }));
  assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...entry, nextLookDate: "2026-02-30" }] }));
  assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...entry, state: "OPEN_WITH_VERDICTS" }] }));
  assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...entry, state: "CLAIMED_PASS", lastVerdictCode: "CLAIMED_FAIL", nextLookDate: null }] }));
});

test("every recorded outcome is a CLAIMED_ claim: bare PASS/FAIL codes are refused, claims are accepted", () => {
  const entry = valid().hypotheses[0];
  for (const code of ["PASS", "FAIL", "FAIL_EARLY", "NOT_INFORMATIVE", "NO_INFORMATION_YET"]) {
    assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...entry, state: "OPEN_WITH_VERDICTS", lastVerdictCode: code }] }));
  }
  for (const state of ["PASS", "FAIL", "FAIL_EARLY"]) {
    assert.throws(() => validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...entry, state, lastVerdictCode: state, nextLookDate: null }] }));
  }
  const claimed = validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ ...entry, state: "CLAIMED_PASS", lastVerdictCode: "CLAIMED_PASS", nextLookDate: null }, { ...entry, id: "h-2", state: "OPEN_WITH_VERDICTS", lastVerdictCode: "CLAIMED_NO_INFORMATION_YET" }] });
  assert.equal(claimed.hypotheses[0]?.state, "CLAIMED_PASS");
  assert.equal(claimed.hypotheses[1]?.lastVerdictCode, "CLAIMED_NO_INFORMATION_YET");
});
