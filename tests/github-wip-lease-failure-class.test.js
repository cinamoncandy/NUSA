"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const lease = require("../scripts/lib/github-wip-lease.js");
const { CLASSES, classifyStateReadFailure } = require("../scripts/lib/github-wip-lease-failure-class.js");

const KEY = Buffer.alloc(32, 0x11).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 0x22).toString("base64");
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const GOOD = lease.serializeEncryptedState(lease.emptyState(), KEY);
const flipCiphertext = (text) => { const envelope = JSON.parse(text); const bytes = Buffer.from(envelope.ciphertext, "base64"); bytes[0] ^= 1; envelope.ciphertext = bytes.toString("base64"); return `${JSON.stringify(envelope)}\n`; };
const flipTag = (text) => { const envelope = JSON.parse(text); const bytes = Buffer.from(envelope.tag, "base64"); bytes[0] ^= 1; envelope.tag = bytes.toString("base64"); return `${JSON.stringify(envelope)}\n`; };

const codeOf = (work) => { try { work(); return "OK"; } catch (error) { return error.code ?? error.message; } };

test("the existing library merges causes: the state path cannot tell a damaged envelope from a wrong key, and the request path (decryptJson) reports every cause alike", () => {
  // state path (what the concordance probe uses): a key problem is distinct, but a damaged envelope, a wrong key and an altered ciphertext are one code
  assert.equal(codeOf(() => lease.parseEncryptedState(GOOD, NOW, undefined)), "ENCRYPTION_KEY_INVALID");
  const merged = [[GOOD, OTHER_KEY], [flipCiphertext(GOOD), KEY], [GOOD.slice(0, 50), KEY]].map(([text, key]) => codeOf(() => lease.parseEncryptedState(text, NOW, key)));
  assert.deepEqual([...new Set(merged)], ["ENCRYPTED_PAYLOAD_INVALID"]);
  // the probe then reports all of it as STATE_UNREADABLE. Request path: even a missing key is ENCRYPTED_PAYLOAD_INVALID.
  const request = lease.encryptJson({ a: 1 }, KEY, "request");
  for (const key of [OTHER_KEY, undefined, `${KEY}\n`, KEY.slice(0, 40)]) assert.equal(codeOf(() => lease.decryptJson(request, key, "request")), "ENCRYPTED_PAYLOAD_INVALID");
});

test("key and state in concordance read as READABLE", () => {
  assert.equal(classifyStateReadFailure(GOOD, KEY, NOW), "READABLE");
});

test("a missing, padded, short or non-canonical key is KEY_FORMAT_INVALID whatever the state is", () => {
  for (const bad of [undefined, "", `${KEY}\n`, ` ${KEY}`, KEY.slice(0, 40), "not a key", Buffer.alloc(31, 1).toString("base64"), KEY.replace(/=$/, "")]) {
    assert.equal(classifyStateReadFailure(GOOD, bad, NOW), "KEY_FORMAT_INVALID", String(bad));
  }
});

test("a damaged or foreign envelope is ENVELOPE_STRUCTURE_INVALID whatever the key is", () => {
  for (const damaged of ["", "not json", GOOD.slice(0, 40), GOOD.replace('"schemaVersion":1', '"schemaVersion":2'), GOOD.replace("AES-256-GCM", "AES-128-GCM"), GOOD.replace('"purpose":"state"', '"purpose":"request"'), `${GOOD}${GOOD}`, undefined]) {
    assert.equal(classifyStateReadFailure(damaged, KEY, NOW), "ENVELOPE_STRUCTURE_INVALID", String(damaged).slice(0, 30));
    assert.equal(classifyStateReadFailure(damaged, undefined, NOW), "ENVELOPE_STRUCTURE_INVALID", "key problems never mask a damaged envelope");
  }
});

test("a well-formed key that is not the key of the state, and an altered ciphertext or tag, are both AUTH_FAILED (not separable without a key check value)", () => {
  assert.equal(classifyStateReadFailure(GOOD, OTHER_KEY, NOW), "AUTH_FAILED");
  assert.equal(classifyStateReadFailure(flipCiphertext(GOOD), KEY, NOW), "AUTH_FAILED");
  assert.equal(classifyStateReadFailure(flipTag(GOOD), KEY, NOW), "AUTH_FAILED");
});

test("a state that decrypts but is not acceptable proves the key is right: PLAINTEXT_INVALID", () => {
  const bad = lease.encryptJson({ schemaVersion: 999, nonsense: true }, KEY, "state");
  assert.equal(classifyStateReadFailure(bad, KEY, NOW), "PLAINTEXT_INVALID");
});

test("the result is always one of the closed labels and never contains key, ciphertext or plaintext", () => {
  const seen = new Set();
  for (const [text, key] of [[GOOD, KEY], [GOOD, OTHER_KEY], [GOOD, undefined], [GOOD.slice(0, 20), KEY], [lease.encryptJson({ x: 1 }, KEY, "state"), KEY]]) {
    const label = classifyStateReadFailure(text, key, NOW);
    assert.ok(CLASSES.includes(label));
    assert.ok(![KEY, OTHER_KEY, JSON.parse(GOOD).ciphertext, JSON.parse(GOOD).tag].some((secret) => label.includes(secret)));
    seen.add(label);
  }
  assert.equal(seen.size >= 4, true);
});

test("the classifier is pure: it reads no file, network or environment", () => {
  const source = require("node:fs").readFileSync(require.resolve("../scripts/lib/github-wip-lease-failure-class.js"), "utf8");
  assert.doesNotMatch(source, /process\.env|require\("node:(fs|http|https|child_process|net)"\)|fetch\(|console\.|process\.stdout/);
  assert.equal(typeof createHash, "function");
});
