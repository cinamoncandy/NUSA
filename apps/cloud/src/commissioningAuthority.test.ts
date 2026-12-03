import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  COMMISSIONING_MARKETS, CommissioningAuthority, CommissioningOrderPort, InMemoryCommissioningReservationStore, SqliteCommissioningReservationStore, decideCommissioningOrder, mountIsReadOnly, verifyGrant,
  type ClockMarkStore, type CommissioningGrant, type CommissioningOrderRequest, type GrantFileFacts, type GrantFs
} from "./commissioningAuthority";
import { SqliteDatabase } from "../../../packages/storage/src/index";

// ---- fixtures: an independent reading of the grant_file_contract (the controller's own writer is exercised in tests/commissioning-authority-grant-fixture.test.js)
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);
const BUILD = "a".repeat(40);
const NOW = Date.UTC(2026, 11, 2, 3, 0, 0);
const HOUR = 3_600_000;
const GOOD_FACTS: GrantFileFacts = { isFile: true, uid: 0, mode: 0o400, readOnlyMount: true };
const baseBody = () => ({
  bootId: "boot-A", buildSha: BUILD, caps: { market: "KRW-BTC", maxOpenPositions: 1, maxOrderNotionalKrw: 10_000, maxOrdersPerGrant: 4, maxOrdersPerKstDay: 4, strategyId: "baseline-v1", strategyParameterHash: "c".repeat(64) },
  class: "COMMISSIONING", expiresAt: NOW + 24 * HOUR, grantId: "g1", issuedAt: NOW, nonce: "nonce-1", ownerApprovalRef: "OWNER-20261202-abcd"
});
type Body = ReturnType<typeof baseBody> & Record<string, unknown>;
const fileText = (body: Record<string, unknown>): string => `${canon({ ...body, fileSha256: createHash("sha256").update(canon(body)).digest("hex") })}\n`;
const bytes = (text: string) => new TextEncoder().encode(text);
const mod = (f: (b: Body) => void): Body => { const b = JSON.parse(JSON.stringify(baseBody())) as Body; f(b); return b; };
const verify = (body: Record<string, unknown> | string, o: { facts?: GrantFileFacts | null; now?: number; build?: string; boot?: string | null; nonce?: string | null; mark?: number | null } = {}) =>
  verifyGrant(bytes(typeof body === "string" ? body : fileText(body)), o.facts === undefined ? GOOD_FACTS : o.facts, o.now ?? NOW + HOUR, o.build ?? BUILD, o.boot === undefined ? "boot-A" : o.boot, o.nonce === undefined ? "nonce-1\n" : o.nonce, o.mark);
const code = (v: ReturnType<typeof verifyGrant>) => (v.ok ? "OK" : v.code);

test("a good grant is accepted ACTIVE; a grant with the nonce record and boot id of the controller is the only way in", () => {
  const v = verify(baseBody());
  assert.equal(v.ok && v.phase, "ACTIVE");
});

test("NO_GRANT, EXPIRED, BUILD_MISMATCH: each fires on demand", () => {
  assert.equal(code(verifyGrant(null, null, NOW, BUILD, "boot-A", "n")), "NO_GRANT");
  assert.equal(code(verify(baseBody(), { now: NOW + 48 * HOUR + 1 })), "EXPIRED", "more than 24 h after expiry");
  assert.equal(code(verify(baseBody(), { build: "b".repeat(40) })), "BUILD_MISMATCH");
  assert.equal(code(verify(baseBody(), { build: "" })), "BUILD_MISMATCH", "an unknown running build is a mismatch");
});

