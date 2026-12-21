"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { extractSourceSha, firstDifference, judgeSource } = require("../scripts/lib/nexus-release-check");

const GOOD = "30f189eb437a0af20e7857d57aaf00bf45435093";
const STALE = "1a8297119673c64c224048e672798627fe361b2e";
const log = (sha) => `2026-12-16T14:01:13.0872091Z [36;1m[ "$MAIN_SHA" = "$SOURCE_SHA" ] || exit 1[0m\n2026-12-16T14:01:13.0905092Z   SOURCE_SHA: ${sha}\n`;

test("reads the SOURCE_SHA env line, not the script lines that mention it", () => {
  assert.equal(extractSourceSha(log(GOOD)), GOOD);
  assert.equal(extractSourceSha("no env line here"), null);
  assert.equal(extractSourceSha(undefined), null);
});

test("MATCH only for an equal full SHA", () => {
  assert.equal(judgeSource(GOOD, log(GOOD)).verdict, "MATCH");
});

test("the 2026-12-16 stale paste is a MISMATCH that names where it differs", () => {
  const result = judgeSource(GOOD, log(STALE));
  assert.equal(result.verdict, "MISMATCH");
  assert.equal(result.actual, STALE);
  assert.equal(result.firstDifferenceIndex, 0);
  assert.equal(result.fullShaFormat, true);
});

test("a doubled or truncated value is a MISMATCH with a wrong length", () => {
  const doubled = judgeSource(GOOD, log(GOOD + GOOD));
  assert.equal(doubled.verdict, "MISMATCH");
  assert.equal(doubled.actualLength, 80);
  assert.equal(doubled.fullShaFormat, false);
  assert.equal(judgeSource(GOOD, log(GOOD.slice(0, 39))).verdict, "MISMATCH");
});

test("fails closed on a missing log value or an invalid expected SHA", () => {
  assert.equal(judgeSource(GOOD, "nothing").verdict, "SOURCE_NOT_IN_LOG");
  assert.equal(judgeSource("30f189eb", log(GOOD)).verdict, "EXPECTED_INVALID");
  assert.equal(judgeSource(GOOD.toUpperCase(), log(GOOD)).verdict, "EXPECTED_INVALID");
});

test("firstDifference", () => {
  assert.equal(firstDifference("abc", "abc"), -1);
  assert.equal(firstDifference("abc", "abd"), 2);
  assert.equal(firstDifference("abc", "ab"), 2);
});
