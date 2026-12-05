import { SqliteDatabase } from "../../../packages/storage/src/index";
import { CloudPaperCanonicalRiskGateway } from "./cloudPaperCanonicalRiskGateway";
import {
  CommissioningAuthority, CommissioningOrderPort, SqliteCommissioningReservationStore, fileClockMarkStore, nodeGrantFs, readKernelBootId,
  type CommissioningAccountView, type CommissioningReservationStore, type GrantFs, type ClockMarkStore, type ReservationDatabase
} from "./commissioningAuthority";
import { buildCommissioningPortfolioPlan } from "./commissioningPlan";
import { cloudPaperRiskLimitsForCapital } from "./paperRiskLimitScaling";
import { PaperTradingExecutionLoop, SqliteCloudPaperAccountRepository, paperAccountIdForCapital } from "./paperTradingExecutionLoop";

/**
 * CP3, owner decision D3 (2026-12-02, "별도계좌"): commissioning orders live in their OWN PAPER account, never in the strategy account.
 *
 * Every read of account state (cloud_paper_accounts and its history) is scoped by account_id, so a separate account cannot mix into the strategy
 * account's ledger, fills, fingerprint or evidence. The strategy account is always paperAccountIdForCapital(...) ("paper-default" or "paper-krw-<n>").
 * This module only names the commissioning account and refuses it where a strategy account is meant; it creates no account, order, grant or write.
 */

/** Accepted by the account repository's id rule (^paper-[a-z0-9_-]{1,64}$) and never produced by paperAccountIdForCapital. */
export const COMMISSIONING_PAPER_ACCOUNT_ID = "paper-commissioning";

/** True for the commissioning account id and for any spelling that could be confused with it (case, spaces, a suffix). Fails closed on non-strings. */
export function isCommissioningAccountId(accountId: unknown): boolean {
  if (typeof accountId !== "string") return true;
  return accountId.trim().toLowerCase().startsWith(COMMISSIONING_PAPER_ACCOUNT_ID);
}

/** Throws unless the id is a well-formed account id that is clearly NOT the commissioning account. Use it wherever strategy evidence is read or produced. */
export function assertStrategyAccountId(accountId: unknown): asserts accountId is string {
  if (typeof accountId !== "string" || !/^paper-[a-z0-9_-]{1,64}$/.test(accountId) || isCommissioningAccountId(accountId)) {
    throw new Error("STRATEGY_EVIDENCE_ACCOUNT_INVALID");
  }
}

/**
 * The ONLY way the strategy PAPER account id is made: paperAccountIdForCapital, checked to be a well-formed id that is not the commissioning account.
 * Both places that open a strategy PAPER account repository use it, so the commissioning account can never be opened as the strategy account.
 */
export function strategyPaperAccountId(initialCapitalKrw: number): string {
  const accountId = paperAccountIdForCapital(initialCapitalKrw);
  assertStrategyAccountId(accountId);
  return accountId;
}

/** Starting cash of the commissioning account: small on purpose, the grant caps each order at 10 000 KRW. Not a strategy capital and not read from configuration. */
export const COMMISSIONING_INITIAL_CAPITAL_KRW = 100_000;

export interface CommissioningAccount {
  readonly accountId: typeof COMMISSIONING_PAPER_ACCOUNT_ID;
  readonly loop: PaperTradingExecutionLoop;
  /** A risk gate for THIS account only. It runs on its own throw-away in-memory database, so its approvals and decision rows cannot reach any shared evidence store. */
  readonly riskGate: CloudPaperCanonicalRiskGateway;
  /** Releases the account's writer lease (shutdown, and tests). */
  readonly close: () => void;
}

/**
 * CP2: the ONLY place the commissioning PAPER account is opened (the strategy account is opened by strategyPaperAccountId at its two sites).
 * Called lazily by the runtime, and only once a valid grant exists; it takes its own writer lease, repository and loop. Strategy ledger,
 * fingerprint and evidence are not touched: every account row is scoped by account_id.
 */
export function openCommissioningAccount(options: {
  readonly database: SqliteDatabase;
  readonly sourceCommitSha: string;
  readonly readP0State: () => Readonly<{ openP0: boolean }>;
}): CommissioningAccount {
  const repository = new SqliteCloudPaperAccountRepository(options.database, { accountId: COMMISSIONING_PAPER_ACCOUNT_ID, deferWriterLease: true });
  repository.startWriterLease();
  const loop = new PaperTradingExecutionLoop({ initialCapital: COMMISSIONING_INITIAL_CAPITAL_KRW, repository, readP0State: options.readP0State });
  const riskGate = new CloudPaperCanonicalRiskGateway({
    database: new SqliteDatabase(":memory:"), initialCapital: COMMISSIONING_INITIAL_CAPITAL_KRW, limits: cloudPaperRiskLimitsForCapital(COMMISSIONING_INITIAL_CAPITAL_KRW),
    accountId: COMMISSIONING_PAPER_ACCOUNT_ID, sourceCommitSha: options.sourceCommitSha
  });
  return Object.freeze({ accountId: COMMISSIONING_PAPER_ACCOUNT_ID, loop, riskGate, close: () => repository.close() });
}