test("GRANT_INTEGRITY: tampered byte, partial write, wrong class, owner, mode, mount, not a file, empty, extra or missing field, boot id, nonce", () => {
  const good = fileText(baseBody());
  assert.equal(code(verify(good.replace('"g1"', '"g2"'))), "GRANT_INTEGRITY", "tampered byte (hash no longer matches)");
  assert.equal(code(verify(good.slice(0, good.length - 20))), "GRANT_INTEGRITY", "partial write");
  assert.equal(code(verify(good.trimEnd())), "GRANT_INTEGRITY", "no trailing LF");
  assert.equal(code(verify(good.replace(/,/, ", "))), "GRANT_INTEGRITY", "not canonical (whitespace)");
  assert.equal(code(verify(mod((b) => { b.class = "PERMIT"; }))), "GRANT_INTEGRITY", "wrong class");
  assert.equal(code(verify(baseBody(), { facts: { ...GOOD_FACTS, uid: 1000 } })), "GRANT_INTEGRITY", "wrong owner");
  assert.equal(code(verify(baseBody(), { facts: { ...GOOD_FACTS, mode: 0o666 } })), "GRANT_INTEGRITY", "world writable");
  assert.equal(code(verify(baseBody(), { facts: { ...GOOD_FACTS, mode: 0o620 } })), "GRANT_INTEGRITY", "group writable");
  assert.equal(code(verify(baseBody(), { facts: { ...GOOD_FACTS, readOnlyMount: false } })), "GRANT_INTEGRITY", "writable mount");
  assert.equal(code(verify(baseBody(), { facts: { ...GOOD_FACTS, isFile: false } })), "GRANT_INTEGRITY", "a directory, not a file");
  assert.equal(code(verify(baseBody(), { facts: null })), "GRANT_INTEGRITY", "no facts");
  assert.equal(code(verify("")), "GRANT_INTEGRITY", "empty file");
  assert.equal(code(verify(mod((b) => { (b as Record<string, unknown>).extra = 1; }))), "GRANT_INTEGRITY", "unknown field");
  assert.equal(code(verify(mod((b) => { delete (b as Record<string, unknown>).nonce; }))), "GRANT_INTEGRITY", "missing field");
  assert.equal(code(verify(baseBody(), { boot: "boot-B" })), "GRANT_INTEGRITY", "another boot");
  assert.equal(code(verify(baseBody(), { boot: null })), "GRANT_INTEGRITY", "unreadable boot id");
  assert.equal(code(verify(baseBody(), { boot: "" })), "GRANT_INTEGRITY", "empty boot id");
  assert.equal(code(verify(baseBody(), { nonce: "other\n" })), "GRANT_INTEGRITY", "nonce record differs");
  assert.equal(code(verify(baseBody(), { nonce: null })), "GRANT_INTEGRITY", "missing nonce record");
  assert.equal(code(verifyGrant(new Uint8Array([0xff, 0xfe, 0x7b]), GOOD_FACTS, NOW, BUILD, "boot-A", "nonce-1")), "GRANT_INTEGRITY", "not UTF-8");
  assert.equal(code(verifyGrant(new Uint8Array(20_000).fill(0x20), GOOD_FACTS, NOW, BUILD, "boot-A", "nonce-1")), "GRANT_INTEGRITY", "oversized file");
});

test("GRANT_INTEGRITY: caps and validity that the contract forbids (minimum order cannot fit, over 10 000, 0 is not uncapped, over 24 h, market, counts)", () => {
  assert.equal(code(verify(mod((b) => { b.caps.maxOrderNotionalKrw = 5_049; }))), "GRANT_INTEGRITY", "the minimum order cannot fit under the cap");
  assert.equal(code(verify(mod((b) => { b.caps.maxOrderNotionalKrw = 5_050; }))), "OK");
  assert.equal(code(verify(mod((b) => { b.caps.maxOrderNotionalKrw = 10_001; }))), "GRANT_INTEGRITY");
  assert.equal(code(verify(mod((b) => { b.caps.maxOrderNotionalKrw = 0; }))), "GRANT_INTEGRITY", "0 does not mean uncapped on an opening grant");
  assert.equal(code(verify(mod((b) => { b.expiresAt = b.issuedAt + 24 * HOUR + 1; }))), "GRANT_INTEGRITY", "longer than 24 h");
  assert.equal(code(verify(mod((b) => { b.expiresAt = b.issuedAt - 1; }))), "GRANT_INTEGRITY");
  assert.equal(code(verify(mod((b) => { b.caps.market = "KRW-ETH"; }))), "GRANT_INTEGRITY");
  assert.equal(code(verify(mod((b) => { b.caps.maxOrdersPerGrant = 5; }))), "GRANT_INTEGRITY");
  assert.equal(code(verify(mod((b) => { b.caps.maxOrdersPerKstDay = 5; }))), "GRANT_INTEGRITY");
  assert.equal(code(verify(mod((b) => { b.caps.maxOpenPositions = 2; }))), "GRANT_INTEGRITY");
  assert.equal(code(verify(mod((b) => { b.caps.strategyParameterHash = "short"; }))), "GRANT_INTEGRITY");
  assert.equal(code(verify(mod((b) => { (b.caps as Record<string, unknown>).extra = 1; }))), "GRANT_INTEGRITY");
});

test("CLOCK: unreadable, backwards (below the high-water mark), before issuance (far in the future grant)", () => {
  assert.equal(code(verify(baseBody(), { now: Number.NaN })), "CLOCK", "unreadable");
  assert.equal(code(verify(baseBody(), { now: 0 })), "CLOCK");
  assert.equal(code(verify(baseBody(), { now: NOW + HOUR, mark: NOW + 2 * HOUR })), "CLOCK", "moved backwards");
  assert.equal(code(verify(baseBody(), { now: NOW + HOUR, mark: NOW + HOUR })), "OK", "equal to the mark is fine");
  assert.equal(code(verify(mod((b) => { b.issuedAt = NOW + 400 * 24 * HOUR; b.expiresAt = b.issuedAt + HOUR; }))), "CLOCK", "issued far in the future of this clock");
  assert.equal(code(verify(baseBody(), { now: NOW - 1 })), "CLOCK", "before issuedAt");
});

