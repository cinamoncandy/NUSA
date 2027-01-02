import { createHash } from "node:crypto";
import { canonicalResearchJson } from "./researchRuntime";

/**
 * The forward SHADOW record of a strategy: one row for every decision, and one later row for what became of it. It is the raw material of calibration, net
 * expected value and slippage evidence (docs/NUSA_PASS_TO_PERMIT_2026-11-25.md). Rows are only ever added, each is hashed, and each names the row before it,
 * so a changed, removed, reordered or late-written row shows, as far as the writer states its times truthfully. It holds no order, account or exchange identifier and grants nothing.
 *
 * This file is the contract only: no store, no writer, no clock. Row shape: docs/ALPHA_LAB_PAPER_FOLD_IN_S0_ANSWERS_2026-11-26.md section 5, split into two
 * row kinds as that proposal requires. A third, optional kind says whether the decision could have been sent as an order at all: without it the returns of
 * signals that no account could have traded look like the returns of an account.
 */
export const SHADOW_GAP_FLAGS = ["MISSING_BARS", "STALE_QUOTE", "FEED_DISCONNECT", "BACKFILL_GAP", "PRICE_OUTLIER"] as const;
export type ShadowGapFlag = (typeof SHADOW_GAP_FLAGS)[number];
export const SHADOW_VOID_REASONS = ["NO_ENTRY_PRICE", "NO_EXIT_PRICE", "DATA_GAP", "TRADING_ENDED"] as const;
export type ShadowVoidReason = (typeof SHADOW_VOID_REASONS)[number];

export interface ShadowCostModel {
  readonly version: string;
  readonly feeRatePerSide: number;
  readonly slippageRatePerSide: number;
  /** Ask minus bid over the middle; half of it is paid on each side. */
  readonly spreadRate: number;
  readonly evidence: "OBSERVED" | "CONSERVATIVE_MODEL";
}

export interface ShadowDecision {
  readonly candidateId: string;
  /** Hash of the registered hypothesis this decision belongs to. */
  readonly hypothesisSha256: string;
  readonly market: string;
  /** NONE records that the rule looked and did nothing, so quiet hours are not mistaken for missing ones. */
  readonly side: "BUY" | "SELL" | "NONE";
  readonly reason: string;
  readonly decisionAtMs: number;
  /** Time of the newest fact the decision used. It may not be later than the decision. */
  readonly inputsAsOfMs: number;
  readonly inputSha256: string;
  readonly regime: string;
  /** The model's own probability for this outcome definition, or null when it states none. */
  readonly probability: number | null;
  readonly sizeBasis: { readonly kind: "NOTIONAL_KRW" | "FRACTION_OF_EQUITY" | "UNIT_NOTIONAL"; readonly value: number };
  readonly outcomeDefinitionId: string;
  /** When this decision must have an outcome row at the latest. */
  readonly outcomeDueAtMs: number;
  readonly costModel: ShadowCostModel;
  readonly gapFlags: readonly ShadowGapFlag[];
  readonly sourceCommitSha: string;
  readonly runId: string;
}

export interface ShadowOutcomeInput {
  readonly decisionRowId: string;
  readonly inputSha256: string;
  readonly gapFlags: readonly ShadowGapFlag[];
  readonly sourceCommitSha: string;
  readonly runId: string;
  readonly result:
    | { readonly status: "LABELLED"; readonly entryPrice: number; readonly entryAtMs: number; readonly exitPrice: number; readonly exitAtMs: number; readonly exitRule: string }
    | { readonly status: "VOID"; readonly voidReason: ShadowVoidReason };
}
/** The returns are computed here from the prices and the decision's own cost model. A writer cannot supply them. */
export interface ShadowOutcome extends ShadowOutcomeInput { readonly grossReturn: number | null; readonly netReturn: number | null; }

export const SHADOW_ORDER_CHECK_STATUSES = ["ORDER_POSSIBLE", "ON_TARGET", "WAITING", "BLOCKED"] as const;
/**
 * What the order side answered for a decision, at the time of the decision. It is an answer about feasibility, not an order and not a fill, and it never
 * changes the outcome: the returns stay those of the signal.
 */
