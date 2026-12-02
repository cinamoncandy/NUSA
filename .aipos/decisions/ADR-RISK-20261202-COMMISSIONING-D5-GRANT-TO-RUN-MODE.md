# ADR-RISK-20261202-COMMISSIONING-D5-GRANT-TO-RUN-MODE

Status: DECIDED BY THE OWNER (2026-12-02, "option 1, the recommended one"), answering design decision D5 of `WO-RISK-20261202-COMMISSIONING-CP4B-ORDER-PATH` (C4). Scope: how a valid commissioning grant reaches the runtime's order mode. It enables nothing by itself: no release, install, grant or order is part of the PR that implements it. PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `aiAuthority=ZERO_AUTHORITY`, FAIL_CLOSED.

## Problem (found by CP4)
The CP1 verb wrote the grant and left the mode at COLLECT_ONLY (`ordersEnabledByController=false`), and the installed drop-in removes the legacy switch, so no valid grant could ever lead to an order: a runtime in COLLECT_ONLY creates no order path at all.

## Decision (option 1)
The controller verb `grant-orders` is the ONLY writer of a commissioning order mode, and it writes it in the same step as the grant:
1. durable log, nonce record, grant file (last, by atomic rename), exactly as before;
2. the mode file becomes `NUSA_RUN_MODE=PAPER_ORDERS` plus `NUSA_COMMISSIONING_GRANT_ID=<the grant id>` (a separate writer, `writeCommissioningModeFile`; `writeModeFile` still refuses everything but COLLECT_ONLY);
3. the runtime is restarted and the controller verifies, with its own identified `/health`, that the build is the expected one and the runtime reports `PAPER_ORDERS`.
Any failure in step 2 or 3 runs the collect verb: grant removed, mode back to COLLECT_ONLY, runtime restarted and verified, or every unit stopped. The state record never says PAPER_ORDERS (`validateState` still refuses it): the order mode exists only as the pair (mode file, live grant of that id).

Stop, collect, expiry, reboot and a crash all end it, each by an existing mechanism that now also ends the order mode:
- stop and collect remove the grant first and put the mode file back to COLLECT_ONLY;
- the start gate (every start of nusa.service, so a reboot or a crash restart) removes any grant and writes COLLECT_ONLY; the one exception is a start that is not the runtime's own while the runtime is up and the order mode is live (the research job);
- the periodic verify ends the order mode through collect when the grant is past its deadline (the grant's `expiresAt`; one hour after issue for a close-only grant), gone, damaged, from another boot or not the one the mode file names, or when the runtime does not report the order mode; it also removes an orphan grant under COLLECT_ONLY (a crash between the steps);
- the cloud independently refuses every order without a valid grant (CP2), and in this mode the strategy path keeps the "no authority" TradePermission source, so the mode opens no strategy order.

`PAPER_ORDERS` therefore stays unrepresentable without a live valid grant: in the state record always, in the mode file except as the pair above, and in the runtime only for that pair under the mandatory host mode (`NUSA_REQUIRE_RUN_MODE=1`, exact mode, a 32 hex grant id). The installed defaults do not change: the mode file is COLLECT_ONLY, no grant exists, the drop-in still unsets the legacy switch.

## Options not chosen
- A separate commissioning-only mode value (for example `COMMISSIONING`): a second value that every consumer of the mode (health, install checks, the CP4 default-off pins, the phone, scripts) must learn; any one that treats an unknown value as "orders possible" or "the same as PAPER_ORDERS" widens the surface, and the runtime would need the same grant check anyway. Risk: a new mode that outlives its grant and is not recognised as an order mode by an old reader.
- A cloud-side check only, with no mode change: the runtime would have to create the order path (writer lease, loop, boundary) in COLLECT_ONLY whenever a grant file appears. Risk: COLLECT_ONLY would no longer mean "no order path", the CP4 default-off guarantee and `/health` runMode would be false statements, and a grant file would start the order machinery by itself, with nothing on the host side recording or ending it.

## Consequences
- The controller restarts the runtime when the grant is issued and when the order mode ends: a short collector gap each time (accepted by the owner with the option).
- Release and maintenance verbs refuse while the order mode is on (`ordersOffEverywhere` requires the COLLECT_ONLY mode file).
- Review focus: `deploy/control/nusa-control.js` (`enterOrderMode`, `readHostMode`, `liveOrderGrant`, `endOrderMode`, the gate branch), `apps/cloud/src/runtime.ts` (`isCommissioningOrderMode`), and the CP4 default-off pins, which are unchanged.

## Review notes (CP4b review)
- The commissioning route in the boundary is taken before the strategy intent, cash and quote checks, not before every strategy read: the strategy snapshot, strategy working-order block, P0 and candidate-binding checks run first (fail closed: they only block or divert). Strategy state never feeds commissioning sizing.
- The 6 600 / 8 000 KRW round-trip guarantee holds for depth-bearing quotes only; without depth, or for SELL notional, the ledger may refuse (a refusal, never a wrong fill).
- A close-only grant keeps the order mode one hour from issue (not until its expiry); the cloud close window still bounds actual orders (SELL only).
