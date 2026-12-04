import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  ALPHA_LAB_STATUS_V2_MAX_AGE_MS,
  ALPHA_LAB_STATUS_V2_RAW_ROOT,
  ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS,
  ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV,
  AlphaLabStatusV2PublishedSource,
  loadAlphaLabStatusV2FromPublishedSource,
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
    review: Object.freeze({ reviewedThroughDay: "2026-12-25", recordTipSha256: "c".repeat(64), observationCount: 1, verdictCode: "CONFIRMED",
      coversThroughDay: "2026-12-25", observationsSinceReview: 0, currentTipMatches: true }),
  })]),
});

function makeFiles(publishedAtUtc = "2026-12-26T00:00:00Z", snapshot: unknown = publishedSnapshot) {
  const statusText = `${canonical(snapshot)}\n`;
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

function snapshotWithStrategyNetReturn(strategyNetReturn: number): unknown {
  const snapshot = JSON.parse(JSON.stringify(publishedSnapshot)) as {
    hypotheses: Array<{ evaluation: { points: Array<{ status: string; result?: { strategyNetReturn: number; benchmarkReturn: number; excessReturn: number } }> } }>;
  };
  const point = snapshot.hypotheses[0]?.evaluation.points[0];
  if (!point || point.status !== "PUBLISHED" || !point.result) throw new Error("synthetic published point is missing");
  point.result.strategyNetReturn = strategyNetReturn;
  point.result.excessReturn = strategyNetReturn - point.result.benchmarkReturn;
  return snapshot;
}

function makePublicationBytes(statusBytes: Uint8Array, publishedAtUtc = "2026-12-26T00:00:00Z", sourceRunConclusion: unknown = "success"): Uint8Array {
  const publication = {
    schemaVersion: 1,
    sourceRunId: 123,
    sourceRunConclusion,
    sourceRunAttempt: 1,
    sourceHeadSha: "a".repeat(40),
    publishedAtUtc,
    snapshotSha256: createHash("sha256").update(statusBytes).digest("hex"),
    firstObservationRun: { id: 100, headSha: "b".repeat(40), createdAtUtc: "2026-12-03T00:00:00Z" },
  };
  return Buffer.from(`${canonical(publication)}\n`, "utf8");
}

test("validates the canonical publisher files and binds publication.json to exact snapshot bytes", () => {
  const files = makeFiles();
  const result = validatePublishedAlphaLabStatusV2(files.statusBytes, files.publicationBytes, Date.parse("2026-12-26T01:00:00Z"));
  assert.equal(result.snapshot.schemaVersion, 2);
  assert.equal(result.publishedAtMs, Date.parse("2026-12-26T00:00:00Z"));
  const badHash = Buffer.from(files.publicationBytes.toString("utf8").replace(/[a-f0-9]{64}/, "0".repeat(64)), "utf8");
  assert.throws(() => validatePublishedAlphaLabStatusV2(files.statusBytes, badHash, Date.parse("2026-12-26T01:00:00Z")), /ALPHA_LAB_STATUS_SOURCE_INVALID/);
});

test("rejects malformed, noncanonical, future-dated, oversized, and schema-invalid publications", () => {
  const files = makeFiles();
  const now = Date.parse("2026-12-27T01:00:00Z");
  assert.throws(() => validatePublishedAlphaLabStatusV2(files.statusBytes, Buffer.from("{bad\n"), now));
  const noncanonical = Buffer.from(`${files.statusBytes.toString("utf8")} `);
  assert.throws(() => validatePublishedAlphaLabStatusV2(noncanonical, makePublicationBytes(noncanonical), now));
  const future = makeFiles("2026-12-27T02:00:00Z");
  assert.throws(() => validatePublishedAlphaLabStatusV2(future.statusBytes, future.publicationBytes, now));
  assert.throws(() => validatePublishedAlphaLabStatusV2(new Uint8Array(64 * 1024 + 1), files.publicationBytes, now));
  const extra = Buffer.from(`${canonical({ ...publishedSnapshot, extra: true })}\n`, "utf8");
  const extraPublication = Buffer.from(files.publicationBytes.toString("utf8").replace(/[a-f0-9]{64}/, createHash("sha256").update(extra).digest("hex")), "utf8");
  assert.throws(() => validatePublishedAlphaLabStatusV2(extra, extraPublication, now), /ALPHA_LAB_STATUS/);
});

test("rejects a PUBLISHED point before its evaluation day even when the snapshot digest is valid", () => {
  const files = makeFiles("2026-12-24T23:59:59Z");
  assert.throws(() => validatePublishedAlphaLabStatusV2(files.statusBytes, files.publicationBytes, Date.parse("2026-12-26T01:00:00Z")), /ALPHA_LAB_STATUS_SOURCE_INVALID/);
});

test("rejects a BOM-prefixed snapshot when publication hash matches the exact BOM bytes", () => {
  const files = makeFiles();
  const bomSnapshot = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), files.statusBytes]);
  const publication = makePublicationBytes(bomSnapshot);
  assert.throws(() => validatePublishedAlphaLabStatusV2(bomSnapshot, publication, Date.parse("2026-12-27T01:00:00Z")), /ALPHA_LAB_STATUS_SOURCE_INVALID/);
});