test("after expiry: no BUY is possible, a closing SELL is possible for 24 h only, and a close-only grant never means uncapped", () => {
  const expired = verify(baseBody(), { now: NOW + 24 * HOUR + 1 });
  assert.equal(expired.ok && expired.phase, "CLOSE_ONLY");
  if (!expired.ok) throw new Error("expected close-only");
  const req = (side: "BUY" | "SELL", quantity: number): CommissioningOrderRequest => ({ decisionId: "d", strategyId: "baseline-v1", strategyParameterHash: "c".repeat(64), market: "KRW-BTC", side, quantity, price: 50_000_000, now: NOW + 25 * HOUR, killSwitchActive: false });
  const held = { heldQuantity: 0.0002, openPositions: 1 };
  assert.deepEqual(decideCommissioningOrder(expired.grant, "CLOSE_ONLY", req("BUY", 0.0001), { heldQuantity: 0, openPositions: 0 }, { inGrant: 0, inKstDay: 0 }, "ALLOW"), { ok: false, code: "EXPIRED" }, "no BUY after expiry");
  assert.deepEqual(decideCommissioningOrder(expired.grant, "CLOSE_ONLY", req("SELL", 0.0002), held, { inGrant: 4, inKstDay: 4 }, "ALLOW"), { ok: true, reserve: false }, "a closing SELL is allowed and not counted");
  assert.deepEqual(decideCommissioningOrder(expired.grant, "CLOSE_ONLY", req("SELL", 0.0003), held, { inGrant: 0, inKstDay: 0 }, "ALLOW"), { ok: false, code: "CAP_OPEN_POSITION" }, "more than held");
  assert.deepEqual(decideCommissioningOrder(expired.grant, "CLOSE_ONLY", req("SELL", 0.0001), { heldQuantity: 0, openPositions: 0 }, { inGrant: 0, inKstDay: 0 }, "ALLOW"), { ok: false, code: "CAP_OPEN_POSITION" }, "nothing held");
  assert.equal(code(verify(baseBody(), { now: NOW + 48 * HOUR })), "OK", "still inside the 24 h closing window");
  assert.equal(code(verify(baseBody(), { now: NOW + 48 * HOUR + 1 })), "EXPIRED", "outside it");
  // A CP1 close-only grant: issued already expired (expiresAt == issuedAt), cap 0.
  const closeOnly = mod((b) => { b.expiresAt = b.issuedAt; b.caps.maxOrderNotionalKrw = 0; b.caps.maxOrdersPerGrant = 1; b.caps.maxOrdersPerKstDay = 1; });
  const c = verify(closeOnly, { now: NOW + 10 });
  assert.equal(c.ok && c.phase, "CLOSE_ONLY");
  if (!c.ok) throw new Error("expected close-only grant");
  assert.deepEqual(decideCommissioningOrder(c.grant, "CLOSE_ONLY", req("BUY", 0.0001), { heldQuantity: 0, openPositions: 0 }, { inGrant: 0, inKstDay: 0 }, "ALLOW"), { ok: false, code: "EXPIRED" });
  assert.equal(code(verify(mod((b) => { b.expiresAt = b.issuedAt; b.caps.maxOrderNotionalKrw = 10_000; }), { now: NOW + 10 })), "GRANT_INTEGRITY", "a close-only grant with a notional cap is malformed");
});

// ---- decideCommissioningOrder: every refusal, each with a case where ONLY that check can refuse --------------------------------------
const grant = (() => { const v = verify(baseBody()); if (!v.ok) throw new Error("fixture"); return v.grant as CommissioningGrant; })();
const R = (o: Partial<CommissioningOrderRequest> = {}): CommissioningOrderRequest => ({ decisionId: "d1", strategyId: "baseline-v1", strategyParameterHash: "c".repeat(64), market: "KRW-BTC", side: "BUY", quantity: 0.00016, price: 50_000_000, now: NOW, killSwitchActive: false, ...o });
const EMPTY = { heldQuantity: 0, openPositions: 0 };
const ZERO = { inGrant: 0, inKstDay: 0 };
const decide = (r: CommissioningOrderRequest, account = EMPTY, counters = ZERO, risk = "ALLOW") => decideCommissioningOrder(grant, "ACTIVE", r, account, counters, risk);

