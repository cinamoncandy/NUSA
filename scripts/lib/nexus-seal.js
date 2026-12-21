"use strict";

/** The one place NEXUS seals state: SHA-256 over canonical JSON (sorted keys). Run records, budget ledgers and loop states all use it. */

const crypto = require("node:crypto");

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

/** Checksum of everything except the `checksum` field itself. */
function checksumOf(record) {
  const { checksum: _ignored, ...rest } = record;
  return sha256(canonical(rest));
}

module.exports = { canonical, sha256, checksumOf };
