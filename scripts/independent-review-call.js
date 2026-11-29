#!/usr/bin/env node
"use strict";
/**
 * One model API completion call for the automatic independent review. No tools, no files, no streaming, nothing stored.
 * The API key is read from the environment of THIS process only and goes only into the Authorization header; it is never in the prompt, never printed,
 * and an error message never contains it. The model name comes from a repository variable and is validated.
 *
 *   NUSA_REVIEW_API_KEY=... NUSA_REVIEW_MODEL=... node scripts/independent-review-call.js <prompt-file> <out-file>
 * exit 0: out-file holds the model's text. exit 3: out-file empty and one fixed reason code printed (configuration/network/HTTP codes or a NO_TEXT_* response-shape/status code).
 */
const fs = require("node:fs");

const ENDPOINT = "https://api.openai.com/v1/responses";
const MAX_PROMPT_BYTES = 400000;
const MAX_OUTPUT_TOKENS = 4000;
const TIMEOUT_MS = 300000;

function extractText(body) {
  if (body === null || typeof body !== "object") return "";
  const parts = [];
  for (const item of Array.isArray(body.output) ? body.output : []) {
    if (item === null || typeof item !== "object" || item.type !== "message") continue;
    for (const content of Array.isArray(item.content) ? item.content : []) {
      if (content !== null && typeof content === "object" && content.type === "output_text" && typeof content.text === "string") parts.push(content.text);
    }
  }
  return parts.join("\n");
}

// Diagnostics are deliberately reduced to fixed codes. Never print or persist the raw provider
// response: it can contain user input, model output, or provider-specific error details.
function emptyTextReason(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return "NO_TEXT_BAD_RESPONSE";
  if (typeof body.status !== "string") return "NO_TEXT_MISSING_STATUS";
  if (body.status === "incomplete") {
    if (body.incomplete_details?.reason === "max_output_tokens") return "NO_TEXT_MAX_OUTPUT_TOKENS";
    if (body.incomplete_details?.reason === "content_filter") return "NO_TEXT_CONTENT_FILTER";
    return "NO_TEXT_INCOMPLETE";
  }
  if (body.status === "failed") return "NO_TEXT_RESPONSE_FAILED";
  if (body.status !== "completed") return "NO_TEXT_UNEXPECTED_STATUS";

  const output = Array.isArray(body.output) ? body.output : [];
  const messages = output.filter((item) => item !== null && typeof item === "object" && item.type === "message");
  const content = messages.flatMap((item) => Array.isArray(item.content) ? item.content : []);
  if (content.some((item) => item !== null && typeof item === "object" && item.type === "refusal")) return "NO_TEXT_REFUSAL";
  if (output.length === 0) return "NO_TEXT_EMPTY_OUTPUT";
  if (messages.length === 0) return "NO_TEXT_NO_MESSAGE";
  return "NO_TEXT_NO_OUTPUT_TEXT";
}

async function callReview({ apiKey, model, prompt, fetchImpl = globalThis.fetch }) {
  if (typeof apiKey !== "string" || apiKey.trim() === "") return { ok: false, reason: "NO_API_KEY" };
  if (typeof model !== "string" || model.trim() === "") return { ok: false, reason: "NO_MODEL" };
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(model)) return { ok: false, reason: "BAD_MODEL" };
  if (Buffer.byteLength(prompt, "utf8") > MAX_PROMPT_BYTES) return { ok: false, reason: "PROMPT_TOO_LARGE" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response;
  const requestBody = { model, input: prompt, max_output_tokens: MAX_OUTPUT_TOKENS, store: false };
  // gpt-6-luna is the configured low-cost reviewer. Its default is medium reasoning, which
  // consumes the same output-token budget as visible text; none keeps this bounded review cheap
  // and leaves the token budget for the required verdict and findings.
  if (model === "gpt-6-luna") requestBody.reasoning = { effort: "none" };
  try {
    // No `tools`, no `tool_choice`, no `previous_response_id`, no `stream`. `store: false` ASKS the provider not to store the response; it does not guarantee that
    // no processing, log or retention path exists on the provider's side. The prompt carries only the public diff of a public repository, and the provider's data
    // policy applies to it.
    response = await fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
  } catch {
    return { ok: false, reason: "NETWORK" };
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) return { ok: false, reason: `HTTP_${Number.isInteger(response.status) ? response.status : "UNKNOWN"}` };
  let body;
  try { body = await response.json(); } catch { return { ok: false, reason: "NO_TEXT_INVALID_JSON" }; }
  if (body === null || typeof body !== "object" || body.status !== "completed") {
    return { ok: false, reason: emptyTextReason(body) };
  }
  const text = extractText(body);
  return text.trim() === "" ? { ok: false, reason: emptyTextReason(body) } : { ok: true, text };
}

module.exports = { callReview, extractText, emptyTextReason, ENDPOINT, MAX_PROMPT_BYTES, MAX_OUTPUT_TOKENS };

if (require.main === module) {
  (async () => {
    const [promptFile, outFile] = process.argv.slice(2);
    let prompt = "";
    try { prompt = fs.readFileSync(promptFile, "utf8"); } catch { prompt = ""; }
    fs.writeFileSync(outFile, "");
    const result = await callReview({ apiKey: process.env.NUSA_REVIEW_API_KEY, model: process.env.NUSA_REVIEW_MODEL, prompt });
    if (!result.ok) { process.stdout.write(`${result.reason}\n`); process.exit(3); }
    fs.writeFileSync(outFile, result.text);
  })();
}
