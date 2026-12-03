import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { paperTradingDayKey } from "./paperTradingDay";

/**
 * CP2 (WO-RISK-20261202-COMMISSIONING-CP2-AUTHORITY-AND-BOUNDARY): the commissioning authority.
 *
 * It only READS a grant file that the controller (CP1) wrote and decides whether ONE small PAPER order may be asked of the commissioning
 * account. It never writes, extends, renews or creates a grant, never produces or imitates a statistical PERMIT, and holds no exchange
 * client or network code (a source-pin test fails if it does). Every unknown input fails closed. With no grant file the answer is NO_GRANT,
 * so today's behaviour is unchanged.
 */

export const COMMISSIONING_GRANT_DIR = "/run/nusa-commissioning";
export const COMMISSIONING_NONCE_NAME = "commissioning-nonce";
export const COMMISSIONING_CLASS = "COMMISSIONING";
/** CP6: a CLOSED allow-list of exactly two markets. A grant names ONE of them; nothing else ("ALL", a list, a wildcard, other case or padding, KRW-ETH) is a market. */
export const COMMISSIONING_MARKETS = Object.freeze(["KRW-BTC", "KRW-XRP"] as const);
export type CommissioningMarket = (typeof COMMISSIONING_MARKETS)[number];
export const isCommissioningMarket = (value: unknown): value is CommissioningMarket => typeof value === "string" && (COMMISSIONING_MARKETS as readonly string[]).includes(value);
export const COMMISSIONING_MAX_TTL_MS = 24 * 3_600_000;
/** After expiry only closing SELLs, for at most this long. */
export const COMMISSIONING_CLOSE_WINDOW_MS = 24 * 3_600_000;
/** A grant seen for the first time more than this long after issuedAt is not accepted (the high-water mark may have been lost). */
export const COMMISSIONING_FIRST_SIGHT_WINDOW_MS = 5 * 60_000;
const MAX_NOTIONAL_KRW = 10_000;
const MIN_NOTIONAL_KRW = 5_050;
const MAX_ORDERS = 4;
const MAX_GRANT_FILE_BYTES = 16_384;
/**
 * The cap is checked against the tick price, but the simulator fills at the quote plus slippage and a fee. The check therefore keeps this
 * documented headroom (1 %, far above the simulator's few basis points): quantity x price x 1.01 must stay within the grant's cap.
 */
export const COMMISSIONING_NOTIONAL_HEADROOM = 0.01;

export type GrantRefusal = "NO_GRANT" | "EXPIRED" | "BUILD_MISMATCH" | "GRANT_INTEGRITY" | "CLOCK";
export type DecisionRefusal = "CAP_NOTIONAL" | "CAP_COUNT" | "CAP_MARKET" | "CAP_OPEN_POSITION" | "NOT_BASELINE_STRATEGY" | "NOT_BASELINE_SPECIFICATION" | "KILL_SWITCH" | "RISK_NOT_ALLOW" | "EXPIRED";

export interface GrantCaps {
  readonly market: string; readonly strategyId: string; readonly strategyParameterHash: string; readonly maxOrderNotionalKrw: number;
  readonly maxOrdersPerKstDay: number; readonly maxOrdersPerGrant: number; readonly maxOpenPositions: number;
}
export interface CommissioningGrant {
  readonly class: "COMMISSIONING"; readonly grantId: string; readonly buildSha: string; readonly bootId: string; readonly nonce: string;
  readonly issuedAt: number; readonly expiresAt: number; readonly caps: GrantCaps; readonly ownerApprovalRef: string; readonly fileSha256: string;
}
/** What the file system says about the grant file, read from the SAME file descriptor that produced the bytes. */
export interface GrantFileFacts { readonly isFile: boolean; readonly uid: number; readonly mode: number; readonly readOnlyMount: boolean }

export type GrantVerdict =
  | { readonly ok: true; readonly grant: CommissioningGrant; readonly phase: "ACTIVE" | "CLOSE_ONLY" }
  | { readonly ok: false; readonly code: GrantRefusal };

