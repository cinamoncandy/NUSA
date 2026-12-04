# Handoff 2026-12-02: commissioning CP4 dry run (draft PR, orders stay OFF)

Work order: WO-RISK-20261202-COMMISSIONING-CP4-DRY-RUN. Branch `claude/cp4-dry-run`. Draft PR; needs a non-author review of the exact head and the owner's say-so on the touched phone files before Ready. No release, grant, install or order is part of it.

Added: the fake-host dry run (real CP1 verb, real grant bytes, production boundary and commissioning account), the T2 default-off pins, the phone label and strategy-summary exclusion, the release proposal `docs/COMMISSIONING_RELEASE_PROPOSAL_2026-12-02.md`. Removed the dead `ALLOC` lines from `tests/commissioning-boundary.test.js` and added the expired-grant-with-PERMIT case.

Blocked or open (details in the proposal, section 7): no commissioning PortfolioPlan source inside allowed paths; plan must fit both account equities; ledger refuses 6600 and 8000 KRW; the controller cannot select PAPER_ORDERS. Next safe action: independent review, then an owner decision on a CP4b work order. CP5 is the owner's.
