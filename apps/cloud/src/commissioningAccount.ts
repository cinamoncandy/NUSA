import { paperAccountIdForCapital } from "./paperTradingExecutionLoop";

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