test("decideCommissioningOrder: the allowed order, and each refusal fires alone", () => {
  assert.deepEqual(decide(R()), { ok: true, reserve: true });
  assert.deepEqual(decide(R({ quantity: 0.000198 })), { ok: true, reserve: true }, "9 900 KRW at the tick price, 9 999 with the 1 % fill headroom: inside the 10 000 cap");
  assert.deepEqual(decide(R({ quantity: 0.0002 })), { ok: false, code: "CAP_NOTIONAL" }, "exactly 10 000 at the tick price is refused: the fill price may be higher");
  assert.deepEqual(decide(R({ quantity: 0.00020001 })), { ok: false, code: "CAP_NOTIONAL" });
  assert.deepEqual(decide(R({ market: "KRW-ETH" })), { ok: false, code: "CAP_MARKET" });
  assert.deepEqual(decide(R({ strategyId: "other" })), { ok: false, code: "NOT_BASELINE_STRATEGY" });
  assert.deepEqual(decide({ ...R(), strategyParameterHash: "d".repeat(64) }), { ok: false, code: "NOT_BASELINE_SPECIFICATION" }, "a parameter hash other than the pinned one is refused (CP8)");
  assert.deepEqual(decide({ ...R(), strategyParameterHash: undefined }), { ok: false, code: "NOT_BASELINE_SPECIFICATION" }, "an order that carries no specification hash is refused (CP8, fail closed)");
  assert.deepEqual(decide(R({ strategyId: "other", strategyParameterHash: "d".repeat(64) })), { ok: false, code: "NOT_BASELINE_STRATEGY" }, "the id is checked first");
  assert.deepEqual(decide(R({ killSwitchActive: true })), { ok: false, code: "KILL_SWITCH" });
  assert.deepEqual(decide(R({ killSwitchActive: undefined as unknown as boolean })), { ok: false, code: "KILL_SWITCH" }, "unknown kill switch state fails closed");
  assert.deepEqual(decide(R(), { heldQuantity: 0.0001, openPositions: 1 }), { ok: false, code: "CAP_OPEN_POSITION" }, "second open position");
  assert.deepEqual(decide(R(), { heldQuantity: Number.NaN, openPositions: 0 }), { ok: false, code: "CAP_OPEN_POSITION" }, "unknown account view");
  assert.deepEqual(decide(R(), EMPTY, { inGrant: 4, inKstDay: 0 }), { ok: false, code: "CAP_COUNT" }, "the fifth order of a grant");
  assert.deepEqual(decide(R(), EMPTY, { inGrant: 0, inKstDay: 4 }), { ok: false, code: "CAP_COUNT" }, "the fifth order of a KST day");
  assert.deepEqual(decide(R(), EMPTY, { inGrant: 3, inKstDay: 3 }), { ok: true, reserve: true }, "the fourth is allowed");
  for (const risk of ["REJECT", "HALT", "", "allow", "UNKNOWN"]) assert.deepEqual(decide(R(), EMPTY, ZERO, risk), { ok: false, code: "RISK_NOT_ALLOW" }, risk);
  assert.deepEqual(decide(R(), EMPTY, ZERO, "PENDING"), { ok: true, reserve: true }, "before the risk gate ran");
  assert.deepEqual(decide(R({ quantity: -1 })), { ok: false, code: "RISK_NOT_ALLOW" }, "malformed input");
  assert.deepEqual(decide(R({ price: Number.NaN })), { ok: false, code: "RISK_NOT_ALLOW" });
  assert.deepEqual(decide(R({ side: "HOLD" as never })), { ok: false, code: "RISK_NOT_ALLOW" });
  assert.deepEqual(decide(R({ side: "SELL", quantity: 0.0001 }), { heldQuantity: 0.0001, openPositions: 1 }), { ok: true, reserve: true }, "a regular SELL of the held quantity is counted");
  assert.deepEqual(decide(R({ side: "SELL", quantity: 0.0002 }), { heldQuantity: 0.0001, openPositions: 1 }), { ok: false, code: "CAP_OPEN_POSITION" }, "never sells more than held (no short)");
  assert.deepEqual(decide(R({ side: "SELL" }), EMPTY), { ok: false, code: "CAP_OPEN_POSITION" }, "never sells nothing");
});