function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const GRANT_FIELDS = ["bootId", "buildSha", "caps", "class", "expiresAt", "fileSha256", "grantId", "issuedAt", "nonce", "ownerApprovalRef"].join();
const CAPS_FIELDS = ["market", "maxOpenPositions", "maxOrderNotionalKrw", "maxOrdersPerGrant", "maxOrdersPerKstDay", "strategyId", "strategyParameterHash"].join();
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;

/** The file mode must forbid group/other write and the owner must be root. */
function factsOk(facts: GrantFileFacts | null | undefined): boolean {
  return facts != null && facts.isFile === true && facts.uid === 0 && Number.isInteger(facts.mode) && (facts.mode & 0o022) === 0 && facts.readOnlyMount === true;
}

function parseGrant(text: string): CommissioningGrant | null {
  let o: unknown;
  try { o = JSON.parse(text); } catch { return null; }
  if (!isObject(o) || Object.keys(o).sort().join() !== GRANT_FIELDS) return null;
  const { fileSha256, ...rest } = o;
  if (o.class !== COMMISSIONING_CLASS || typeof fileSha256 !== "string" || fileSha256 !== sha256(canonicalJson(rest)) || text !== `${canonicalJson(o)}\n`) return null;
  const caps = o.caps;
  if (!isObject(caps) || Object.keys(caps).sort().join() !== CAPS_FIELDS) return null;
  if (!nonEmpty(o.grantId) || !/^[A-Za-z0-9._-]{1,100}$/.test(o.grantId) || !/^[0-9a-f]{40,64}$/.test(String(o.buildSha)) || !nonEmpty(o.bootId) || !nonEmpty(o.nonce) || !nonEmpty(o.ownerApprovalRef)) return null;
  if (!isTime(o.issuedAt) || !isTime(o.expiresAt) || o.expiresAt < o.issuedAt || o.expiresAt - o.issuedAt > COMMISSIONING_MAX_TTL_MS) return null;
  if (!isCommissioningMarket(caps.market) || !nonEmpty(caps.strategyId) || !/^[0-9a-f]{64}$/.test(String(caps.strategyParameterHash))) return null;
  const closeOnly = o.expiresAt === o.issuedAt;
  const notional = caps.maxOrderNotionalKrw;
  if (typeof notional !== "number" || !Number.isSafeInteger(notional)) return null;
  // A close-only grant caps nothing to open with: 0 means "no opening order", never "uncapped".
  if (closeOnly ? notional !== 0 : notional < MIN_NOTIONAL_KRW || notional > MAX_NOTIONAL_KRW) return null;
  const perDay = caps.maxOrdersPerKstDay; const perGrant = caps.maxOrdersPerGrant;
  if (typeof perDay !== "number" || !Number.isSafeInteger(perDay) || perDay < 1 || perDay > MAX_ORDERS) return null;
  if (typeof perGrant !== "number" || !Number.isSafeInteger(perGrant) || perGrant < 1 || perGrant > MAX_ORDERS) return null;
  if (caps.maxOpenPositions !== 1) return null;
  return Object.freeze({ ...(o as unknown as CommissioningGrant), caps: Object.freeze({ ...(caps as unknown as GrantCaps) }) });
}

/**
 * Pure verification of one grant file. `clockMarkMs` is the monotonic high-water mark of the time this cloud has seen for the grant
 * (null/undefined means none is known and is judged by the caller). Any mismatch means no authority.
 */
