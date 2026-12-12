import type {
  RealReadOnlyEvent,
  RealReadOnlyObservabilitySnapshot,
} from "../../../packages/contracts/src/realReadOnlyObservability";
import type { LiveReadinessSourceObservation } from "./liveReadinessSourceProvider";
import type { RealAccountMonitorHealth } from "./liveReadinessEvidence";

export const REAL_READ_ONLY_RELAY_ORIGIN = "http://127.0.0.1:3001";
export const REAL_READ_ONLY_REFRESH_INTERVAL_MS = 30_000;
export const REAL_READ_ONLY_STALE_AFTER_MS = 90_000;
export const REAL_READ_ONLY_REQUEST_TIMEOUT_MS = 10_000;

interface ReadOnlyAccountSummary {
  readonly provider: "UPBIT";
  readonly mode: "READ_ONLY";
  readonly fetchedAt: string;
  readonly maskedAccountReference: string;
  readonly accountFingerprint: string;
  readonly cash: Readonly<{ currency: "KRW"; available: number; locked: number }>;
  readonly assets: readonly Readonly<{
    currency: string;
    available: number;
    locked: number;
    avgBuyPrice: number;
    unitCurrency: string;
  }>[];
}

type MonitorHealth = RealAccountMonitorHealth | "NOT_CONFIGURED";

interface MonitorState {
  readonly health: MonitorHealth;
  readonly summary?: ReadOnlyAccountSummary;
  readonly lastAttemptAt?: number;
  readonly lastErrorAt?: number;
  readonly lastErrorReason?: string;
  readonly refreshCount: number;
  readonly errorCount: number;
}

export interface RealReadOnlyRuntimeMonitorOptions {
  readonly token?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

const MASKED_REFERENCE = /^[A-Za-z0-9]{0,8}\*{2,}[A-Za-z0-9]{0,8}$/;
const ACCOUNT_FINGERPRINT = /^[a-f0-9]{64}$/;
const CURRENCY = /^[A-Z0-9]{2,12}$/;

const finiteNonNegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isoAt = (timestamp: number | undefined): string | undefined => {
  if (timestamp === undefined || !Number.isSafeInteger(timestamp) || timestamp < 0) return undefined;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
};

function parseAccountSummary(value: unknown): ReadOnlyAccountSummary {
  if (value == null || typeof value !== "object" || Array.isArray(value)) throw new Error("READ_ONLY_SUMMARY_INVALID");
  const raw = value as Record<string, unknown>;
  if (raw.provider !== "UPBIT" || raw.mode !== "READ_ONLY") throw new Error("READ_ONLY_SUMMARY_INVALID");
  if (typeof raw.fetchedAt !== "string" || !Number.isFinite(Date.parse(raw.fetchedAt))) throw new Error("READ_ONLY_SUMMARY_INVALID");
  if (typeof raw.maskedAccountReference !== "string" || !MASKED_REFERENCE.test(raw.maskedAccountReference)) throw new Error("READ_ONLY_SUMMARY_INVALID");
  if (typeof raw.accountFingerprint !== "string" || !ACCOUNT_FINGERPRINT.test(raw.accountFingerprint)) throw new Error("READ_ONLY_SUMMARY_INVALID");
  if (raw.cash == null || typeof raw.cash !== "object" || Array.isArray(raw.cash)) throw new Error("READ_ONLY_SUMMARY_INVALID");
  const cash = raw.cash as Record<string, unknown>;
  if (cash.currency !== "KRW" || !finiteNonNegative(cash.available) || !finiteNonNegative(cash.locked)) throw new Error("READ_ONLY_SUMMARY_INVALID");
  if (!Array.isArray(raw.assets) || raw.assets.length > 256) throw new Error("READ_ONLY_SUMMARY_INVALID");
  const assets = raw.assets.map((entry) => {
    if (entry == null || typeof entry !== "object" || Array.isArray(entry)) throw new Error("READ_ONLY_SUMMARY_INVALID");
    const asset = entry as Record<string, unknown>;
    if (typeof asset.currency !== "string" || !CURRENCY.test(asset.currency) || typeof asset.unitCurrency !== "string" || !CURRENCY.test(asset.unitCurrency)) throw new Error("READ_ONLY_SUMMARY_INVALID");
    if (!finiteNonNegative(asset.available) || !finiteNonNegative(asset.locked) || !finiteNonNegative(asset.avgBuyPrice)) throw new Error("READ_ONLY_SUMMARY_INVALID");
    return Object.freeze({ currency: asset.currency, available: asset.available, locked: asset.locked, avgBuyPrice: asset.avgBuyPrice, unitCurrency: asset.unitCurrency });
  });
  return Object.freeze({
    provider: "UPBIT",
    mode: "READ_ONLY",
    fetchedAt: new Date(raw.fetchedAt).toISOString(),
    maskedAccountReference: raw.maskedAccountReference,
    accountFingerprint: raw.accountFingerprint,
    cash: Object.freeze({ currency: "KRW", available: cash.available, locked: cash.locked }),
    assets: Object.freeze(assets),
  });
}

function currentHealth(state: MonitorState, now: number): MonitorHealth {
  if (state.health === "CONNECTED" && state.summary != null) {
    const fetchedAt = Date.parse(state.summary.fetchedAt);
    return now >= fetchedAt && now - fetchedAt <= REAL_READ_ONLY_STALE_AFTER_MS ? "CONNECTED" : "STALE";
  }
  if (state.health === "NOT_CONFIGURED") return "NOT_CONFIGURED";
  if (state.health !== "UNKNOWN" && state.lastAttemptAt != null && now - state.lastAttemptAt > REAL_READ_ONLY_STALE_AFTER_MS) return "STALE";
  return state.health;
}

function connectionCode(health: MonitorHealth): RealReadOnlyObservabilitySnapshot["connection"]["code"] {
  if (health === "CONNECTED") return "CONNECTED";
  if (health === "NOT_CONFIGURED") return "NOT_CONFIGURED";
  if (health === "OFFLINE") return "NETWORK_ERROR";
  if (health === "STALE") return "TIMEOUT";
  if (health === "AUTH_ERROR" || health === "RELAY_ERROR") return "PROVIDER_ERROR";
  return "PROVIDER_ERROR";
}

function runtimeStatus(health: MonitorHealth): RealReadOnlyObservabilitySnapshot["runtimeStatus"] {
  if (health === "CONNECTED") return "HEALTHY";
  if (health === "NOT_CONFIGURED") return "NOT_CONFIGURED";
  if (health === "OFFLINE") return "OFFLINE";
  if (health === "UNKNOWN") return "DEGRADED";
  if (health === "STALE") return "DEGRADED";
  return "ERROR";
}

function eventId(eventType: RealReadOnlyEvent["eventType"], at: number): string {
  return `readonly-${eventType.toLowerCase()}-${at}`;
}

/**
 * Cached, bounded READ_ONLY source for the already-installed loopback Upbit relay.
 * Its only network operation is authenticated GET /api/v1/account/summary. Missing or
 * invalid evidence remains UNKNOWN; this class does not contact an order mutation path.
 */
export class RealReadOnlyRuntimeMonitor {
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private state: MonitorState = Object.freeze({ health: "UNKNOWN", refreshCount: 0, errorCount: 0 });
  private inFlight?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private recordEvent?: (event: RealReadOnlyEvent) => unknown;