// ---- the reader: injected fs and clock --------------------------------------------------------------------------------------------------
interface Files { [path: string]: { text?: string; facts?: Partial<GrantFileFacts>; throws?: string } }
function rig(files: Files, o: { now?: () => number; boot?: () => string; mark?: ClockMarkStore | null; listThrows?: string } = {}) {
  let list: string[] | null = null;
  const reads: string[] = [];
  const fs: GrantFs = {
    listDir: () => { if (o.listThrows) throw Object.assign(new Error(o.listThrows), { code: o.listThrows }); return list ?? Object.keys(files).map((p) => p.split("/").pop() as string); },
    readFile: (p) => {
      reads.push(p);
      const f = files[p]; if (!f) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      if (f.throws) throw new Error(f.throws);
      return { bytes: bytes(f.text ?? ""), facts: { ...GOOD_FACTS, ...(f.facts ?? {}) } };
    }
  };
  let stored: { grantId: string; seenAt: number } | null | "UNREADABLE" = null;
  const marks: ClockMarkStore = o.mark ?? { read: () => stored, write: (m) => { stored = m; return true; } };
  let clock = NOW + 60_000;
  const authority = new CommissioningAuthority({ fs, now: o.now ?? (() => clock), runningBuildSha: BUILD, readBootId: o.boot ?? (() => "boot-A"), marks, grantDir: "/run/g" });
  return { authority, reads, setNow: (n: number) => { clock = n; }, setMark: (m: typeof stored) => { stored = m; }, setList: (l: string[]) => { list = l; }, marks: () => stored };
}
const GOOD_FILES = (): Files => ({ "/run/g/grant-g1.json": { text: fileText(baseBody()) }, "/run/g/commissioning-nonce": { text: "nonce-1\n" } });

test("the reader: no directory or an empty one is NO_GRANT; a valid grant is read from one descriptor each time; the mark is persisted", () => {
  assert.deepEqual(rig({}, { listThrows: "ENOENT" }).authority.current(), { ok: false, code: "NO_GRANT" });
  assert.deepEqual(rig({}).authority.current(), { ok: false, code: "NO_GRANT" });
  assert.deepEqual(rig({ "/run/g/commissioning-nonce": { text: "x" } }).authority.current(), { ok: false, code: "NO_GRANT" }, "a nonce alone is no grant");
  assert.deepEqual(rig({}, { listThrows: "EACCES" }).authority.current(), { ok: false, code: "GRANT_INTEGRITY" }, "an unreadable directory is not 'no grant'");
  const r = rig(GOOD_FILES());
  const s = r.authority.current();
  assert.equal(s.ok && s.phase, "ACTIVE");
  assert.deepEqual(r.marks(), { grantId: "g1", seenAt: NOW + 60_000 });
  assert.deepEqual(r.reads.sort(), ["/run/g/commissioning-nonce", "/run/g/grant-g1.json"]);
});

test("the reader: two grants, a misnamed grant, an unreadable file or nonce, a nonce with a writable mode are all refused", () => {
  assert.equal((rig({ ...GOOD_FILES(), "/run/g/grant-g2.json": { text: fileText({ ...baseBody(), grantId: "g2" }) } }).authority.current() as { code: string }).code, "GRANT_INTEGRITY", "no second grant while one is live");
  assert.equal((rig({ "/run/g/other.json": { text: "x" }, "/run/g/commissioning-nonce": { text: "n" } }).authority.current() as { code: string }).code, "NO_GRANT", "an unrelated name is not a grant");
  assert.equal((rig({ "/run/g/grant-x.txt": { text: "x" } }).authority.current() as { code: string }).code, "GRANT_INTEGRITY", "a grant-looking name with the wrong shape");
  assert.equal((rig({ "/run/g/grant-.json": { text: "x" } }).authority.current() as { code: string }).code, "GRANT_INTEGRITY", "a grant-looking name that is not grant-<id>.json");
  assert.equal((rig({ ...GOOD_FILES(), "/run/g/grant-g1.json": { throws: "EIO" } }).authority.current() as { code: string }).code, "GRANT_INTEGRITY");
  assert.equal((rig({ "/run/g/grant-g1.json": { text: fileText(baseBody()) } }).authority.current() as { code: string }).code, "GRANT_INTEGRITY", "missing nonce record");
  assert.equal((rig({ ...GOOD_FILES(), "/run/g/commissioning-nonce": { text: "nonce-1\n", facts: { mode: 0o666 } } }).authority.current() as { code: string }).code, "GRANT_INTEGRITY", "a nonce record anyone can write");
  assert.equal((rig({ ...GOOD_FILES(), "/run/g/commissioning-nonce": { text: "nonce-1\n", facts: { uid: 1000 } } }).authority.current() as { code: string }).code, "GRANT_INTEGRITY", "a nonce record not owned by root");
  assert.equal((rig(GOOD_FILES(), { boot: () => { throw new Error("no boot id"); } }).authority.current() as { code: string }).code, "GRANT_INTEGRITY", "unreadable boot id");
});