export function verifyGrant(
  fileBytes: Uint8Array | null | undefined, fileFacts: GrantFileFacts | null | undefined, now: number, runningBuildSha: string,
  bootId: string | null | undefined, nonceRecord: string | null | undefined, clockMarkMs?: number | null
): GrantVerdict {
  if (fileBytes == null) return { ok: false, code: "NO_GRANT" };
  if (!Number.isSafeInteger(now) || now <= 0) return { ok: false, code: "CLOCK" };
  if (typeof clockMarkMs === "number" && (!Number.isFinite(clockMarkMs) || now < clockMarkMs)) return { ok: false, code: "CLOCK" };
  if (!factsOk(fileFacts) || fileBytes.length === 0 || fileBytes.length > MAX_GRANT_FILE_BYTES) return { ok: false, code: "GRANT_INTEGRITY" };
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(fileBytes); } catch { return { ok: false, code: "GRANT_INTEGRITY" }; }
  const grant = parseGrant(text);
  if (grant == null) return { ok: false, code: "GRANT_INTEGRITY" };
  if (typeof bootId !== "string" || bootId.length === 0 || grant.bootId !== bootId) return { ok: false, code: "GRANT_INTEGRITY" };
  if (typeof nonceRecord !== "string" || nonceRecord.trim() !== grant.nonce) return { ok: false, code: "GRANT_INTEGRITY" };
  if (typeof runningBuildSha !== "string" || runningBuildSha.length === 0 || grant.buildSha !== runningBuildSha) return { ok: false, code: "BUILD_MISMATCH" };
  if (now < grant.issuedAt) return { ok: false, code: "CLOCK" };
  if (now <= grant.expiresAt) return { ok: true, grant, phase: "ACTIVE" };
  if (now <= grant.expiresAt + COMMISSIONING_CLOSE_WINDOW_MS) return { ok: true, grant, phase: "CLOSE_ONLY" };
  return { ok: false, code: "EXPIRED" };
}

// ---- the order decision ---------------------------------------------------------------------------------------------------------

export interface CommissioningOrderRequest {
  readonly decisionId: string; readonly strategyId: string; readonly market: string; readonly side: "BUY" | "SELL";
  readonly quantity: number; readonly price: number; readonly now: number; readonly killSwitchActive: boolean;
  /** CP8: the specification hash of the binding the order came from. Absent or different from the pinned one is refused (fail closed). */
  readonly strategyParameterHash?: string;
}
export interface CommissioningAccountView { readonly heldQuantity: number; readonly openPositions: number }
export interface CommissioningCounters { readonly inGrant: number; readonly inKstDay: number }
export type CommissioningDecision = { readonly ok: true; readonly reserve: boolean } | { readonly ok: false; readonly code: DecisionRefusal };

const refuse = (code: DecisionRefusal): CommissioningDecision => ({ ok: false, code });
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** `riskDecision` is "PENDING" before the risk gate ran and must be exactly "ALLOW" at the reservation. Pure; unknown input is refused. */
export function decideCommissioningOrder(
  grant: CommissioningGrant, phase: "ACTIVE" | "CLOSE_ONLY", request: CommissioningOrderRequest, account: CommissioningAccountView,
  counters: CommissioningCounters, riskDecision: string
): CommissioningDecision {
  if (!positive(request.quantity) || !positive(request.price) || (request.side !== "BUY" && request.side !== "SELL") || typeof request.market !== "string") return refuse("RISK_NOT_ALLOW");
  if (request.killSwitchActive !== false) return refuse("KILL_SWITCH");
  if (request.market !== grant.caps.market) return refuse("CAP_MARKET");
  if (request.strategyId !== grant.caps.strategyId) return refuse("NOT_BASELINE_STRATEGY");
  if (request.strategyParameterHash !== grant.caps.strategyParameterHash) return refuse("NOT_BASELINE_SPECIFICATION");
  if (!(Number.isFinite(account.heldQuantity) && account.heldQuantity >= 0 && Number.isSafeInteger(account.openPositions) && account.openPositions >= 0)) return refuse("CAP_OPEN_POSITION");
  if (phase === "CLOSE_ONLY") {
    if (request.side !== "SELL") return refuse("EXPIRED");
    if (!(account.heldQuantity > 0 && request.quantity <= account.heldQuantity + 1e-8)) return refuse("CAP_OPEN_POSITION");
    if (riskDecision !== "PENDING" && riskDecision !== "ALLOW") return refuse("RISK_NOT_ALLOW");
    return { ok: true, reserve: false };
  }
  if (request.side === "BUY") {
    if (!(request.quantity * request.price * (1 + COMMISSIONING_NOTIONAL_HEADROOM) <= grant.caps.maxOrderNotionalKrw)) return refuse("CAP_NOTIONAL");
    if (account.openPositions >= grant.caps.maxOpenPositions) return refuse("CAP_OPEN_POSITION");
  } else if (!(account.heldQuantity > 0 && request.quantity <= account.heldQuantity + 1e-8)) {
    return refuse("CAP_OPEN_POSITION");
  }
  if (!(counters.inGrant < grant.caps.maxOrdersPerGrant && counters.inKstDay < grant.caps.maxOrdersPerKstDay)) return refuse("CAP_COUNT");
  if (riskDecision !== "PENDING" && riskDecision !== "ALLOW") return refuse("RISK_NOT_ALLOW");
  return { ok: true, reserve: true };
}