export interface ShadowOrderCheck {
  readonly decisionRowId: string;
  readonly checkedAtMs: number;
  readonly status: (typeof SHADOW_ORDER_CHECK_STATUSES)[number];
  /** The side the order side wanted, which can differ from the signal's: a buy signal can trim a position that has grown. null when it could not tell. */
  readonly side: "BUY" | "SELL" | null;
  /** The code of the order side when waiting or blocked, otherwise null. */
  readonly reason: string | null;
  readonly inputSha256: string;
  readonly sourceCommitSha: string;
  readonly runId: string;
}

interface ShadowEnvelope {
  readonly schemaVersion: 1;
  readonly sequence: number;
  readonly writtenAtMs: number;
  /** Hash of the kind and the content alone. */
  readonly rowId: string;
  readonly previousRowSha256: string | null;
  readonly rowSha256: string;
  readonly authority: "PAPER_RESEARCH_ONLY";
  readonly liveAuthority: "NONE";
  readonly productionMutationAllowed: false;
  readonly aiAuthority: "ZERO_AUTHORITY";
}
export type ShadowLedgerRow =
  | (ShadowEnvelope & { readonly kind: "DECISION"; readonly content: ShadowDecision })
  | (ShadowEnvelope & { readonly kind: "OUTCOME"; readonly content: ShadowOutcome })
  | (ShadowEnvelope & { readonly kind: "ORDER_CHECK"; readonly content: ShadowOrderCheck });

export interface ShadowLedgerPolicy {
  /** A decision, or the order check of it, written later than this after the decision was made is a backfill and is refused. */
  readonly maximumDecisionDelayMs: number;
  /** An outcome may be written this long after it was due. A later one is kept, and counted as late under this policy. The policy is not part of the rows: state it with every summary. */
  readonly maximumOutcomeDelayMs: number;
}

export interface ShadowLedgerSummary {
  readonly decisions: number;
  readonly buys: number;
  /** Outcomes with a price, also those of NONE decisions. It is not the number of trades. */
  readonly labelled: number;
  readonly voided: number;
  /** Waiting, and still allowed to wait. */
  readonly open: number;
  /** Past their due time and the allowed delay without an outcome. A result that hides these is not a result. */
  readonly overdue: readonly string[];
  /** Decisions whose outcome was written too late. They were overdue once, and filling them in afterwards does not hide it. */
  readonly late: readonly string[];
}

/** What the order side answered to the buy signals. Only the first number could have become a buy. */
export interface ShadowBuyChecks {
  readonly possible: number;
  readonly onTarget: number;
  readonly waiting: number;
  readonly blocked: number;
  /** The order side wanted to sell, because more was held than the signal asks for. */
  readonly sellInstead: number;
  /** Buy decisions without a check. They may not be counted as tradable. */
  readonly unchecked: readonly string[];
}

export class ShadowLedgerError extends Error {
  public constructor(readonly code: string, detail = "") { super(detail === "" ? code : `${code}: ${detail}`); this.name = "ShadowLedgerError"; }
}

const SHA256 = /^[a-f0-9]{64}$/, COMMIT = /^[a-f0-9]{40}$/, MARKET = /^[A-Z0-9]+-[A-Z0-9]+$/, REASON = /^[A-Z][A-Z0-9_]{0,63}$/;
const DECISION_KEYS = ["candidateId", "costModel", "decisionAtMs", "gapFlags", "hypothesisSha256", "inputSha256", "inputsAsOfMs", "market", "outcomeDefinitionId", "outcomeDueAtMs", "probability", "reason", "regime", "runId", "side", "sizeBasis", "sourceCommitSha"];
const COST_KEYS = ["evidence", "feeRatePerSide", "slippageRatePerSide", "spreadRate", "version"], SIZE_KEYS = ["kind", "value"];
const OUTCOME_INPUT_KEYS = ["decisionRowId", "gapFlags", "inputSha256", "result", "runId", "sourceCommitSha"], OUTCOME_KEYS = [...OUTCOME_INPUT_KEYS, "grossReturn", "netReturn"].sort();
const LABELLED_KEYS = ["entryAtMs", "entryPrice", "exitAtMs", "exitPrice", "exitRule", "status"], VOID_KEYS = ["status", "voidReason"];
const CHECK_KEYS = ["checkedAtMs", "decisionRowId", "inputSha256", "reason", "runId", "side", "sourceCommitSha", "status"];
const ROW_KEYS = ["aiAuthority", "authority", "content", "kind", "liveAuthority", "previousRowSha256", "productionMutationAllowed", "rowId", "rowSha256", "schemaVersion", "sequence", "writtenAtMs"];