test("the reader: clock rules (unreadable, backwards across calls, unreadable mark, failed mark write, restart with no mark)", () => {
  assert.equal((rig(GOOD_FILES(), { now: () => { throw new Error("no clock"); } }).authority.current() as { code: string }).code, "CLOCK");
  assert.equal((rig(GOOD_FILES(), { now: () => Number.NaN }).authority.current() as { code: string }).code, "CLOCK");
  const r = rig(GOOD_FILES());
  assert.equal(r.authority.current().ok, true);
  r.setNow(NOW + 30_000);
  assert.equal((r.authority.current() as { code: string }).code, "CLOCK", "the clock went backwards across calls");
  r.setNow(NOW + 120_000);
  assert.equal(r.authority.current().ok, true, "and forward again is fine");
  const unreadable = rig(GOOD_FILES()); unreadable.setMark("UNREADABLE");
  assert.equal((unreadable.authority.current() as { code: string }).code, "CLOCK", "an unreadable mark fails closed");
  const noWrite = rig(GOOD_FILES(), { mark: { read: () => null, write: () => false } });
  assert.equal((noWrite.authority.current() as { code: string }).code, "CLOCK", "a mark that cannot be persisted fails closed");
  const lost = rig(GOOD_FILES()); lost.setNow(NOW + 10 * 60_000);
  assert.equal((lost.authority.current() as { code: string }).code, "NO_GRANT", "a restart that lost the mark, well after issuance: no authority until the next grant");
  const restarted = rig(GOOD_FILES()); restarted.setMark({ grantId: "g1", seenAt: NOW + 5_000 }); restarted.setNow(NOW + 10 * 60_000);
  assert.equal(restarted.authority.current().ok, true, "with the persisted mark the same grant survives a restart");
});

test("the reader never writes the grant: its file system surface has no write, rename, unlink or create (source pin)", () => {
  const src = readFileSync(join(__dirname.replace(/dist[\\/]apps/, "apps"), "commissioningAuthority.ts"), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
  assert.deepEqual([...code.matchAll(/node(?:Fs|Path)?\.(\w+)/g)].map((m) => m[1]).filter((n) => /^(write|append|rename|unlink|rm|mkdir|chmod|chown|copy|truncate|symlink|link|open)/.test(n!) && !["openSync", "writeFileSync", "renameSync", "writeSync"].includes(n!)), []);
  // The only writes are the cloud's OWN clock mark (tmp file then rename), never a path under the grant directory.
  assert.deepEqual([...code.matchAll(/nodeFs\.(writeFileSync|renameSync|unlinkSync|appendFileSync|rmSync|mkdirSync|chmodSync)\(([^)]*)\)/g)].map((m) => m[2]!.split(",")[0]), ["tmp", "tmp"]);
});