// ---- reservations ---------------------------------------------------------------------------------------------------------------

export interface ReserveRequest { readonly grantId: string; readonly commandId: string; readonly kstDay: string; readonly reservedAt: number; readonly maxPerGrant: number; readonly maxPerDay: number }
export type ReserveResult = { readonly ok: true; readonly reused: boolean } | { readonly ok: false; readonly code: "CAP_COUNT" };
/** One slot per intent command id: a continuation of a partly filled order reuses its slot. A slot is never released. */
export interface CommissioningReservationStore {
  has(grantId: string, commandId: string): boolean;
  counts(grantId: string, kstDay: string): CommissioningCounters;
  reserve(request: ReserveRequest): ReserveResult;
}

export class InMemoryCommissioningReservationStore implements CommissioningReservationStore {
  private readonly rows = new Map<string, { grantId: string; kstDay: string }>();
  public has(grantId: string, commandId: string): boolean { return this.rows.has(`${grantId}\u0000${commandId}`); }
  public counts(grantId: string, kstDay: string): CommissioningCounters {
    const all = [...this.rows.values()];
    return { inGrant: all.filter((r) => r.grantId === grantId).length, inKstDay: all.filter((r) => r.kstDay === kstDay).length };
  }
  public reserve(r: ReserveRequest): ReserveResult {
    if (this.has(r.grantId, r.commandId)) return { ok: true, reused: true };
    const c = this.counts(r.grantId, r.kstDay);
    if (!(c.inGrant < r.maxPerGrant && c.inKstDay < r.maxPerDay)) return { ok: false, code: "CAP_COUNT" };
    this.rows.set(`${r.grantId}\u0000${r.commandId}`, { grantId: r.grantId, kstDay: r.kstDay });
    return { ok: true, reused: false };
  }
}

/** The minimal database surface the durable store needs (the storage package's SqliteDatabase satisfies it). */
export interface ReservationDatabase {
  readonly connection: { exec(sql: string): void; prepare(sql: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } };
  transaction<T>(fn: () => T): T;
}
/** Durable slots, keyed by grant id: a crash between the check and the fill leaves the slot counted. The table is not an evidence store. */
export class SqliteCommissioningReservationStore implements CommissioningReservationStore {
  public constructor(private readonly db: ReservationDatabase) {
    db.connection.exec("CREATE TABLE IF NOT EXISTS cloud_commissioning_reservations (grant_id TEXT NOT NULL, command_id TEXT NOT NULL, kst_day TEXT NOT NULL, reserved_at INTEGER NOT NULL, PRIMARY KEY (grant_id, command_id))");
  }
  private count(sql: string, ...args: unknown[]): number { return Number((this.db.connection.prepare(sql).get(...args) as { n?: number } | undefined)?.n ?? Number.NaN); }
  public has(grantId: string, commandId: string): boolean { return this.count("SELECT COUNT(*) AS n FROM cloud_commissioning_reservations WHERE grant_id = ? AND command_id = ?", grantId, commandId) > 0; }
  public counts(grantId: string, kstDay: string): CommissioningCounters {
    return { inGrant: this.count("SELECT COUNT(*) AS n FROM cloud_commissioning_reservations WHERE grant_id = ?", grantId), inKstDay: this.count("SELECT COUNT(*) AS n FROM cloud_commissioning_reservations WHERE kst_day = ?", kstDay) };
  }
  public reserve(r: ReserveRequest): ReserveResult {
    return this.db.transaction(() => {
      if (this.has(r.grantId, r.commandId)) return { ok: true as const, reused: true };
      const c = this.counts(r.grantId, r.kstDay);
      if (!(c.inGrant < r.maxPerGrant && c.inKstDay < r.maxPerDay)) return { ok: false as const, code: "CAP_COUNT" as const };
      this.db.connection.prepare("INSERT INTO cloud_commissioning_reservations (grant_id, command_id, kst_day, reserved_at) VALUES (?, ?, ?, ?)").run(r.grantId, r.commandId, r.kstDay, r.reservedAt);
      return { ok: true as const, reused: false };
    });
  }
}

