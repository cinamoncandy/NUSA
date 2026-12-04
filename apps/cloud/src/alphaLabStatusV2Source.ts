import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { validateAlphaLabStatusSnapshotV2, type AlphaLabStatusSnapshotV2, type AlphaLabV2Hypothesis } from "../../../packages/contracts/src/alphaLabStatusV2";

export const ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV = "NUSA_ALPHA_LAB_STATUS_V2_SOURCE_ENABLED";
export const ALPHA_LAB_STATUS_V2_RAW_ROOT = "https://raw.githubusercontent.com/cinamoncandy/NUSA/alpha-lab-status";
export const ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS = 5 * 60_000;
export const ALPHA_LAB_STATUS_V2_MAX_AGE_MS = 36 * 60 * 60_000;
export const ALPHA_LAB_STATUS_V2_FETCH_TIMEOUT_MS = 5_000;
export const ALPHA_LAB_STATUS_V2_MAX_STATUS_BYTES = 64 * 1024;
export const ALPHA_LAB_STATUS_V2_MAX_PUBLICATION_BYTES = 4 * 1024;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
type PublishedSnapshot = { readonly snapshot: AlphaLabStatusSnapshotV2; readonly publishedAtMs: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  return encoded;
}

function decodeUtf8(bytes: Uint8Array): string {
  // Preserve a leading BOM so the canonical-byte comparison below refuses it instead of silently stripping it.
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID"); }
}

function parseCanonicalJson(bytes: Uint8Array): unknown {
  const text = decodeUtf8(bytes);
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID"); }
  if (`${canonical(parsed)}\n` !== text) throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  return parsed;
}

function parseUtcInstant(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
  const millis = Date.parse(value);
  if (!Number.isFinite(millis)) return null;
  const normalized = new Date(millis).toISOString().replace(/\.000Z$/, "Z");
  return normalized === value ? millis : null;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function validatePublication(value: unknown, statusBytes: Uint8Array): number {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "sourceRunId", "sourceRunConclusion", "sourceRunAttempt", "sourceHeadSha", "publishedAtUtc", "snapshotSha256", "firstObservationRun",
  ]) || value.schemaVersion !== 1 || !Number.isSafeInteger(value.sourceRunId) || (value.sourceRunId as number) < 1 ||
      typeof value.sourceRunConclusion !== "string" || !["success", "failure", "cancelled", "timed_out"].includes(value.sourceRunConclusion) ||
      !Number.isSafeInteger(value.sourceRunAttempt) || (value.sourceRunAttempt as number) < 1 ||
      typeof value.sourceHeadSha !== "string" || !/^[a-f0-9]{40}$/.test(value.sourceHeadSha) ||
      typeof value.snapshotSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.snapshotSha256) || value.snapshotSha256 !== sha256(statusBytes)) {
    throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  }
  const publishedAtMs = parseUtcInstant(value.publishedAtUtc);
  if (publishedAtMs === null) throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  const firstObservationRun = value.firstObservationRun;
  if (firstObservationRun !== null && (!isRecord(firstObservationRun) ||
      !hasExactKeys(firstObservationRun, ["id", "headSha", "createdAtUtc"]) ||
      !Number.isSafeInteger(firstObservationRun.id) || (firstObservationRun.id as number) < 1 ||
      typeof firstObservationRun.headSha !== "string" || !/^[a-f0-9]{40}$/.test(firstObservationRun.headSha) ||
      parseUtcInstant(firstObservationRun.createdAtUtc) === null)) {
    throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  }
  return publishedAtMs;
}

function withholdPublishedPoints(hypothesis: AlphaLabV2Hypothesis): AlphaLabV2Hypothesis {
  const evaluation = "status" in hypothesis.evaluation
    ? hypothesis.evaluation
    : Object.freeze({ points: Object.freeze(hypothesis.evaluation.points.map((point) => point.status === "PUBLISHED"
      ? Object.freeze({
        pointIndex: point.pointIndex,
        evaluationDay: point.evaluationDay,
        minimumOkDays: point.minimumOkDays,
        windowFromDay: point.windowFromDay,
        lowSample: point.lowSample,
        status: "WITHHELD" as const,
        reasonCode: "RECORDING_STALE" as const,
      })
      : point)) });
  return Object.freeze({
    ...hypothesis,
    evaluation,
    recording: Object.freeze({ ...hypothesis.recording, status: "UNKNOWN" as const, interruption: null }),
    review: null,
  });
}