const fail = (code: string, detail = ""): never => { throw new ShadowLedgerError(code, detail); };
function canonical(value: unknown): string { try { return canonicalResearchJson(value); } catch { return fail("SHAPE", "not plain data"); } }
function copyOf(value: unknown, depth = 0): unknown {
  if (depth > 8) return fail("SHAPE", "too deep"); // a row has five levels; shared references could otherwise grow without end
  if (value === null || typeof value !== "object") return Object.is(value, -0) ? 0 : value;
  if (Array.isArray(value)) return Array.from(value, (item) => copyOf(item, depth + 1));
  return Object.prototype.toString.call(value) === "[object Object]" ? Object.fromEntries(Object.keys(value).map((key) => [key, copyOf((value as Record<string, unknown>)[key], depth + 1)])) : fail("SHAPE");
}
/** Every check and everything kept uses this one copy, so a value that reads differently the second time cannot slip through. Values stay as they are. */
function plain<T>(value: T): T { try { return copyOf(value) as T; } catch { return fail("SHAPE", "not plain data"); } }
const hash = (value: unknown): string => createHash("sha256").update(canonical(value), "utf8").digest("hex");
/** A regular expression alone would also accept a list holding one matching text. */
const like = (pattern: RegExp, value: unknown): boolean => typeof value === "string" && pattern.test(value);
const need = (condition: boolean, code: string, detail = ""): void => { if (!condition) fail(code, detail); };
const text = (value: unknown): boolean => typeof value === "string" && value.trim() !== "" && value.length <= 256;
const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const rate = (value: unknown): boolean => typeof value === "number" && value >= 0 && value < 0.5;
const price = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value > 0;
/** Exact keys, so an order, account or exchange identifier cannot ride along. */
function keys(value: unknown, expected: readonly string[], where: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail("SHAPE", where);
  const found = Object.keys(value as object).sort();
  need(found.length === expected.length && found.every((key, i) => key === expected[i]), "SHAPE", `${where}: ${found.filter((key) => !expected.includes(key)).join(",") || "missing field"}`);
}
function flags(value: readonly ShadowGapFlag[]): void {
  need(Array.isArray(value) && new Set(value).size === value.length && Array.from(value).every((flag) => SHADOW_GAP_FLAGS.includes(flag)), "GAP_FLAGS");
}
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}

function checkDecision(d: ShadowDecision): void {
  keys(d, DECISION_KEYS, "decision"); keys(d.costModel, COST_KEYS, "costModel"); keys(d.sizeBasis, SIZE_KEYS, "sizeBasis"); flags(d.gapFlags);
  need([d.candidateId, d.reason, d.regime, d.outcomeDefinitionId, d.runId, d.costModel.version].every(text), "TEXT");
  need(like(SHA256, d.hypothesisSha256) && like(SHA256, d.inputSha256) && like(COMMIT, d.sourceCommitSha), "HASH");
  need(like(MARKET, d.market) && ["BUY", "SELL", "NONE"].includes(d.side), "MARKET_OR_SIDE");
  need(time(d.decisionAtMs) && time(d.inputsAsOfMs) && time(d.outcomeDueAtMs) && d.outcomeDueAtMs > d.decisionAtMs, "TIME");
  need(d.inputsAsOfMs <= d.decisionAtMs, "LOOKAHEAD", "the decision used a fact from after it was made");
  need(d.probability === null || (typeof d.probability === "number" && d.probability >= 0 && d.probability <= 1), "PROBABILITY");
  need(["NOTIONAL_KRW", "FRACTION_OF_EQUITY", "UNIT_NOTIONAL"].includes(d.sizeBasis.kind) && Number.isFinite(d.sizeBasis.value) && d.sizeBasis.value >= 0, "SIZE");
  checkCost(d.costModel);
}
function checkCost(c: ShadowCostModel): void {
  keys(c, COST_KEYS, "costModel");
  need(rate(c.feeRatePerSide) && rate(c.slippageRatePerSide) && rate(c.spreadRate) && ["OBSERVED", "CONSERVATIVE_MODEL"].includes(c.evidence), "COST_MODEL");
  need(sideCost(c) < 1, "COST_MODEL", "one side may not cost everything");
}