// ---- reading the grant (injected file system and clock) -------------------------------------------------------------------------

export interface GrantFileRead { readonly bytes: Uint8Array; readonly facts: GrantFileFacts }
export interface GrantFs {
  /** Names in the directory. Throws ENOENT/ENOTDIR when it does not exist. */
  listDir(dir: string): readonly string[];
  /** Opens the file ONCE and reads its facts (fstat) and bytes from that same descriptor. Throws when it cannot be read. */
  readFile(path: string): GrantFileRead;
}
export interface ClockMarkStore { read(): { grantId: string; seenAt: number } | null | "UNREADABLE"; write(mark: { grantId: string; seenAt: number }): boolean }
export interface CommissioningAuthorityDeps {
  readonly fs: GrantFs; readonly now: () => number; readonly runningBuildSha: string; readonly readBootId: () => string; readonly marks: ClockMarkStore; readonly grantDir?: string;
}
export type AuthorityState =
  | { readonly ok: true; readonly grant: CommissioningGrant; readonly phase: "ACTIVE" | "CLOSE_ONLY"; readonly now: number }
  | { readonly ok: false; readonly code: GrantRefusal };

export class CommissioningAuthority {
  private readonly dir: string;
  public constructor(private readonly deps: CommissioningAuthorityDeps) { this.dir = deps.grantDir ?? COMMISSIONING_GRANT_DIR; }

  /** Reads and verifies the grant now. Every call re-reads the file (a swapped file is seen), and never writes the grant. */
  public current(): AuthorityState {
    let now: number;
    try { now = this.deps.now(); } catch { return { ok: false, code: "CLOCK" }; }
    if (!Number.isSafeInteger(now) || now <= 0) return { ok: false, code: "CLOCK" };
    let names: readonly string[];
    try { names = this.deps.fs.listDir(this.dir); }
    catch (e) { return { ok: false, code: (e as NodeJS.ErrnoException | null)?.code === "ENOENT" ? "NO_GRANT" : "GRANT_INTEGRITY" }; }
    const grantNames = names.filter((n) => /^\.?grant-/.test(n) || /^\.?commissioning-nonce/.test(n)).filter((n) => /^\.?grant-/.test(n));
    if (grantNames.length === 0) return { ok: false, code: "NO_GRANT" };
    if (grantNames.length !== 1 || !/^grant-[A-Za-z0-9._-]{1,100}\.json$/.test(grantNames[0]!)) return { ok: false, code: "GRANT_INTEGRITY" };
    let file: GrantFileRead;
    try { file = this.deps.fs.readFile(nodePath.posix.join(this.dir, grantNames[0]!)); } catch { return { ok: false, code: "GRANT_INTEGRITY" }; }
    let nonce: string | null = null;
    try {
      const n = this.deps.fs.readFile(nodePath.posix.join(this.dir, COMMISSIONING_NONCE_NAME));
      nonce = factsOk(n.facts) ? new TextDecoder().decode(n.bytes) : null;
    } catch { nonce = null; }
    let boot: string | null = null;
    try { boot = this.deps.readBootId(); } catch { boot = null; }
    let mark = this.deps.marks.read();
    if (mark === "UNREADABLE") return { ok: false, code: "CLOCK" };
    // The mark belongs to a grant. A grant with no mark is accepted only close to its issuance (the mark may have been lost with a restart).
    const early = verifyGrant(file.bytes, file.facts, now, this.deps.runningBuildSha, boot, nonce, mark?.seenAt ?? null);
    if (!early.ok) return early;
    if (mark == null || mark.grantId !== early.grant.grantId) {
      if (now - early.grant.issuedAt > COMMISSIONING_FIRST_SIGHT_WINDOW_MS && !(early.phase === "CLOSE_ONLY")) return { ok: false, code: "NO_GRANT" };
      if (early.phase === "CLOSE_ONLY" && now - early.grant.expiresAt > COMMISSIONING_FIRST_SIGHT_WINDOW_MS) return { ok: false, code: "NO_GRANT" };
      mark = null;
    }
    if (mark == null || now > mark.seenAt) {
      if (!this.deps.marks.write({ grantId: early.grant.grantId, seenAt: now })) return { ok: false, code: "CLOCK" };
    }
    return { ok: true, grant: early.grant, phase: early.phase, now };
  }
}