test("rejects publication conclusions with the wrong JSON type instead of string-coercing arrays", () => {
  const files = makeFiles();
  const publication = makePublicationBytes(files.statusBytes, "2026-12-26T00:00:00Z", ["success"]);
  assert.throws(() => validatePublishedAlphaLabStatusV2(files.statusBytes, publication, Date.parse("2026-12-27T01:00:00Z")), /ALPHA_LAB_STATUS_SOURCE_INVALID/);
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
  let now = Date.parse("2026-12-27T00:00:00Z");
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

test("stale snapshots also mark schedule-unverified recordings unknown and remove any review", async () => {
  const withheldSnapshot = {
    ...publishedSnapshot,
    hypotheses: publishedSnapshot.hypotheses.map((hypothesis) => ({
      ...hypothesis,
      evaluation: { status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: [] },
    })),
  };
  const files = makeFiles("2026-12-26T00:00:00Z", withheldSnapshot);
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    now: () => Date.parse("2026-12-28T00:00:00Z"),
    fetchImpl: async (url) => new Response(url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 }),
  });
  try {
    const stale = await source.load();
    assert.equal(stale.hypotheses[0]?.recording.status, "UNKNOWN");
    assert.deepEqual(stale.hypotheses[0]?.evaluation, { status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: [] });
    assert.equal(stale.hypotheses[0]?.review, null);
  } finally {
    source.close();
  }
});

test("a failed cold-start fetch is retried only after the five-minute attempt interval", async () => {
  let now = Date.parse("2026-12-27T00:00:00Z");
  let monotonicNow = 0;
  let calls = 0;
  const source = new AlphaLabStatusV2PublishedSource({ enabled: true, now: () => now, monotonicNow: () => monotonicNow, fetchImpl: async () => {
    calls += 1;
    throw new Error("synthetic network failure");
  } });
  try {
    await assert.rejects(source.load(), /ALPHA_LAB_STATUS_SOURCE_UNAVAILABLE/);
    assert.equal(calls, 2);
    await assert.rejects(source.load(), /ALPHA_LAB_STATUS_SOURCE_UNAVAILABLE/);
    assert.equal(calls, 2);
    now += 5 * 60_000;
    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    await assert.rejects(source.load(), /ALPHA_LAB_STATUS_SOURCE_UNAVAILABLE/);
    assert.equal(calls, 4);
  } finally {
    source.close();
  }
});

test("direct refresh calls share the five-minute retry throttle after a failed refresh", async () => {
  let now = Date.parse("2026-12-27T00:00:00Z");
  let monotonicNow = 0;
  let calls = 0;
  let failRefresh = false;
  const files = makeFiles();
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    now: () => now,
    monotonicNow: () => monotonicNow,
    fetchImpl: async (url) => {
      calls += 1;
      if (failRefresh) throw new Error("synthetic refresh failure");
      return new Response(url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 });
    },
  });
  try {
    await source.load();
    assert.equal(calls, 2);
    now += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    failRefresh = true;
    assert.equal(await source.refresh(), false);
    assert.equal(calls, 4);

    // A timer or another direct caller inside this interval must share the same retry gate.
    assert.equal(await source.refresh(), false);
    assert.equal(calls, 4);

    now += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS - 1;
    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS - 1;
    assert.equal(await source.refresh(), false);
    assert.equal(calls, 4);
  } finally {
    source.close();
  }
});

test("refresh cadence uses a monotonic clock when the wall clock jumps forward", async () => {
  let now = Date.parse("2026-12-27T00:00:00Z");
  let monotonicNow = 0;
  let calls = 0;
  const files = makeFiles();
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    now: () => now,
    monotonicNow: () => monotonicNow,
    fetchImpl: async (url) => {
      calls += 1;
      return new Response(url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 });
    },
  });
  try {
    await source.load();
    assert.equal(calls, 2);

    // A wall-clock correction must not make an immediate refresh appear five minutes old.
    now += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS * 20;
    await source.load();
    assert.equal(calls, 2);

    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS - 1;
    assert.equal(await source.refresh(), false);
    assert.equal(calls, 2);
    monotonicNow += 1;
    assert.equal(await source.refresh(), true);
    assert.equal(calls, 4);
  } finally {
    source.close();
  }
});