function checkOrderCheck(c: ShadowOrderCheck): void {
  keys(c, CHECK_KEYS, "orderCheck");
  need(like(SHA256, c.decisionRowId) && like(SHA256, c.inputSha256) && like(COMMIT, c.sourceCommitSha) && text(c.runId), "HASH");
  need(time(c.checkedAtMs), "TIME");
  need(SHADOW_ORDER_CHECK_STATUSES.includes(c.status), "ORDER_CHECK_STATUS");
  need(c.status === "WAITING" || c.status === "BLOCKED" ? like(REASON, c.reason) : c.reason === null, "ORDER_CHECK_REASON");
  need(c.status === "ON_TARGET" ? c.side === null : c.side === "BUY" || c.side === "SELL" || (c.side === null && c.status === "BLOCKED"), "ORDER_CHECK_SIDE");
}

const sideCost = (cost: ShadowCostModel): number => cost.feeRatePerSide + cost.slippageRatePerSide + cost.spreadRate / 2;
/** Gross and net return of a spot buy: each side pays the fee, the slippage and half the spread. */
export function shadowReturns(entryPrice: number, exitPrice: number, cost: ShadowCostModel): { readonly gross: number; readonly net: number } {
  need(price(entryPrice) && price(exitPrice) && Number.isFinite(exitPrice / entryPrice), "OUTCOME_PRICE");
  const c = plain(cost); checkCost(c); const side = sideCost(c);
  return { gross: exitPrice / entryPrice - 1, net: (exitPrice * (1 - side)) / (entryPrice * (1 + side)) - 1 };
}

function completeOutcome(input: ShadowOutcomeInput, decision: ShadowDecision): ShadowOutcome {
  keys(input, OUTCOME_INPUT_KEYS, "outcome"); flags(input.gapFlags);
  need(like(SHA256, input.inputSha256) && like(COMMIT, input.sourceCommitSha) && text(input.runId), "HASH");
  const r = input.result;
  if (r?.status === "VOID") {
    keys(r, VOID_KEYS, "result"); need(SHADOW_VOID_REASONS.includes(r.voidReason), "VOID_REASON");
    return { ...input, grossReturn: null, netReturn: null };
  }
  keys(r, LABELLED_KEYS, "result");
  if (r.status !== "LABELLED") return fail("SHAPE", "result status");
  need(price(r.entryPrice) && price(r.exitPrice) && text(r.exitRule), "OUTCOME_PRICE");
  need(time(r.entryAtMs) && time(r.exitAtMs), "TIME");
  need(r.entryAtMs > decision.decisionAtMs, "ENTRY_NOT_AFTER_DECISION", "a fill needs a later observation");
  need(r.exitAtMs > r.entryAtMs, "EXIT_NOT_AFTER_ENTRY");
  need(r.exitAtMs <= decision.outcomeDueAtMs, "EXIT_AFTER_DUE");
  const { gross, net } = shadowReturns(r.entryPrice, r.exitPrice, decision.costModel);
  return { ...input, grossReturn: gross, netReturn: net };
}

/** Accepts rows one after another and refuses the first that does not follow. The same object seals new rows, so writing and checking cannot drift apart. */
export class ShadowLedgerChain {
  private head: ShadowLedgerRow | null = null;
  private count = 0;
  private readonly decisions = new Map<string, ShadowDecision>();
  private readonly outcomes = new Map<string, ShadowOutcome>();
  private readonly checks = new Map<string, ShadowOrderCheck>();
  private readonly decisionWrittenAt = new Map<string, number>();
  private readonly late: string[] = [];

  private readonly policy: ShadowLedgerPolicy;

  public constructor(given: ShadowLedgerPolicy) {
    const policy = plain(given);
    need(policy !== null && typeof policy === "object" && Number.isSafeInteger(policy.maximumDecisionDelayMs) && policy.maximumDecisionDelayMs > 0 && Number.isSafeInteger(policy.maximumOutcomeDelayMs) && policy.maximumOutcomeDelayMs >= 0, "POLICY");
    this.policy = Object.freeze({ maximumDecisionDelayMs: policy.maximumDecisionDelayMs, maximumOutcomeDelayMs: policy.maximumOutcomeDelayMs }); // a later change by the caller changes nothing
  }

