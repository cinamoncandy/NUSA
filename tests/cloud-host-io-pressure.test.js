"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parsePsiSomeTotalMs, createHostIoPressureReader, PSI_IO_PATH } = require("../dist/apps/cloud/src/hostIoPressure.js");

const SAMPLE = "some avg10=0.14 avg60=0.03 avg300=0.14 total=135663224361\nfull avg10=0.14 avg60=0.03 avg300=0.14 total=134278352620\n";

test("the some-line total is read in whole milliseconds (the kernel reports microseconds)", () => {
  assert.equal(parsePsiSomeTotalMs(SAMPLE), 135_663_224);
  assert.equal(parsePsiSomeTotalMs("some avg10=0.00 avg60=0.00 avg300=0.00 total=1999\nfull total=5\n"), 1);
});

test("anything that is not a some-line with a total gives null, never a guess", () => {
  for (const text of ["", "full avg10=0.1 total=5", "some avg10=0.1 avg60=0 avg300=0", "some total=abc", "some total=99999999999999999999"]) assert.equal(parsePsiSomeTotalMs(text), null, text);
});

test("the reader reads the one kernel path and returns null when it is missing or unreadable", () => {
  const seen = [];
  assert.equal(createHostIoPressureReader((p) => { seen.push(p); return SAMPLE; })(), 135_663_224);
  assert.deepEqual(seen, [PSI_IO_PATH]);
  assert.equal(createHostIoPressureReader(() => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); })(), null);
});