test("refresh cadence uses a monotonic clock when the wall clock jumps backward", async () => {
  let now = Date.parse("2026-12-27T00:00:00Z");
  let monotonicNow = 0;
  let calls = 0;
  const files = makeFiles();
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    now: () => now,
    monotonicNow: () => monotonicNow,
    fetchImpl: async (url) => {
      calls += 1;
      return new Response(url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 });
    },
  });
  try {
    await source.load();
    assert.equal(calls, 2);

    // A backward wall-clock correction must not make the elapsed refresh interval negative.
    now -= ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS * 20;
    await source.load();
    assert.equal(calls, 2);

    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS - 1;
    assert.equal(await source.refresh(), false);
    assert.equal(calls, 2);
    monotonicNow += 1;
    assert.equal(await source.refresh(), true);
    assert.equal(calls, 4);
  } finally {
    source.close();
  }
});

test("a runtime-disabled source closes its timer and makes no further request until re-enabled", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let enabled = true;
  let calls = 0;
  let now = Date.parse("2026-12-27T00:00:00Z");
  let monotonicNow = 0;
  const files = makeFiles();
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    isEnabled: () => enabled,
    now: () => now,
    monotonicNow: () => monotonicNow,
    fetchImpl: async (url) => {
      calls += 1;
      return new Response(url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 });
    },
  });
  try {
    await source.load();
    assert.equal(calls, 2);
    enabled = false;
    // Exercise the interval callback itself: do not call load(), which would close the timer directly.
    t.mock.timers.tick(ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS);
    enabled = true;
    now += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    // The disabled interval callback must clear the old timer; without a fresh load, the next interval cannot fetch.
    t.mock.timers.tick(ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS);
    assert.equal(calls, 2);
    assert.equal((await source.load()).hypotheses[0]?.recording.status, "RECORDING");
    assert.equal(calls, 4);
    await source.refresh();

    // A later load may start a fresh timer; only that new timer may refresh again.
    now += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    t.mock.timers.tick(ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS);
    assert.equal(calls, 6);
  } finally {
    source.close();
  }
});

test("a close invalidates and aborts in-flight loads even if the flag is re-enabled before they settle", async () => {
  let enabled = true;
  let now = Date.parse("2026-12-27T00:00:00Z");
  let monotonicNow = 0;
  const files = makeFiles();
  const pending: Array<{ url: string; signal: AbortSignal | null | undefined; resolve: (response: Response) => void }> = [];
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    isEnabled: () => enabled,
    now: () => now,
    monotonicNow: () => monotonicNow,
    fetchImpl: (url, init) => new Promise<Response>((resolve) => {
      pending.push({ url, signal: init.signal, resolve });
    }),
  });
  try {
    const firstLoad = source.load();
    assert.equal(pending.length, 2);
    enabled = false;
    source.close();
    assert.ok(pending.every(({ signal }) => signal?.aborted === true));
    enabled = true;

    // Start a new generation while the old fetch is still unresolved.
    now += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    const secondLoad = source.load();
    assert.equal(pending.length, 4);
    for (const request of pending.slice(0, 2)) {
      request.resolve(new Response(request.url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 }));
    }
    await assert.rejects(firstLoad, /ALPHA_LAB_STATUS_SOURCE_DISABLED/);

    // A new load must join the second refresh, not start a third pair after the old finally runs.
    now += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    const joinedRefresh = source.refresh();
    assert.equal(pending.length, 4);
    for (const request of pending.slice(2)) {
      request.resolve(new Response(request.url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 }));
    }
    assert.equal((await secondLoad).hypotheses[0]?.recording.status, "RECORDING");
    assert.equal(await joinedRefresh, true);
  } finally {
    source.close();
  }
});

