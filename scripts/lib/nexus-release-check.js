"use strict";

/**
 * NEXUS P0 helper: judge the SOURCE_SHA a host release run actually received (read from the Build job log),
 * against the SHA the owner was told to use. Pure functions, no I/O, no authority: it only reports.
 */

const FULL_SHA = /^[0-9a-f]{40}$/;
const ENV_LINE = /^\S*\s*SOURCE_SHA:\s*(\S+)\s*$/m;

/** The value of the `SOURCE_SHA:` env line in a job log, or null when it is absent. */
function extractSourceSha(logText) {
  const match = ENV_LINE.exec(String(logText ?? ""));
  return match === null ? null : match[1];
}

/** First index (0-based) where two strings differ, or -1 when equal. */
function firstDifference(expected, actual) {
  const length = Math.max(expected.length, actual.length);
  for (let i = 0; i < length; i += 1) if (expected[i] !== actual[i]) return i;
  return -1;
}

/** Verdict for one run. MATCH only when the received value is a full SHA equal to the expected one. */
function judgeSource(expected, logText) {
  if (!FULL_SHA.test(String(expected ?? ""))) return { verdict: "EXPECTED_INVALID", expected: String(expected ?? "") };
  const actual = extractSourceSha(logText);
  if (actual === null) return { verdict: "SOURCE_NOT_IN_LOG", expected };
  if (actual === expected) return { verdict: "MATCH", expected, actual };
  const index = firstDifference(expected, actual);
  return {
    verdict: "MISMATCH",
    expected,
    actual,
    firstDifferenceIndex: index,
    actualLength: actual.length,
    fullShaFormat: FULL_SHA.test(actual)
  };
}

module.exports = { extractSourceSha, firstDifference, judgeSource, FULL_SHA };
