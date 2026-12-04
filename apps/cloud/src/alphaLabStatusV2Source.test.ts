import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  ALPHA_LAB_STATUS_V2_MAX_AGE_MS,
  ALPHA_LAB_STATUS_V2_RAW_ROOT,
  AlphaLabStatusV2PublishedSource,
  validatePublishedAlphaLabStatusV2,
} from "./alphaLabStatusV2Source";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const publishedSnapshot = Object.freeze({
  schemaVersion: 2,
  hypotheses: Object.freeze([Object.freeze({
    id: "cohort1-momentum-5d",
    shortNameKo: "5일 모멘텀",
    research: Object.freeze({ state: "REGISTERED", nextLookDate: "2026-12-25", lastVerdictCode: null }),
    recording: Object.freeze({ status: "RECORDING", lastGoodObservationDay: "2026-12-25", okDays: 20, noDataDays: 0, interruption: null }),
    evaluation: Object.freeze({ points: Object.freeze([Object.freeze({
      pointIndex: 1, evaluationDay: "2026-12-25", minimumOkDays: 1, windowFromDay: "2026-12-25", lowSample: true, status: "PUBLISHED",
      result: Object.freeze({ fromDay: "2026-12-25", toDay: "2026-12-25", okDays: 1, strategyNetReturn: -0.19, benchmarkReturn: -0.36, excessReturn: 0.17 }),
    })]) }),
    review: null,
  })]),
});

function makeFiles(publishedAtUtc = "2026-12-04T00:00:00Z") {
  const statusText = `${canonical(publishedSnapshot)}\n`;
  const statusBytes = Buffer.from(statusText, "utf8");
  const publication = {
    schemaVersion: 1,
    sourceRunId: 123,
    sourceRunConclusion: "success",
    sourceRunAttempt: 1,
    sourceHeadSha: "a".repeat(40),
    publishedAtUtc,
    snapshotSha256: createHash("sha256").update(statusBytes).digest("hex"),
    firstObservationRun: { id: 100, headSha: "b".repeat(40), createdAtUtc: "2026-12-03T00:00:00Z" },
  };
  return {
    statusBytes,
    publicationBytes: Buffer.from(`${canonical(publication)}\n`, "utf8"),
  };
}

test("validates the canonical publisher files and binds publication.json to exact snapshot bytes", () => {
  const files = makeFiles();
  const result = validatePublishedAlphaLabStatusV2(files.statusBytes, files.publicationBytes, Date.parse("2026-12-04T01:00:00Z"));
  assert.equal(result.snapshot.schemaVersion, 2);
  assert.equal(result.publishedAtMs, Date.parse("2026-12-04T00:00:00Z"));
  const badHash = Buffer.from(files.publicationBytes.toString("utf8").replace(/[a-f0-9]{64}/, "0".repeat(64)), "utf8");
  assert.throws(() => validatePublishedAlphaLabStatusV2(files.statusBytes, badHash, Date.parse("2026-12-04T01:00:00Z")), /ALPHA_LAB_STATUS_SOURCE_INVALID/);
});

test("rejects malformed, noncanonical, future-dated, oversized, and schema-invalid publications", () => {
  const files = makeFiles();
  assert.throws(() => validatePublishedAlphaLabStatusV2(files.statusBytes, Buffer.from("{bad\n"), Date.parse("2026-12-04T01:00:00Z")));
  assert.throws(() => validatePublishedAlphaLabStatusV2(Buffer.from(`${files.statusBytes.toString("utf8")} `), files.publicationBytes, Date.parse("2026-12-04T01:00:00Z")));
  const future = makeFiles("2026-12-04T02:00:00Z");
  assert.throws(() => validatePublishedAlphaLabStatusV2(future.statusBytes, future.publicationBytes, Date.parse("2026-12-04T01:00:00Z")));
  assert.throws(() => validatePublishedAlphaLabStatusV2(new Uint8Array(64 * 1024 + 1), files.publicationBytes, Date.parse("2026-12-04T01:00:00Z")));
  const extra = Buffer.from(`${canonical({ ...publishedSnapshot, extra: true })}\n`, "utf8");
  const extraPublication = Buffer.from(files.publicationBytes.toString("utf8").replace(/[a-f0-9]{64}/, createHash("sha256").update(extra).digest("hex")), "utf8");
  assert.throws(() => validatePublishedAlphaLabStatusV2(extra, extraPublication, Date.parse("2026-12-04T01:00:00Z")), /ALPHA_LAB_STATUS/);
});

test("disabled source makes no network request", async () => {
  let calls = 0;
  const source = new AlphaLabStatusV2PublishedSource({ enabled: false, fetchImpl: async () => { calls += 1; return new Response(); } });
  await assert.rejects(source.load(), /ALPHA_LAB_STATUS_SOURCE_DISABLED/);
  assert.equal(calls, 0);
  source.close();
});

test("enabled source reads only the two fixed files, caches the validated snapshot, and strips stale figures", async () => {
  const files = makeFiles();
  const calls: string[] = [];
  let now = Date.parse("2026-12-04T01:00:00Z");
  let failRefresh = false;
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    now: () => now,
    fetchImpl: async (url, init) => {
      calls.push(url);
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      assert.match(url, new RegExp(`^${ALPHA_LAB_STATUS_V2_RAW_ROOT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(status-v2|publication)\\.json$`));
      if (failRefresh) throw new Error("synthetic network failure");
      return new Response(url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 });
    },
  });
  try {
    const fresh = await source.load();
    assert.equal(fresh.hypotheses[0]?.evaluation.points[0]?.status, "PUBLISHED");
    assert.equal(calls.length, 2);

    now += ALPHA_LAB_STATUS_V2_MAX_AGE_MS + 1;
    failRefresh = true;
    assert.equal(await source.refresh(), false);
    const stale = await source.load();
    assert.equal(stale.hypotheses[0]?.recording.status, "UNKNOWN");
    assert.equal(stale.hypotheses[0]?.evaluation.points[0]?.status, "WITHHELD");
    assert.equal(stale.hypotheses[0]?.evaluation.points[0]?.status === "WITHHELD" ? stale.hypotheses[0].evaluation.points[0].reasonCode : null, "RECORDING_STALE");
    assert.equal(stale.hypotheses[0]?.review, null);
  } finally {
    source.close();
  }
});