  public constructor(options: RealReadOnlyRuntimeMonitorOptions = {}) {
    this.token = options.token?.trim() || undefined;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
  }

  public start(recordEvent: (event: RealReadOnlyEvent) => unknown): void {
    if (this.timer != null || this.inFlight != null) return;
    this.recordEvent = recordEvent;
    if (this.token == null) {
      this.state = Object.freeze({ health: "NOT_CONFIGURED", refreshCount: 0, errorCount: 0 });
      return;
    }
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, REAL_READ_ONLY_REFRESH_INTERVAL_MS);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer != null) clearInterval(this.timer);
    this.timer = undefined;
    this.recordEvent = undefined;
  }

  public refresh(): Promise<void> {
    if (this.inFlight != null) return this.inFlight;
    if (this.token == null) {
      this.state = Object.freeze({ health: "NOT_CONFIGURED", refreshCount: this.state.refreshCount, errorCount: this.state.errorCount });
      return Promise.resolve();
    }
    const startedAt = this.now();
    const request = this.refreshOnce(startedAt);
    this.inFlight = request;
    void request.finally(() => { if (this.inFlight === request) this.inFlight = undefined; });
    return request;
  }

  private async refreshOnce(startedAt: number): Promise<void> {
    const wasConnected = currentHealth(this.state, startedAt) === "CONNECTED";
    try {
      const response = await this.fetchImpl(`${REAL_READ_ONLY_RELAY_ORIGIN}/api/v1/account/summary`, {
        method: "GET",
        headers: { authorization: `Bearer ${this.token}`, accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(REAL_READ_ONLY_REQUEST_TIMEOUT_MS),
      });
      if (response.redirected || !response.ok) {
        const health: MonitorHealth = response.status === 401 || response.status === 403 ? "AUTH_ERROR" : response.status === 503 ? "NOT_CONFIGURED" : "RELAY_ERROR";
        const reason = health === "AUTH_ERROR" ? "Read-only relay authorization failed" : health === "NOT_CONFIGURED" ? "Read-only source is not configured" : "Read-only relay did not return an account snapshot";
        this.state = Object.freeze({ health, ...(this.state.summary == null ? {} : { summary: this.state.summary }), lastAttemptAt: startedAt, lastErrorAt: startedAt, lastErrorReason: reason, refreshCount: this.state.refreshCount + 1, errorCount: this.state.errorCount + 1 });
        this.recordFailureEvent(health, startedAt, wasConnected);
        return;
      }
      const summary = parseAccountSummary(await response.json());
      const fetchedAt = Date.parse(summary.fetchedAt);
      const age = this.now() - fetchedAt;
      if (!Number.isSafeInteger(fetchedAt) || age < 0 || age > REAL_READ_ONLY_STALE_AFTER_MS) {
        this.state = Object.freeze({ health: "STALE", summary, lastAttemptAt: startedAt, lastErrorAt: startedAt, lastErrorReason: "Read-only account snapshot is stale or has an unsafe timestamp", refreshCount: this.state.refreshCount + 1, errorCount: this.state.errorCount + 1 });
        this.recordEventSafely("ACCOUNT_SNAPSHOT_STALE", startedAt, "Read-only account snapshot is stale", ["ACCOUNT_DATA_STALE"]);
        return;
      }
      this.state = Object.freeze({ health: "CONNECTED", summary, lastAttemptAt: startedAt, refreshCount: this.state.refreshCount + 1, errorCount: this.state.errorCount });
      if (!wasConnected) this.recordEventSafely("CONNECTION_ESTABLISHED", startedAt, "Read-only account source connected", ["CONNECTION_ESTABLISHED"]);
      this.recordEventSafely("ACCOUNT_REFRESH", fetchedAt, "Read-only account snapshot refreshed", ["ACCOUNT_REFRESH"]);
    } catch (error) {
      const malformedResponse = error instanceof SyntaxError || (error instanceof Error && error.message === "READ_ONLY_SUMMARY_INVALID");
      const health: MonitorHealth = malformedResponse ? "RELAY_ERROR" : "OFFLINE";
      const reason = malformedResponse ? "Read-only relay returned an invalid account snapshot" : "Read-only relay request failed";
      this.state = Object.freeze({ health, ...(this.state.summary == null ? {} : { summary: this.state.summary }), lastAttemptAt: startedAt, lastErrorAt: startedAt, lastErrorReason: reason, refreshCount: this.state.refreshCount + 1, errorCount: this.state.errorCount + 1 });
      this.recordFailureEvent(health, startedAt, wasConnected);
    }
  }

  private recordFailureEvent(health: MonitorHealth, at: number, wasConnected: boolean): void {
    if (wasConnected) this.recordEventSafely("CONNECTION_LOST", at, "Read-only account source disconnected", ["CONNECTION_LOST"]);
    if (health === "AUTH_ERROR") this.recordEventSafely("AUTH_FAILURE", at, "Read-only relay authorization failed", ["AUTH_FAILURE"]);
    else this.recordEventSafely("RELAY_FAILURE", at, "Read-only relay did not provide a current account snapshot", ["RELAY_FAILURE"]);
  }

  private recordEventSafely(eventType: RealReadOnlyEvent["eventType"], at: number, reason: string, reasonCodes: readonly string[]): void {
    try {
      this.recordEvent?.(Object.freeze({
        id: eventId(eventType, at),
        sequence: 1,
        mode: "REAL_READ_ONLY",
        eventType,
        occurredAt: at,
        reason,
        reasonCodes: Object.freeze([...reasonCodes]),
      }));
    } catch { /* evidence recording must not change the read-only monitor result */ }
  }

  public getReadinessObservations(now = this.now()): Readonly<{
    realAccountMonitor: LiveReadinessSourceObservation<RealAccountMonitorHealth>;
    accountFingerprint: LiveReadinessSourceObservation<string>;
  }> {
    const health = currentHealth(this.state, now);
    const observedAt = isoAt(this.state.lastAttemptAt);
    const healthFreshness = health === "CONNECTED" ? "FRESH" as const : health === "UNKNOWN" || health === "NOT_CONFIGURED" ? "UNKNOWN" as const : "STALE" as const;
    const fingerprintFreshness = health === "CONNECTED" && this.state.summary != null ? "FRESH" as const : this.state.summary == null ? "UNKNOWN" as const : "STALE" as const;
    return Object.freeze({
      realAccountMonitor: Object.freeze({ value: health === "NOT_CONFIGURED" ? "UNKNOWN" as const : health, freshness: healthFreshness, ...(observedAt == null ? {} : { observedAt }), ...(this.state.summary == null ? {} : { fingerprint: this.state.summary.accountFingerprint }) }),
      accountFingerprint: Object.freeze({ value: this.state.summary?.accountFingerprint ?? "", freshness: fingerprintFreshness, ...(this.state.summary == null ? {} : { observedAt: this.state.summary.fetchedAt, fingerprint: this.state.summary.accountFingerprint }) }),
    });
  }

  public getObservabilitySnapshot(events: readonly RealReadOnlyEvent[] = []): RealReadOnlyObservabilitySnapshot {
    const now = this.now();
    const health = currentHealth(this.state, now);
    const code = connectionCode(health);
    const summary = this.state.summary;
    const observedAt = summary == null ? null : Date.parse(summary.fetchedAt);
    const successfulAt = observedAt != null && Number.isSafeInteger(observedAt) ? observedAt : null;
    const errorAt = this.state.lastErrorAt ?? null;
    const freshness = health === "CONNECTED" ? "FRESH" as const : health === "STALE" ? "STALE" as const : summary == null ? "UNKNOWN" as const : "STALE" as const;
    const errorReason = this.state.lastErrorReason ?? null;
    const blockers = [
      ...(health === "CONNECTED" ? [] : [health === "NOT_CONFIGURED" ? "READ_ONLY_SOURCE_NOT_CONFIGURED" : "READ_ONLY_ACCOUNT_SOURCE_UNAVAILABLE"]),
      "READ_ONLY_RECONCILIATION_UNKNOWN",
    ];
    const alerts: RealReadOnlyObservabilitySnapshot["alerts"] = health === "CONNECTED" || health === "NOT_CONFIGURED" || health === "UNKNOWN" ? [] : Object.freeze([Object.freeze({
      code: health === "STALE" ? "ACCOUNT_DATA_STALE" as const : health === "AUTH_ERROR" ? "AUTH_FAILURE" as const : health === "OFFLINE" ? "BROKER_DISCONNECTED" as const : "RELAY_FAILURE" as const,
      severity: health === "STALE" || health === "AUTH_ERROR" ? "CRITICAL" as const : "WARNING" as const,
      raisedAt: errorAt ?? now,
      reason: errorReason ?? "Read-only account source is unavailable",
    })]);
    return Object.freeze({
      schemaVersion: 1,
      mode: "REAL_READ_ONLY",
      readOnly: true,
      liveAuthority: "NONE",
      productionMutationAllowed: false,
      aiAuthority: "ZERO_AUTHORITY",
      runtimeStatus: runtimeStatus(health),
      generatedAt: now,
      connection: Object.freeze({ code, connected: code === "CONNECTED", lastSuccessfulRefreshAt: successfulAt, lastErrorAt: errorAt, lastErrorReason: errorReason }),
      freshness,
      account: Object.freeze({
        maskedAccountReference: summary?.maskedAccountReference ?? null,
        observedAt,
        observedCashKrw: summary?.cash.available ?? null,
        observedLockedKrw: summary?.cash.locked ?? null,
        observedAssets: Object.freeze((summary?.assets ?? []).map((asset) => Object.freeze({ ...asset }))),
        openOrderCount: null,
      }),
      reconciliation: Object.freeze({ status: "UNKNOWN", observedAt: null, reason: "No canonical REAL_READ_ONLY reconciliation baseline is connected to this runtime", changedCurrencies: Object.freeze([]), openOrderDifferenceCount: null }),
      credentialReadiness: Object.freeze({ configured: summary != null, provider: summary == null ? null : "UPBIT", maskedCredentialHint: summary?.maskedAccountReference ?? null }),
      blockers: Object.freeze(blockers),
      alerts,
      events: Object.freeze([...events]),
      counters: Object.freeze({ refreshCount: this.state.refreshCount, errorCount: this.state.errorCount, reconciliationCount: 0, orderMutationCount: 0, withdrawalCount: 0, transferCount: 0, cashMutationCount: 0, positionMutationCount: 0 }),
    });
  }
}

export function createRealReadOnlyRuntimeMonitorFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  dependencies: Omit<RealReadOnlyRuntimeMonitorOptions, "token"> = {},
): RealReadOnlyRuntimeMonitor {
  return new RealReadOnlyRuntimeMonitor({ ...dependencies, token: env.NUSA_API_TOKEN });
}