// ---- the port the boundary uses -------------------------------------------------------------------------------------------------

export interface CommissioningStamp { readonly permitClass: "COMMISSIONING"; readonly grantId: string; readonly fileSha256: string; readonly phase: "ACTIVE" | "CLOSE_ONLY" }
export type CommissioningAuthorization =
  | { readonly ok: true; readonly stamp: CommissioningStamp; readonly reserve: boolean }
  /** `verified` false: no valid grant (the caller reports today's ABSENT refusal, unchanged). true: a valid grant refused this order. */
  | { readonly ok: false; readonly verified: boolean; readonly code: GrantRefusal | DecisionRefusal };

export interface CommissioningOrderPortDeps {
  readonly authority: CommissioningAuthority; readonly reservations: CommissioningReservationStore;
  /** The commissioning account's view for the market (an unopened account is an empty view). May throw; a throw refuses. */
  readonly readAccount: (market: string) => CommissioningAccountView;
}
export class CommissioningOrderPort {
  public constructor(private readonly deps: CommissioningOrderPortDeps) {}

  private view(market: string): CommissioningAccountView | null { try { return this.deps.readAccount(market); } catch { return null; } }

  /** Before the risk gate. Takes no slot. */
  public authorize(request: CommissioningOrderRequest): CommissioningAuthorization {
    const state = this.deps.authority.current();
    if (!state.ok) return { ok: false, verified: false, code: state.code };
    const view = this.view(request.market);
    if (view == null) return { ok: false, verified: true, code: "CAP_OPEN_POSITION" };
    const day = paperTradingDayKey(state.now);
    // An order that already holds its slot is being CONTINUED (a part fill): it neither takes another slot nor counts against itself as the open position.
    const own = this.deps.reservations.has(state.grant.grantId, request.decisionId);
    const counters = own ? { inGrant: 0, inKstDay: 0 } : this.deps.reservations.counts(state.grant.grantId, day);
    const decision = decideCommissioningOrder(state.grant, state.phase, request, own && request.side === "BUY" ? { ...view, openPositions: 0 } : view, counters, "PENDING");
    if (!decision.ok) return { ok: false, verified: true, code: decision.code };
    return { ok: true, reserve: decision.reserve, stamp: Object.freeze({ permitClass: "COMMISSIONING" as const, grantId: state.grant.grantId, fileSha256: state.grant.fileSha256, phase: state.phase }) };
  }

  /**
   * After the risk gate returned `riskDecision` and immediately before the simulator. Re-reads and re-verifies the grant (a file swapped since
   * authorize is refused), decides again with the real risk answer and, only then, takes the slot. A rejected or part-filled order keeps it.
   */
  public reserve(authorization: CommissioningAuthorization & { ok: true }, request: CommissioningOrderRequest, riskDecision: string): CommissioningAuthorization {
    const state = this.deps.authority.current();
    if (!state.ok) return { ok: false, verified: false, code: state.code };
    if (state.grant.grantId !== authorization.stamp.grantId || state.grant.fileSha256 !== authorization.stamp.fileSha256) return { ok: false, verified: true, code: "GRANT_INTEGRITY" };
    const view = this.view(request.market);
    if (view == null) return { ok: false, verified: true, code: "CAP_OPEN_POSITION" };
    const day = paperTradingDayKey(state.now);
    const own = this.deps.reservations.has(state.grant.grantId, request.decisionId);
    const counters = own ? { inGrant: 0, inKstDay: 0 } : this.deps.reservations.counts(state.grant.grantId, day);
    const decision = decideCommissioningOrder(state.grant, state.phase, request, own && request.side === "BUY" ? { ...view, openPositions: 0 } : view, counters, riskDecision);
    if (!decision.ok) return { ok: false, verified: true, code: decision.code };
    if (decision.reserve) {
      let r: ReserveResult;
      try { r = this.deps.reservations.reserve({ grantId: state.grant.grantId, commandId: request.decisionId, kstDay: day, reservedAt: state.now, maxPerGrant: state.grant.caps.maxOrdersPerGrant, maxPerDay: state.grant.caps.maxOrdersPerKstDay }); }
      catch { return { ok: false, verified: true, code: "CAP_COUNT" }; }
      if (!r.ok) return { ok: false, verified: true, code: "CAP_COUNT" };
    }
    return { ok: true, reserve: decision.reserve, stamp: Object.freeze({ permitClass: "COMMISSIONING" as const, grantId: state.grant.grantId, fileSha256: state.grant.fileSha256, phase: state.phase }) };
  }
}