/** Parse and verify the publisher's exact two-file format before it enters the cache. */
export function validatePublishedAlphaLabStatusV2(
  statusBytes: Uint8Array,
  publicationBytes: Uint8Array,
  nowMs: number,
): PublishedSnapshot {
  if (!(statusBytes instanceof Uint8Array) || statusBytes.byteLength < 2 || statusBytes.byteLength > ALPHA_LAB_STATUS_V2_MAX_STATUS_BYTES ||
      !(publicationBytes instanceof Uint8Array) || publicationBytes.byteLength < 2 || publicationBytes.byteLength > ALPHA_LAB_STATUS_V2_MAX_PUBLICATION_BYTES ||
      !Number.isFinite(nowMs)) throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  const publication = parseCanonicalJson(publicationBytes);
  const publishedAtMs = validatePublication(publication, statusBytes);
  if (publishedAtMs > nowMs) throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  const snapshot = validateAlphaLabStatusSnapshotV2(parseCanonicalJson(statusBytes));
  const publishedDay = new Date(publishedAtMs).toISOString().slice(0, 10);
  if (snapshot.hypotheses.some((hypothesis) => "points" in hypothesis.evaluation && hypothesis.evaluation.points.some((point) =>
    point.status === "PUBLISHED" && point.evaluationDay > publishedDay))) {
    throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  }
  return Object.freeze({ snapshot, publishedAtMs });
}

function staleSnapshot(snapshot: AlphaLabStatusSnapshotV2): AlphaLabStatusSnapshotV2 {
  return validateAlphaLabStatusSnapshotV2(Object.freeze({
    schemaVersion: 2,
    hypotheses: Object.freeze(snapshot.hypotheses.map(withholdPublishedPoints)),
  }));
}

async function readBoundedBody(response: Response, limit: number): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    try { await response.body?.cancel(); } catch { /* the bounded read is already being refused */ }
    throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  }
  if (response.body === null) throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("ALPHA_LAB_STATUS_SOURCE_INVALID");
      }
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* preserve the fixed refusal below */ }
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export interface AlphaLabStatusV2PublishedSourceOptions {
  readonly enabled: boolean;
  readonly isEnabled?: () => boolean;
  readonly fetchImpl?: FetchLike;
  readonly now?: () => number;
  readonly monotonicNow?: () => number;
}

/**
 * Read-only, bounded cache of the publisher's two-file public branch. It is opt-in: the host's
 * outbound raw-content access remains dormant until the separately approved final rollout sets
 * the source flag. No caller can provide a URL or redirect the request to another host.
 */