test("source pin: the commissioning authority imports no exchange client and no network code", () => {
  const src = readFileSync(join(__dirname.replace(/dist[\\/]apps/, "apps"), "commissioningAuthority.ts"), "utf8");
  const imports = [...src.matchAll(/(?:from|require\()\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["./paperTradingDay", "node:crypto", "node:fs", "node:path"]);
  const stripped = src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
  assert.doesNotMatch(stripped, /upbit|binance|exchange|fetch\(|XMLHttpRequest|WebSocket|node:(https?|net|tls|dns|dgram|child_process|http2)/i);
});

// ---- the port: authorize before risk, reserve after ---------------------------------------------------------------------------------
function port(o: { account?: { heldQuantity: number; openPositions: number }; reservations?: InMemoryCommissioningReservationStore | SqliteCommissioningReservationStore; files?: Files } = {}) {
  const r = rig(o.files ?? GOOD_FILES());
  const reservations = o.reservations ?? new InMemoryCommissioningReservationStore();
  let account = o.account ?? EMPTY;
  return { r, reservations, port: new CommissioningOrderPort({ authority: r.authority, reservations, readAccount: () => account }), setAccount: (a: typeof account) => { account = a; } };
}

test("reservation: a risk-gate refusal consumes no slot; a reserved slot is kept (rejected or part-filled order); a continuation reuses its slot", () => {
  const p = port();
  const a = p.port.authorize(R());
  assert.equal(a.ok, true);
  assert.deepEqual(p.reservations.counts("g1", "x"), { inGrant: 0, inKstDay: 0 }, "authorize takes nothing");
  if (!a.ok) return;
  for (const risk of ["REJECT", "HALT"]) assert.equal((p.port.reserve(a, R(), risk) as { code: string }).code, "RISK_NOT_ALLOW");
  assert.equal(p.reservations.has("g1", "d1"), false, "risk refusal: no slot");
  assert.equal(p.port.reserve(a, R(), "ALLOW").ok, true);
  assert.equal(p.reservations.has("g1", "d1"), true);
  assert.equal(p.port.reserve(a, R(), "ALLOW").ok, true, "the same order again (continuation of a part fill) reuses its slot");
  const count = (p.reservations as InMemoryCommissioningReservationStore).counts("g1", "any");
  assert.equal(count.inGrant, 1, "one slot, however many times the order continues");
});

test("reservation: the fifth order of a grant and the fifth of a KST day are refused, with no slot", () => {
  const p = port();
  for (let i = 1; i <= 4; i += 1) {
    const req = R({ decisionId: `d${i}`, side: i % 2 === 0 ? "SELL" : "BUY", quantity: i % 2 === 0 ? 0.0001 : 0.00016 });
    p.setAccount(i % 2 === 0 ? { heldQuantity: 0.0001, openPositions: 1 } : EMPTY);
    const a = p.port.authorize(req); assert.equal(a.ok, true, `order ${i}`);
    if (a.ok) assert.equal(p.port.reserve(a, req, "ALLOW").ok, true);
  }
  p.setAccount(EMPTY);
  const fifth = p.port.authorize(R({ decisionId: "d5" }));
  assert.deepEqual(fifth.ok ? null : fifth.code, "CAP_COUNT");
  // The day cap counts across grants: another grant on the same KST day still cannot place a fifth order.
  const store = new InMemoryCommissioningReservationStore();
  const day = "2026-12-02";
  for (let i = 0; i < 4; i += 1) assert.equal(store.reserve({ grantId: `gOld${i}`, commandId: "c", kstDay: day, reservedAt: 1, maxPerGrant: 4, maxPerDay: 4 }).ok, true);
  assert.deepEqual(store.reserve({ grantId: "gNew", commandId: "c", kstDay: day, reservedAt: 1, maxPerGrant: 4, maxPerDay: 4 }), { ok: false, code: "CAP_COUNT" });
  assert.equal(store.reserve({ grantId: "gNew", commandId: "c", kstDay: "2026-12-03", reservedAt: 1, maxPerGrant: 4, maxPerDay: 4 }).ok, true, "the next KST day starts at zero");
});

test("TOCTOU: a grant swapped between the check and the reservation is refused, and a grant that vanished or expired is refused", () => {
  const p = port();
  const a = p.port.authorize(R());
  assert.equal(a.ok, true);
  if (!a.ok) return;
  const swapped = { ...baseBody(), grantId: "g9", nonce: "nonce-9" };
  p.r.authority = undefined as never;
  const q = port({ files: { "/run/g/grant-g9.json": { text: fileText(swapped) }, "/run/g/commissioning-nonce": { text: "nonce-9\n" } } });
  const swappedResult = q.port.reserve(a, R(), "ALLOW");
  assert.deepEqual(swappedResult.ok ? null : swappedResult.code, "GRANT_INTEGRITY", "a different grant than the one checked");
  assert.equal(q.reservations.has("g9", "d1"), false);
  const gone = port({ files: {} }).port.reserve(a, R(), "ALLOW");
  assert.deepEqual(gone.ok ? null : gone.code, "NO_GRANT");
  const late = port(); late.r.setNow(NOW + 30 * 24 * HOUR); late.r.setMark({ grantId: "g1", seenAt: NOW });
  const lateResult = late.port.reserve(a, R(), "ALLOW");
  assert.deepEqual(lateResult.ok ? null : lateResult.code, "EXPIRED");
});

test("an unverified grant reports verified:false (the boundary then answers today's refusal), a valid grant that refuses reports verified:true", () => {
  const none = port({ files: {} }).port.authorize(R());
  assert.equal(none.ok, false); assert.equal(!none.ok && none.verified, false);
  const capped = port().port.authorize(R({ quantity: 1 }));
  assert.equal(capped.ok, false); assert.equal(!capped.ok && capped.verified, true); assert.equal(!capped.ok && capped.code, "CAP_NOTIONAL");
  const broken = port().port; // a throwing account read refuses
  const thrower = new CommissioningOrderPort({ authority: port().r.authority, reservations: new InMemoryCommissioningReservationStore(), readAccount: () => { throw new Error("x"); } });
  const t = thrower.authorize(R()); assert.equal(!t.ok && t.code, "CAP_OPEN_POSITION"); void broken;
});

test("durable reservations: a crash between the check and the fill leaves the slot counted after a restart (same database, new store object)", () => {
  const db = new SqliteDatabase(":memory:");
  const first = port({ reservations: new SqliteCommissioningReservationStore(db) });
  const a = first.port.authorize(R()); assert.equal(a.ok, true);
  if (a.ok) assert.equal(first.port.reserve(a, R(), "ALLOW").ok, true);
  // crash: nothing else runs. A new process builds a new store over the same database.
  const second = new SqliteCommissioningReservationStore(db);
  assert.equal(second.has("g1", "d1"), true);
  assert.deepEqual(second.reserve({ grantId: "g1", commandId: "d1", kstDay: "2026-12-02", reservedAt: 2, maxPerGrant: 4, maxPerDay: 4 }), { ok: true, reused: true });
  assert.equal(second.counts("g1", "2026-12-02").inGrant, 1);
  for (let i = 2; i <= 4; i += 1) assert.equal(second.reserve({ grantId: "g1", commandId: `d${i}`, kstDay: "2026-12-02", reservedAt: 2, maxPerGrant: 4, maxPerDay: 4 }).ok, true);
  assert.deepEqual(second.reserve({ grantId: "g1", commandId: "d5", kstDay: "2026-12-02", reservedAt: 2, maxPerGrant: 4, maxPerDay: 4 }), { ok: false, code: "CAP_COUNT" });
  db.close();
});

test("mountIsReadOnly reads the kernel mount table and fails closed", () => {
  const info = [
    "22 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
    "40 22 0:35 / /run rw,nosuid - tmpfs tmpfs rw,mode=755",
    "41 40 0:36 / /run/nusa-commissioning ro,nosuid,nodev,noexec - tmpfs tmpfs ro,size=1024k"
  ].join("\n");
  assert.equal(mountIsReadOnly("/run/nusa-commissioning", info), true);
  assert.equal(mountIsReadOnly("/run/other", info), false, "falls to /run, which is writable");
  assert.equal(mountIsReadOnly("/run/nusa-commissioning", info.replace("ro,nosuid,nodev,noexec", "rw,nosuid,nodev,noexec")), false, "mount flag rw");
  assert.equal(mountIsReadOnly("/run/nusa-commissioning", info.replace("tmpfs ro,size", "tmpfs rw,size")), false, "superblock rw");
  assert.equal(mountIsReadOnly("/run/nusa-commissioning", ""), false, "unreadable table");
});

// ---- CP6: the closed market allow-list {KRW-BTC, KRW-XRP}, one market per grant -----------------------------------------------------------
const XRP_GRANT = (() => { const v = verify(mod((b) => { b.caps.market = "KRW-XRP"; })); if (!v.ok) throw new Error("fixture"); return v.grant as CommissioningGrant; })();
test("CP6 the allow-list is exactly the two markets", () => { assert.deepEqual([...COMMISSIONING_MARKETS], ["KRW-BTC", "KRW-XRP"]); });
test("CP6 a grant for either allowed market is accepted; any other market value is GRANT_INTEGRITY (hash-consistent, so only the market can refuse)", () => {
  assert.equal(code(verify(mod((b) => { b.caps.market = "KRW-BTC"; }))), "OK");
  assert.equal(code(verify(mod((b) => { b.caps.market = "KRW-XRP"; }))), "OK");
  for (const m of ["ALL", "all", "KRW-ETH", "krw-xrp", "KRW-xrp", " KRW-XRP", "KRW-XRP ", "KRW-*", "*", "", "KRW-BTC,KRW-XRP", "KRW-XRPP"]) assert.equal(code(verify(mod((b) => { b.caps.market = m; }))), "GRANT_INTEGRITY", JSON.stringify(m));
  for (const m of [["KRW-XRP"], ["KRW-BTC", "KRW-XRP"], null, 7, true, {}]) assert.equal(code(verify(mod((b) => { (b.caps as Record<string, unknown>).market = m; }))), "GRANT_INTEGRITY", JSON.stringify(m));
});
test("CP6 an XRP grant decides only KRW-XRP and a BTC grant only KRW-BTC; the other one is CAP_MARKET, and so is ETH", () => {
  const ask = (g: CommissioningGrant, market: string) => decideCommissioningOrder(g, "ACTIVE", { ...R(), market, price: market === "KRW-XRP" ? 2_000 : 50_000_000, quantity: market === "KRW-XRP" ? 4 : 0.00016 }, EMPTY, ZERO, "ALLOW");
  assert.deepEqual(ask(XRP_GRANT, "KRW-XRP"), { ok: true, reserve: true });
  assert.deepEqual(ask(XRP_GRANT, "KRW-BTC"), { ok: false, code: "CAP_MARKET" });
  assert.deepEqual(ask(XRP_GRANT, "KRW-ETH"), { ok: false, code: "CAP_MARKET" });
  assert.deepEqual(ask(grant, "KRW-BTC"), { ok: true, reserve: true });
  assert.deepEqual(ask(grant, "KRW-XRP"), { ok: false, code: "CAP_MARKET" });
  assert.deepEqual(ask(XRP_GRANT, "ALL"), { ok: false, code: "CAP_MARKET" });
  assert.deepEqual(ask(XRP_GRANT, "krw-xrp"), { ok: false, code: "CAP_MARKET" });
});
test("CP6 the XRP cap arithmetic is the same: 4.95 XRP at 2 000 KRW is 9 900 (9 999 with headroom) and 5 XRP is refused as CAP_NOTIONAL", () => {
  const ask = (quantity: number) => decideCommissioningOrder(XRP_GRANT, "ACTIVE", { ...R(), market: "KRW-XRP", price: 2_000, quantity }, EMPTY, ZERO, "ALLOW");
  assert.deepEqual(ask(4.95), { ok: true, reserve: true });
  assert.deepEqual(ask(5), { ok: false, code: "CAP_NOTIONAL" });
});