// ---- production adapters --------------------------------------------------------------------------------------------------------

/** True only when the mount holding `dir` is mounted read-only according to the kernel's mount table. Unreadable means false (fail closed). */
export function mountIsReadOnly(dir: string, mountInfo: string): boolean {
  let best: { mountPoint: string; ro: boolean } | null = null;
  for (const line of mountInfo.split("\n")) {
    const parts = line.split(" ");
    const dash = parts.indexOf("-");
    if (parts.length < 7 || dash < 6) continue;
    const mountPoint = (parts[4] ?? "").replace(/\\040/g, " ");
    if (!(dir === mountPoint || dir.startsWith(mountPoint.endsWith("/") ? mountPoint : `${mountPoint}/`))) continue;
    const ro = (parts[5] ?? "").split(",").includes("ro") && (parts[dash + 3] ?? "").split(",").includes("ro");
    if (best == null || mountPoint.length >= best.mountPoint.length) best = { mountPoint, ro };
  }
  return best?.ro === true;
}

/** Real file system: opens once with O_NOFOLLOW and takes owner, mode and bytes from that one descriptor. */
export const nodeGrantFs: GrantFs = Object.freeze({
  listDir: (dir: string) => nodeFs.readdirSync(dir),
  readFile: (path: string): GrantFileRead => {
    const fd = nodeFs.openSync(path, nodeFs.constants.O_RDONLY | nodeFs.constants.O_NOFOLLOW | nodeFs.constants.O_NONBLOCK);
    try {
      const st = nodeFs.fstatSync(fd);
      let readOnlyMount = false;
      try { readOnlyMount = mountIsReadOnly(nodePath.posix.dirname(path), nodeFs.readFileSync("/proc/self/mountinfo", "utf8")); } catch { readOnlyMount = false; }
      const facts: GrantFileFacts = { isFile: st.isFile(), uid: st.uid, mode: st.mode & 0o7777, readOnlyMount };
      if (!st.isFile() || st.size > MAX_GRANT_FILE_BYTES) return { bytes: new Uint8Array(0), facts };
      const buf = Buffer.alloc(st.size);
      let off = 0;
      while (off < buf.length) { const n = nodeFs.readSync(fd, buf, off, buf.length - off, off); if (n <= 0) break; off += n; }
      return { bytes: new Uint8Array(buf.subarray(0, off)), facts };
    } finally { nodeFs.closeSync(fd); }
  }
});

/** The kernel boot id; an unreadable value throws, which the authority treats as GRANT_INTEGRITY. */
export const readKernelBootId = (): string => nodeFs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

/** The cloud's own monotonic high-water mark, persisted by atomic rename so a restart keeps it. Never the grant file. */
export function fileClockMarkStore(path: string): ClockMarkStore {
  return {
    read: () => {
      let text: string;
      try { text = nodeFs.readFileSync(path, "utf8"); } catch (e) { return (e as NodeJS.ErrnoException | null)?.code === "ENOENT" ? null : "UNREADABLE"; }
      try {
        const o = JSON.parse(text) as { grantId?: unknown; seenAt?: unknown };
        return typeof o.grantId === "string" && typeof o.seenAt === "number" && Number.isSafeInteger(o.seenAt) ? { grantId: o.grantId, seenAt: o.seenAt } : "UNREADABLE";
      } catch { return "UNREADABLE"; }
    },
    write: (mark) => {
      try { const tmp = `${path}.tmp`; nodeFs.writeFileSync(tmp, JSON.stringify(mark), { mode: 0o600 }); nodeFs.renameSync(tmp, path); return true; } catch { return false; }
    }
  };
}
