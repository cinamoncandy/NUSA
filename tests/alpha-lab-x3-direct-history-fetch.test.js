"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  collect,
  extractArrayElementSlices,
  MARKETS,
  MIN_REQUEST_DELAY_MS,
  requestDelayMs,
  SERIES,
  START_MS,
  END_MS
} = require("../scripts/alpha-lab/fetch-x3-direct-history.js");

function response(body, status = 200, headerEntries = {}) {
  const headersMap = new Map(Object.entries(headerEntries).map(([key, value]) => [key.toLowerCase(), value]));
  const bytes = Buffer.from(body, "utf8");
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headersMap.get(String(name).toLowerCase()) || null },
    arrayBuffer: async () => Uint8Array.from(bytes)
  };
}

function candle(market, openTimeMs) {
  return {
    market,
    candle_date_time_utc: new Date(openTimeMs).toISOString().slice(0, 19),
    opening_price: 100,
    high_price: 102,
    low_price: 99,
    trade_price: 101,
    candle_acc_trade_volume: 12
  };
}

function newOutputDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-x3-direct-collector-test-"));
  fs.rmdirSync(dir);
  return dir;
}

test("collector retains exact response bodies and per-page request/response metadata", async () => {
  const outDir = newOutputDir();
  const sleeps = [];
  const calls = [];
  const result = await collect({
    outDir,
    now: () => Date.parse("2026-12-14T00:00:00Z"),
    sleep: async (ms) => { sleeps.push(ms); },
    fetchImpl: async (requestUrl) => {
      const url = new URL(requestUrl);
      calls.push(requestUrl);
      const market = url.searchParams.get("market");
      const unit = Number(url.pathname.split("/").at(-1));
      const intervalMs = unit * 60_000;
      const to = Date.parse(url.searchParams.get("to"));
      let rows;
      if (calls.length === 1) {
        rows = Array.from({ length: 200 }, (_, i) => candle(market, to - (i + 1) * intervalMs));
      } else {
        rows = [candle(market, to - intervalMs)];
      }
      const body = JSON.stringify(rows);
      return response(body, 200, {
        "content-type": "application/json",
        "remaining-req": "group=candles; sec=4",
        date: "Mon, 14 Dec 2026 00:00:00 GMT"
      });
    }
  });

  assert.equal(result.manifest.status, "COLLECTION_COMPLETE_REQUIRES_PREREGISTRATION_REVIEW_BEFORE_EVALUATION");
  assert.equal(result.manifest.schemaVersion, 2);
  assert.equal(result.manifest.markets.length, 5);
  assert.equal(result.manifest.completedSeries.length, 10);
  assert.equal(calls.length, 11);
  assert.deepEqual(sleeps, [MIN_REQUEST_DELAY_MS]);
  assert.equal(result.manifest.completedSeries[0].returnedInScopeRows, 201);
  assert.equal(result.manifest.retainedSourceArtifactsDatasetSha256.length, 64);
  assert.equal(result.manifest.normalizedDatasetSha256.length, 64);

  const firstPage = result.manifest.completedSeries[0].pages[0];
  const rawPath = path.join(outDir, firstPage.rawResponseFile);
  const rawBytes = fs.readFileSync(rawPath);
  assert.equal(rawBytes.length, firstPage.retainedArtifactBytes);
  assert.equal(crypto.createHash("sha256").update(rawBytes).digest("hex"), firstPage.retainedArtifactSha256);
  assert.equal(firstPage.requestUrl, calls[0]);
  assert.equal(firstPage.responseStatus, 200);
  assert.equal(firstPage.responseHeaders["remaining-req"], "group=candles; sec=4");
  assert.equal(firstPage.responseRows, 200);
  assert.equal(firstPage.retainedInScopeRows, 200);
  assert.match(firstPage.responseBodyRepresentation, /NOT_TLS_WIRE_BYTES/);
  assert.equal(fs.existsSync(path.join(outDir, "manifest.json")), true);

  fs.rmSync(outDir, { recursive: true, force: true });
});

test("raw object slices remain exact when an enclosing response is boundary-filtered", () => {
  const raw = Buffer.from("[ {\"a\":\"x,]\"}, {\"b\":[1,2]} ]", "utf8");
  const slices = extractArrayElementSlices(raw);
  assert.deepEqual(slices.map((item) => item.toString("utf8")), ['{\"a\":\"x,]\"}', '{\"b\":[1,2]}']);
});

test("collector persists 429 response and an incomplete manifest, then stops without retry", async () => {
  const outDir = newOutputDir();
  let calls = 0;
  let sleeps = 0;
  await assert.rejects(
    collect({
      outDir,
      now: () => Date.parse("2026-12-14T00:00:00Z"),
      sleep: async () => { sleeps += 1; },
      fetchImpl: async () => {
        calls += 1;
        return response("{\"error\":\"rate limited\"}", 429, {
          "content-type": "application/json",
          "retry-after": "2",
          "remaining-req": "group=candles; sec=0"
        });
      }
    }),
    (error) => {
      assert.equal(error.code, "HTTP_ERROR_429");
      assert.equal(error.result.manifest.status, "COLLECTION_INCOMPLETE");
      assert.equal(error.result.manifest.failure.code, "HTTP_ERROR_429");
      assert.equal(error.result.manifest.partialSeries.pages[0].responseStatus, 429);
      assert.equal(error.result.manifest.partialSeries.pages[0].responseHeaders["retry-after"], "2");
      assert.equal(error.result.manifest.partialSeries.pages[0].retainedArtifactBytes, Buffer.byteLength("{\"error\":\"rate limited\"}"));
      assert.equal(error.result.manifestSha256.length, 64);
      return true;
    }
  );
  assert.equal(calls, 1);
  assert.equal(sleeps, 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
  const record = manifest.partialSeries.pages[0];
  const rawBody = fs.readFileSync(path.join(outDir, record.rawResponseFile));
  assert.equal(rawBody.toString("utf8"), "{\"error\":\"rate limited\"}");
  assert.equal(crypto.createHash("sha256").update(rawBody).digest("hex"), record.retainedArtifactSha256);
  assert.equal(requestDelayMs(response("", 200, { "remaining-req": "group=candles; sec=1" }).headers), 2500);
  assert.equal(requestDelayMs(response("", 200, { "remaining-req": "group=candles; sec=8" }).headers), MIN_REQUEST_DELAY_MS);
  assert.ok(START_MS < END_MS);

  fs.rmSync(outDir, { recursive: true, force: true });
});