export class AlphaLabStatusV2PublishedSource {
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly monotonicNow: () => number;
  private readonly isEnabled: () => boolean;
  private snapshot: AlphaLabStatusSnapshotV2 | undefined;
  private publishedAtMs: number | undefined;
  private lastRefreshStartedAtMonotonicMs = Number.NEGATIVE_INFINITY;
  private refreshInFlight: Promise<boolean> | undefined;
  private refreshGeneration = 0;
  private readonly activeControllers = new Set<AbortController>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: AlphaLabStatusV2PublishedSourceOptions) {
    this.isEnabled = () => options.enabled && (options.isEnabled?.() ?? true);
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
  }

  async load(): Promise<AlphaLabStatusSnapshotV2> {
    this.assertEnabled();
    const generation = this.refreshGeneration;
    this.startTimer();
    if (this.snapshot === undefined) await this.refresh();
    // A disabled flag may cancel the refresh while this load is awaiting it; never return a late success.
    this.assertEnabled(generation);
    if (this.snapshot === undefined || this.publishedAtMs === undefined) throw new Error("ALPHA_LAB_STATUS_SOURCE_UNAVAILABLE");
    if (this.monotonicNow() - this.lastRefreshStartedAtMonotonicMs >= ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS) void this.refresh();
    this.assertEnabled(generation);
    return this.now() - this.publishedAtMs > ALPHA_LAB_STATUS_V2_MAX_AGE_MS ? staleSnapshot(this.snapshot) : this.snapshot;
  }

  async refresh(): Promise<boolean> {
    if (!this.isEnabled()) {
      this.close();
      return false;
    }
    if (this.refreshInFlight !== undefined) return this.refreshInFlight;
    if (this.monotonicNow() - this.lastRefreshStartedAtMonotonicMs < ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS) return false;
    this.lastRefreshStartedAtMonotonicMs = this.monotonicNow();
    const generation = this.refreshGeneration;
    let trackedRefresh: Promise<boolean>;
    trackedRefresh = this.refreshPublishedFiles().then((published) => {
      if (generation !== this.refreshGeneration || !this.isEnabled()) return false;
      this.snapshot = published.snapshot;
      this.publishedAtMs = published.publishedAtMs;
      return true;
    }).catch(() => false).finally(() => {
      // A refresh invalidated by close() must not clear a newer refresh started after re-enable.
      if (this.refreshInFlight === trackedRefresh) this.refreshInFlight = undefined;
    });
    this.refreshInFlight = trackedRefresh;
    return trackedRefresh;
  }

  close(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.refreshGeneration += 1;
    this.refreshInFlight = undefined;
    for (const controller of this.activeControllers) controller.abort();
  }

  private assertEnabled(expectedGeneration?: number): void {
    if (!this.isEnabled()) {
      this.close();
      throw new Error("ALPHA_LAB_STATUS_SOURCE_DISABLED");
    }
    if (expectedGeneration !== undefined && expectedGeneration !== this.refreshGeneration) {
      throw new Error("ALPHA_LAB_STATUS_SOURCE_DISABLED");
    }
  }

  private startTimer(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => { void this.refresh(); }, ALPHA_LAB_STATUS_V2_REFRESH_INTERVAL_MS);
    this.timer.unref?.();
  }

  private async readFile(name: "status-v2.json" | "publication.json", limit: number): Promise<Uint8Array> {
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), ALPHA_LAB_STATUS_V2_FETCH_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(`${ALPHA_LAB_STATUS_V2_RAW_ROOT}/${name}`, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "error",
        signal: controller.signal,
      });
      if (response.status !== 200) {
        try { await response.body?.cancel(); } catch { /* failed fetch body is never used */ }
        throw new Error("ALPHA_LAB_STATUS_SOURCE_UNAVAILABLE");
      }
      return await readBoundedBody(response, limit);
    } finally {
      clearTimeout(timeout);
      this.activeControllers.delete(controller);
    }
  }

  private async refreshPublishedFiles(): Promise<PublishedSnapshot> {
    const [statusBytes, publicationBytes] = await Promise.all([
      this.readFile("status-v2.json", ALPHA_LAB_STATUS_V2_MAX_STATUS_BYTES),
      this.readFile("publication.json", ALPHA_LAB_STATUS_V2_MAX_PUBLICATION_BYTES),
    ]);
    return validatePublishedAlphaLabStatusV2(statusBytes, publicationBytes, this.now());
  }
}

let sharedSource: AlphaLabStatusV2PublishedSource | undefined;

/** The route's production source. It never makes an outbound request unless explicitly enabled in the host environment. */
export function loadAlphaLabStatusV2FromPublishedSource(): Promise<AlphaLabStatusSnapshotV2> {
  if (process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV] !== "true") {
    sharedSource?.close();
    throw new Error("ALPHA_LAB_STATUS_SOURCE_DISABLED");
  }
  sharedSource ??= new AlphaLabStatusV2PublishedSource({
    enabled: true,
    isEnabled: () => process.env[ALPHA_LAB_STATUS_V2_SOURCE_ENABLED_ENV] === "true",
  });
  return sharedSource.load();
}
