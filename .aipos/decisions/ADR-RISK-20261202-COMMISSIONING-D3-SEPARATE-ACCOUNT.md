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
Some evidence stores are not scoped by account (for example `paper_learning_observability_events`, decision traces, outcome calibration inputs). A commissioning decision or outcome written to such a store would reach strategy consumers. Recommendation, to be confirmed in the CP2 review: commissioning writes go to the commissioning account only, a commissioning order writes NOTHING to any shared evidence store, and a CP2 test fails if one does. Where a shared store must carry a commissioning row, the row carries `permitClass=COMMISSIONING` and its readers filter through `isStrategyEvidence`.

## Not decided here
Creating the account (CP2), its capital (the design proposes the same small notionals), the grant, the controller verb (D4), Stage B. Each needs its own written approval.