/**
 * CP2 runtime wiring: the port the boundary asks and the lazy account opener. Nothing is created here that touches a store: the grant
 * directory is read when an order needs it, the reservation table is created on the first valid grant, the account on the first order that
 * needs it. With no grant, `openAccount` answers undefined and the port answers NO_GRANT, so no order differs from today.
 */
export function createCommissioningBoundaryOptions(options: {
  readonly database: SqliteDatabase;
  readonly sourceCommitSha: string;
  readonly readP0State: () => Readonly<{ openP0: boolean }>;
  readonly clockMarkPath: string;
  readonly now?: () => number;
  readonly fs?: GrantFs;
  readonly grantDir?: string;
  readonly readBootId?: () => string;
  readonly marks?: ClockMarkStore;
  readonly reservations?: CommissioningReservationStore;
}): { readonly port: CommissioningOrderPort; readonly openAccount: () => CommissioningAccount | undefined; readonly planFor: NonNullable<import("./cloudPaperExecutionBoundary").CommissioningBoundaryOptions["planFor"]> } {
  const authority = new CommissioningAuthority({
    fs: options.fs ?? nodeGrantFs, now: options.now ?? Date.now, runningBuildSha: options.sourceCommitSha, readBootId: options.readBootId ?? readKernelBootId,
    marks: options.marks ?? fileClockMarkStore(options.clockMarkPath), ...(options.grantDir === undefined ? {} : { grantDir: options.grantDir })
  });
  let account: CommissioningAccount | undefined;
  let store: CommissioningReservationStore | undefined = options.reservations;
  const reservations: CommissioningReservationStore = {
    has: (g, c) => (store ??= new SqliteCommissioningReservationStore(options.database as unknown as ReservationDatabase)).has(g, c),
    counts: (g, d) => (store ??= new SqliteCommissioningReservationStore(options.database as unknown as ReservationDatabase)).counts(g, d),
    reserve: (r) => (store ??= new SqliteCommissioningReservationStore(options.database as unknown as ReservationDatabase)).reserve(r)
  };
  const readAccount = (market: string): CommissioningAccountView => {
    if (account == null) return { heldQuantity: 0, openPositions: 0 };
    const state = account.loop.snapshot();
    return {
      heldQuantity: state.positions.filter((p) => p.market === market).reduce((sum, p) => sum + p.quantity, 0),
      // One unit per market with exposure: a held position, or a BUY still working (a part-filled BUY is one unit, not two).
      openPositions: new Set([...state.positions.filter((p) => p.quantity > 0).map((p) => p.market), ...(state.workingOrders ?? []).filter((o) => o.side === "BUY").map((o) => o.market)]).size
    };
  };
  return {
    port: new CommissioningOrderPort({ authority, reservations, readAccount }),
    // CP4b C1: only with a valid grant AND an opened commissioning account; sized from that account's own numbers and the grant's cap.
    planFor: (tick, decision) => {
      if (account == null || (decision.action !== "BUY" && decision.action !== "SELL")) return undefined;
      const state = authority.current();
      if (!state.ok) return undefined;
      const snapshot = account.loop.snapshot();
      return buildCommissioningPortfolioPlan({
        // CP6: the per-market minimum comes from the GRANT's market; a tick of any other market still gets a plan and the authority refuses it (CAP_MARKET).
        market: tick.market.trim().toUpperCase(), grantMarket: state.grant.caps.market, decision: { action: decision.action, decidedAt: decision.decidedAt, confidence: decision.confidence, risk: decision.risk, allocation: decision.allocation },
        equity: snapshot.equity, cash: snapshot.cash, maxOrderNotionalKrw: state.grant.caps.maxOrderNotionalKrw, referencePrice: tick.price, now: tick.now, observedQuote: tick.observedQuote
      }) ?? undefined;
    },
    openAccount: () => {
      if (!authority.current().ok) return undefined;
      account ??= openCommissioningAccount({ database: options.database, sourceCommitSha: options.sourceCommitSha, readP0State: options.readP0State });
      return account;
    }
  };
}