test("a late old generation cannot replace a distinct snapshot cached by the new generation", async () => {
  let enabled = true;
  let now = Date.parse("2026-12-27T00:00:00Z");
  let monotonicNow = 0;
  const oldFiles = makeFiles("2026-12-26T00:00:00Z", snapshotWithStrategyNetReturn(-0.19));
  const newFiles = makeFiles("2026-12-26T00:00:00Z", snapshotWithStrategyNetReturn(-0.2));
  const pending: Array<{ url: string; signal: AbortSignal | null | undefined; resolve: (response: Response) => void }> = [];
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    isEnabled: () => enabled,
    now: () => now,
    monotonicNow: () => monotonicNow,
    fetchImpl: (url, init) => new Promise<Response>((resolve) => {
      pending.push({ url, signal: init.signal, resolve });
    }),
  });
  const resolvePair = (requests: typeof pending, files: ReturnType<typeof makeFiles>) => {
    for (const request of requests) {
      request.resolve(new Response(request.url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 }));
    }
  };
  try {
    const oldLoad = source.load();
    assert.equal(pending.length, 2);
    enabled = false;
    source.close();
    assert.ok(pending.every(({ signal }) => signal?.aborted === true));
    enabled = true;
    now += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;
    monotonicNow += ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS;

    const newLoad = source.load();
    assert.equal(pending.length, 4);
    resolvePair(pending.slice(2), newFiles);
    const freshSnapshot = await newLoad;
    assert.equal(freshSnapshot.hypotheses[0]?.evaluation.points[0]?.status, "PUBLISHED");
    assert.equal(freshSnapshot.hypotheses[0]?.evaluation.points[0]?.status === "PUBLISHED" ?
      freshSnapshot.hypotheses[0].evaluation.points[0].result.strategyNetReturn : undefined, -0.2);

    // The aborted fetch stub ignores its signal and resolves after the new cache is committed.
    resolvePair(pending.slice(0, 2), oldFiles);
    await assert.rejects(oldLoad, /ALPHA_LAB_STATUS_SOURCE_DISABLED/);
    const cachedSnapshot = await source.load();
    const cachedPoint = cachedSnapshot.hypotheses[0]?.evaluation.points[0];
    assert.equal(cachedPoint?.status, "PUBLISHED");
    assert.equal(cachedPoint?.status === "PUBLISHED" ? cachedPoint.result.strategyNetReturn : undefined, -0.2);
  } finally {
    source.close();
  }
});

test("the production entry closes its shared source when the runtime flag is disabled", async () => {
  const priorFlag = process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV];
  const priorFetch = globalThis.fetch;
  const files = makeFiles();
  const pending: Array<{ url: string; signal: AbortSignal | null | undefined; resolve: (response: Response) => void }> = [];
  try {
    process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV] = "true";
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => new Promise<Response>((resolve) => {
      pending.push({ url: String(input), signal: init?.signal, resolve });
    })) as typeof fetch;

    const pendingLoad = loadAlphaLabStatusV2FromPublishedSource();
    assert.equal(pending.length, 2);
    delete process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV];
    assert.throws(() => loadAlphaLabStatusV2FromPublishedSource(), /ALPHA_LAB_STATUS_SOURCE_DISABLED/);
    assert.ok(pending.every(({ signal }) => signal?.aborted === true));

    // Re-enable before the stub resolves: the old production load must still be invalidated.
    process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV] = "true";
    for (const request of pending) {
      request.resolve(new Response(request.url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 }));
    }
    await assert.rejects(pendingLoad, /ALPHA_LAB_STATUS_SOURCE_DISABLED/);
  } finally {
    globalThis.fetch = priorFetch;
    if (priorFlag === undefined) delete process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV];
    else process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV] = priorFlag;
  }
});

test("rejects an oversized streamed status body without accepting a partial snapshot", async () => {
  const files = makeFiles();
  let calls = 0;
  let cancelled = false;
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    fetchImpl: async (url) => {
      calls += 1;
      if (!url.endsWith("status-v2.json")) return new Response(files.publicationBytes, { status: 200 });
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(64 * 1024 + 1));
        },
        pull(controller) { controller.close(); },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 }), { status: 200 });
    },
  });
  try {
    await assert.rejects(source.load(), /ALPHA_LAB_STATUS_SOURCE_UNAVAILABLE/);
    assert.equal(calls, 2);
    assert.equal(cancelled, true);
  } finally {
    source.close();
  }
});

test("aborts a stalled source request at the fixed timeout", async () => {
  let calls = 0;
  const source = new AlphaLabStatusV2PublishedSource({
    enabled: true,
    fetchImpl: async (_url, init) => {
      calls += 1;
      return await new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("synthetic timeout")), { once: true });
      });
    },
  });
  try {
    await assert.rejects(source.load(), /ALPHA_LAB_STATUS_SOURCE_UNAVAILABLE/);
    assert.equal(calls, 2);
  } finally {
    source.close();
  }
});

test("the stale-age boundary is fresh at 36 hours and stale one millisecond later", async () => {
  const files = makeFiles();
  const publishedAtMs = Date.parse("2026-12-26T00:00:00Z");
  async function statusAt(ageMs: number) {
    const source = new AlphaLabStatusV2PublishedSource({
      enabled: true,
      now: () => publishedAtMs + ageMs,
      fetchImpl: async (url) => new Response(url.endsWith("status-v2.json") ? files.statusBytes : files.publicationBytes, { status: 200 }),
    });
    try { return (await source.load()).hypotheses[0]?.evaluation.points[0]?.status; }
    finally { source.close(); }
  }
  assert.equal(await statusAt(ALPHA_LAB_STATUS_V2_MAX_AGE_MS), "PUBLISHED");
  assert.equal(await statusAt(ALPHA_LAB_STATUS_V2_MAX_AGE_MS + 1), "WITHHELD");
});
