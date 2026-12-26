# Handoff 2026-12-02: commissioning CP4b order path (draft PR, orders stay OFF by default)

## Current status as of 2026-12-05

PR #3414 is CLOSED/MERGED: final head 73ea1e894143cf5adddab16176b593f76c0995f4, merge commit 8997cad08abfaf552dd9132b2a7473272d96f379, merged 2026-12-02T15:42:40Z. Exact-head checks passed 7/7 and merge-commit checks passed 6/6. GitHub lists zero formal review submissions. This merge did not install a controller, create a grant, or place an order. CP5 remains owner-only, and CP7 remains blocked until its first-grant prerequisite is satisfied.

The sections below are implementation-time history; Draft and review-pending references are historical.

Work order: WO-RISK-20261202-COMMISSIONING-CP4B-ORDER-PATH (the work-order PR #3411 is separate). Branch `claude/cp4b-order-path`. Draft PR, release-path-sensitive: it needs a non-author review of the exact head. No release, install, grant or order is part of it. Owner decision D5 = option 1 (`.aipos/decisions/ADR-RISK-20261202-COMMISSIONING-D5-GRANT-TO-RUN-MODE.md`).

Done: C1 `apps/cloud/src/commissioningPlan.ts` (plan source, grant-capped, only with a valid grant and an open account); C2 account matching in `cloudPaperExecutionBoundary.ts` (commissioning decided before any strategy-account state is read; plan from the commissioning account's own numbers; no commissioning state feeds a strategy decision); C3 root cause of the 6 600 / 8 000 KRW refusal (loop rounds the fill notional, ledger truncates it, VWAP float step 49 999 999.99999999) avoided in the commissioning path by the lot search, the shared defect reported with a proposed one-line patch (not applied); C4 the D5 mode step in `deploy/control/nusa-control.js` plus `isCommissioningOrderMode` in `runtime.ts`. EXECUTION blob rebound (source blob only, no level or status claim) in `moduleQualificationV1.ts` and the requalification test pin, as #3409 did. The release proposal is corrected.

Changed tests (not the default-off pins): the CP1 grant tests and the CP4 dry run assert the new behaviour of the verb (it now enters the order mode); the two source pins of the runtime construction call (`commissioning-boundary.test.js`, `cloud-runtime-canonical-risk-wiring.test.js`) were updated for the commissioning-only authority line, and a pin was added that the commissioning route needs the no-authority singleton. The four statistical sites are unchanged in number (the route adds no statistical question). `commissioning-default-off.test.js` and the CP2 golden no-grant test are unchanged and green.

Open: shared ledger/loop notional patch (own work order); caps of 5 050 to 5 100 KRW allow no order (headroom); the order mode ends up to about 5 minutes after expiry (verify timer). CP5 (by-hand controller install, Stage B message, first grant) is the owner's. Next safe action: non-author review of the exact head; CI (`check-runtime`, `validate:full` on Node 24).