  public sealDecision(content: ShadowDecision, writtenAtMs: number): ShadowLedgerRow { const copy = plain(content); checkDecision(copy); return this.seal("DECISION", copy, writtenAtMs); }

  public sealOutcome(given: ShadowOutcomeInput, writtenAtMs: number): ShadowLedgerRow {
    const input = plain(given), decision = this.decisions.get(input?.decisionRowId) ?? fail("DECISION_UNKNOWN");
    return this.seal("OUTCOME", completeOutcome(input, decision), writtenAtMs);
  }

  public sealOrderCheck(content: ShadowOrderCheck, writtenAtMs: number): ShadowLedgerRow { const copy = plain(content); checkOrderCheck(copy); return this.seal("ORDER_CHECK", copy, writtenAtMs); }

  public accept(given: ShadowLedgerRow): void {
    const row = plain(given); // a caller that changes its row later changes nothing here
    keys(row, ROW_KEYS, "row");
    need(row.schemaVersion === 1 && row.authority === "PAPER_RESEARCH_ONLY" && row.liveAuthority === "NONE" && row.productionMutationAllowed === false && row.aiAuthority === "ZERO_AUTHORITY", "AUTHORITY");
    need(row.sequence === this.count, "SEQUENCE", `expected ${this.count}`);
    need(row.previousRowSha256 === (this.head?.rowSha256 ?? null), "CHAIN_BROKEN", `row ${row.sequence}`);
    const { rowSha256, ...rest } = row;
    need(row.rowId === hash({ kind: row.kind, content: row.content }) && rowSha256 === hash(rest), "ROW_CHANGED", `row ${row.sequence}`);
    need(time(row.writtenAtMs) && row.writtenAtMs >= (this.head?.writtenAtMs ?? 0), "WRITTEN_AT");
    if (row.kind === "DECISION") {
      checkDecision(row.content);
      need(!this.decisions.has(row.rowId), "DUPLICATE_DECISION");
      need(row.writtenAtMs >= row.content.decisionAtMs, "WRITTEN_AT", "written before the decision");
      need(row.writtenAtMs - row.content.decisionAtMs <= this.policy.maximumDecisionDelayMs, "BACKFILLED_DECISION");
      need(row.writtenAtMs < row.content.outcomeDueAtMs, "WRITTEN_AFTER_DUE", "the outcome was already due when the decision was written");
    } else if (row.kind === "OUTCOME") {
      keys(row.content, OUTCOME_KEYS, "outcome");
      const decision = this.decisions.get(row.content.decisionRowId) ?? fail("DECISION_UNKNOWN");
      need(decision.side !== "SELL", "SELL_HAS_NO_OUTCOME", "the buy it closes carries the outcome");
      need(!this.outcomes.has(row.content.decisionRowId), "DUPLICATE_OUTCOME");
      const { grossReturn, netReturn, ...input } = row.content, expected = completeOutcome(input, decision);
      need(grossReturn === expected.grossReturn && netReturn === expected.netReturn, "RETURN_MISMATCH");
      if (row.content.result.status === "LABELLED") {
        need(row.writtenAtMs >= row.content.result.exitAtMs, "WRITTEN_AT", "written before the exit");
        need(row.content.result.exitAtMs > this.decisionWrittenAt.get(row.content.decisionRowId)!, "DECISION_WRITTEN_AFTER_EXIT", "the decision was recorded when its result could be known");
      }
    } else if (row.kind === "ORDER_CHECK") {
      checkOrderCheck(row.content);
      const { decisionRowId, checkedAtMs } = row.content, decision = this.decisions.get(decisionRowId) ?? fail("DECISION_UNKNOWN");
      need(!this.checks.has(decisionRowId), "DUPLICATE_ORDER_CHECK");
      need(!this.outcomes.has(decisionRowId), "ORDER_CHECK_AFTER_OUTCOME", "it could have been chosen knowing the result");
      need(checkedAtMs >= decision.decisionAtMs && row.writtenAtMs >= checkedAtMs, "WRITTEN_AT", "checked before the decision or written before the check");
      need(row.writtenAtMs - decision.decisionAtMs <= this.policy.maximumDecisionDelayMs, "BACKFILLED_ORDER_CHECK");
    } else fail("SHAPE", "kind");
    const kept = deepFreeze(row);
    if (kept.kind === "DECISION") { this.decisions.set(kept.rowId, kept.content); this.decisionWrittenAt.set(kept.rowId, kept.writtenAtMs); }
    else if (kept.kind === "ORDER_CHECK") this.checks.set(kept.content.decisionRowId, kept.content);
    else {
      this.outcomes.set(kept.content.decisionRowId, kept.content);
      if (kept.writtenAtMs > this.decisions.get(kept.content.decisionRowId)!.outcomeDueAtMs + this.policy.maximumOutcomeDelayMs) this.late.push(kept.content.decisionRowId);
    }
    this.head = kept; this.count += 1;
  }

