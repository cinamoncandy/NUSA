"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const ring = fs.readFileSync("apps/mobile/src/lockRing.tsx", "utf8").replace(/\r\n/g, "\n");

test("the lock ring turns only when the OS allows motion and reads no data", () => {
  assert.match(ring, /if \(reducedMotion !== false\) return undefined;/);
  assert.match(ring, /useNativeDriver: true/);
  assert.doesNotMatch(ring, /snapshot|health|authority|liveAuthority/i);
});
