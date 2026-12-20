"use strict";

/**
 * NEXUS Context Compiler (pure). Builds the smallest useful context for one work order: the work order's own fields first, then only the
 * files in its scope, smallest first, until a token budget is used. Everything left out is listed with a reason and a size, so nothing is
 * silently dropped and the reader knows what to read by range instead. Token counts are ESTIMATES (characters / 4), labelled as such.
 */

const crypto = require("node:crypto");

const CHARS_PER_TOKEN = 4;
const DEFAULT_BUDGET_TOKENS = 8000;
const MAX_FILE_TOKENS = 3000;
const HEADER_FIELDS = ["id", "title", "owner_request", "change", "acceptance", "approval_state", "limits_of_the_claim", "safety"];

const estimateTokens = (text) => Math.ceil(text.length / CHARS_PER_TOKEN);
const digestOf = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
const looksBinary = (text) => text.includes("\u0000");

/**
 * workOrder: parsed WO object. readFile(path) -> string | null (null = missing). Returns { budgetTokens, usedTokensEstimate, header, included, excluded }.
 * Never throws on a missing or odd file: the file is reported as excluded.
 */
function compile({ workOrder, readFile, budgetTokens = DEFAULT_BUDGET_TOKENS }) {
  if (!Number.isInteger(budgetTokens) || budgetTokens < 200 || budgetTokens > 200_000) throw Object.assign(new Error("BUDGET_INVALID"), { code: "BUDGET_INVALID" });
  const scope = Array.isArray(workOrder?.scope) ? workOrder.scope.filter((s) => typeof s === "string") : [];
  if (scope.length === 0) throw Object.assign(new Error("WORK_ORDER_SCOPE_MISSING"), { code: "WORK_ORDER_SCOPE_MISSING" });

  const header = {};
  for (const key of HEADER_FIELDS) if (typeof workOrder[key] === "string") header[key] = workOrder[key];
  let used = estimateTokens(JSON.stringify(header));

  const candidates = []; const excluded = []; const seenDigests = new Map();
  for (const file of [...new Set(scope)]) {
    const text = readFile(file);
    if (text === null) { excluded.push({ file, reason: "NEW_OR_MISSING" }); continue; }
    if (looksBinary(text)) { excluded.push({ file, reason: "BINARY" }); continue; }
    const digest = digestOf(text);
    if (seenDigests.has(digest)) { excluded.push({ file, reason: "DUPLICATE_OF", of: seenDigests.get(digest) }); continue; }
    seenDigests.set(digest, file);
    candidates.push({ file, tokens: estimateTokens(text), digest, text });
  }

  const scopeTokensEstimate = candidates.reduce((sum, c) => sum + c.tokens, 0);
  const included = [];
  for (const c of candidates.sort((a, b) => a.tokens - b.tokens || a.file.localeCompare(b.file))) {
    if (c.tokens > MAX_FILE_TOKENS) { excluded.push({ file: c.file, reason: "TOO_LARGE_READ_BY_RANGE", tokensEstimate: c.tokens }); continue; }
    if (used + c.tokens > budgetTokens) { excluded.push({ file: c.file, reason: "OVER_BUDGET", tokensEstimate: c.tokens }); continue; }
    used += c.tokens;
    included.push({ file: c.file, tokensEstimate: c.tokens, digest: c.digest, text: c.text });
  }
  return { budgetTokens, scopeTokensEstimate, usedTokensEstimate: used, tokenCountIs: "ESTIMATE_CHARS_DIV_4", header, included, excluded: excluded.sort((a, b) => a.file.localeCompare(b.file)) };
}

/** Plain-text bundle for pasting into a prompt. Only included files carry text. */
function render(result) {
  const lines = ["# NEXUS context", `budget ${result.budgetTokens} tokens (estimate), used ${result.usedTokensEstimate}`, ""];
  for (const [k, v] of Object.entries(result.header)) lines.push(`${k}: ${v}`);
  for (const f of result.included) lines.push("", `--- ${f.file} (${f.tokensEstimate} tok, ${f.digest}) ---`, f.text);
  if (result.excluded.length > 0) { lines.push("", "--- not inlined ---"); for (const e of result.excluded) lines.push(`${e.file}: ${e.reason}${e.tokensEstimate ? ` (~${e.tokensEstimate} tok)` : ""}`); }
  return lines.join("\n");
}

module.exports = { compile, render, estimateTokens, DEFAULT_BUDGET_TOKENS, MAX_FILE_TOKENS };