  /**
   * The hash of the newest row. Cutting rows off the end leaves a valid shorter ledger, so this has to be kept somewhere else as well (a commit or a report)
   * and compared later with verifyShadowLedger's `expectedHeadSha256`.
   */
  public headSha256(): string | null { return this.head?.rowSha256 ?? null; }

  /** Counts at a time. A sell needs no outcome of its own. */
  public summary(nowMs: number): ShadowLedgerSummary {
    need(time(nowMs) && nowMs >= (this.head?.writtenAtMs ?? 0), "SUMMARY_TIME", "a time at or after the newest row");
    let buys = 0, open = 0; const overdue: string[] = [], results = [...this.outcomes.values()];
    for (const [rowId, d] of this.decisions) {
      if (d.side === "BUY") buys += 1;
      if (d.side === "SELL" || this.outcomes.has(rowId)) continue;
      if (nowMs > d.outcomeDueAtMs + this.policy.maximumOutcomeDelayMs) overdue.push(rowId); else open += 1;
    }
    return Object.freeze({ decisions: this.decisions.size, buys, labelled: results.filter((o) => o.result.status === "LABELLED").length, voided: results.filter((o) => o.result.status === "VOID").length, open, overdue: Object.freeze(overdue), late: Object.freeze([...this.late]) });
  }

  /** What the order side answered to the buy signals so far. */
  public buyChecks(): ShadowBuyChecks {
    const count = { ORDER_POSSIBLE: 0, ON_TARGET: 0, WAITING: 0, BLOCKED: 0 }, unchecked: string[] = []; let sellInstead = 0;
    for (const [rowId, d] of this.decisions) {
      if (d.side !== "BUY") continue;
      const check = this.checks.get(rowId); if (check === undefined) unchecked.push(rowId); else if (check.side === "SELL") sellInstead += 1; else count[check.status] += 1;
    }
    return Object.freeze({ possible: count.ORDER_POSSIBLE, onTarget: count.ON_TARGET, waiting: count.WAITING, blocked: count.BLOCKED, sellInstead, unchecked: Object.freeze(unchecked) });
  }

  private seal(kind: ShadowLedgerRow["kind"], content: ShadowLedgerRow["content"], writtenAtMs: number): ShadowLedgerRow {
    need(time(writtenAtMs), "WRITTEN_AT");
    const rest = {
      schemaVersion: 1 as const, kind, content, sequence: this.count, writtenAtMs, rowId: hash({ kind, content }), previousRowSha256: this.head?.rowSha256 ?? null,
      authority: "PAPER_RESEARCH_ONLY" as const, liveAuthority: "NONE" as const, productionMutationAllowed: false as const, aiAuthority: "ZERO_AUTHORITY" as const,
    };
    const row = deepFreeze({ ...rest, rowSha256: hash(rest) }) as ShadowLedgerRow;
    this.accept(row);
    return row;
  }
}

/** Checks a whole ledger from its first row and returns the chain, ready for the next one. A head noted earlier must still be one of the rows. */
export function verifyShadowLedger(rows: readonly ShadowLedgerRow[], policy: ShadowLedgerPolicy, expectedHeadSha256?: string): ShadowLedgerChain {
  const chain = new ShadowLedgerChain(policy);
  const all = ((): readonly ShadowLedgerRow[] => { try { return Array.isArray(rows) ? Array.from(rows) : fail("SHAPE"); } catch { return fail("SHAPE", "rows"); } })();
  const heads: unknown[] = [];
  for (const row of all) { chain.accept(row); heads.push(chain.headSha256()); }
  need(expectedHeadSha256 === undefined || heads.includes(expectedHeadSha256), "NOTED_HEAD_MISSING", "rows were cut off or rewritten");
  return chain;
}
