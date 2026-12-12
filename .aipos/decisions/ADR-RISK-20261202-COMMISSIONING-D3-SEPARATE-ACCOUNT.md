# ADR-RISK-20261202-COMMISSIONING-D3-SEPARATE-ACCOUNT

Status: DECIDED BY THE OWNER (message "별도계좌", 2026-12-02 KST), answering owner decision D3 of `docs/COMMISSIONING_PERMIT_DESIGN_2026-11-30.md` section 8 and `ADR-RISK-20261130-COMMISSIONING-PERMIT.md`. Scope: how commissioning orders are kept out of strategy evidence. It enables nothing: orders stay OFF; no grant, controller verb, order path or permit store row is created by this decision.

## Decision
Commissioning orders live in their **own PAPER account**, `paper-commissioning` (`apps/cloud/src/commissioningAccount.ts`), never in the strategy account. The fail-closed read-layer filter that the design kept as a fallback is not the isolation mechanism; the filter helper `permitClassFilter.ts` stays only as a second layer for any store that is NOT scoped by account.

## Why it is safer
Every read of account state (`cloud_paper_accounts`, its history, the writer lease) is scoped by `account_id`; the only two places that open a PAPER account repository for strategy use take the id from `paperAccountIdForCapital(...)` ("paper-default" or "paper-krw-<n>"), which can never be `paper-commissioning`. So commissioning cash, positions, fills, fingerprint and P&L cannot reach the strategy ledger, its reconciliation or any consumer that reads it. The accounting ledger keeps reconciling against every fill of ITS account, without a per-row filter.

## What this changes in the work orders
- CP3 (WO-RISK-20261201-CODEX-COMMISSIONING-CP3-EVIDENCE-EXCLUSION): the per-consumer row filtering of every ledger reader (C2) is no longer the mechanism. CP3 reduces to: name the account and refuse it where a strategy account is meant (done in `commissioningAccount.ts` with a source-pin test of the two construction sites), the phone label (C3), and the open item below.
- CP2 (not in scope here) must create and use the account, and must ALSO satisfy the open item below.

## Open item that CP2 must close (not decided here)
Some evidence stores are not scoped by account. A commissioning decision, order or outcome written to one of them would reach strategy consumers. The independent review of this PR found these by grepping their CREATE statements (partly heuristic; CP2 must re-grep at the time of work, the list is a floor):
- no account column (shared): `paper_learning_observability_events`, `paper_realized_periods` (its producer takes an account boundary but the table has no account key), `paper_scenario_evidence`, `risk_decision_evidence`, `risk_paper_approvals`, `trade_permission_records`, `trade_permission_evidence`, `ai_outcome_attribution_memory_events`, `evolution_learning_ledger_events`, the `research_*` tables, `execution_fills`, `order_execution_records`, `position_ledger_entries`, `decision_evidence`, `evaluation_traces`;
- scoped by `account_id` (safe by construction): `cloud_paper_accounts`, `cloud_paper_account_history`, the fill ledger, `cloud_paper_writer_leases`, `risk_daily_loss_state`, `risk_order_state`, `risk_idempotency_records`.
Recommendation, to be confirmed in the CP2 review: a commissioning order writes NOTHING to any store of the first list, and a CP2 test fails if it does. For each store of that list CP2 states either "stays unwritten" or "gets a permitClass column and its readers filter on it" (the fail-closed `isStrategyEvidence` rule of the CP3 first commit, removed from this PR because nothing reads it yet, can be brought back for that, wired).

Two guards belong to CP2 or later and are NOT in this PR: `cloudPaperRiskAccountScope.resolveRiskAccountId` accepts any explicit account id that passes the id rule (including the commissioning id; CP2 decides whether that is wanted), and `scripts/reset-paper-writer-lease.js` can reach any account through its `accountId` option.

## Not decided here
Creating the account (CP2), its capital (the design proposes the same small notionals), the grant, the controller verb (D4), Stage B. Each needs its own written approval.

## CP2 implementation notes (added with the CP2 code, PR #3409)
- The commissioning account's risk gate is a fresh in-memory gate (its own throw-away database, so no shared evidence store is written). Its loss and daily counters therefore reset on every restart. The kill switch and the P0 check still apply to every commissioning order, and no risk limit, threshold or capital was changed.
- The binding limits are the grant's own caps, enforced by the commissioning authority for EVERY order in the commissioning account whatever the statistical answer: 4 orders per KST day and per grant (slots are durable and survive a restart), 1 open position, at most 10 000 KRW per order, one market, one baseline strategy, a grant of at most 24 h and 7 days in total (the 7-day total is counted by the controller).
- The notional cap is checked at the tick price with 1 % headroom for the fill price (quantity x price x 1.01 <= cap); the simulator's slippage and fee are a few basis points.
- The strategy parameter hash pinned in the grant is not enforced at the boundary (the intent carries none); it is checked only when a caller supplies one.
