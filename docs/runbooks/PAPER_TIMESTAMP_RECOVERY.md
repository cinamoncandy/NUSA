# PAPER timestamp recovery

This procedure applies when a PAPER risk gate reports `INVALID_ORDER_TIMESTAMP`
or ledger reconciliation reports `INVALID_FILL_TIMESTAMP:<fillId>`.

## Stop and preserve

1. Stop the PAPER strategy and disable automatic PAPER execution. Do not retry the
   rejected command while the timestamp blocker is present.
2. Preserve the database and related local evidence unchanged. Make a read-only
   copy before any repair work and record the copy's SHA-256, capture time, app
   version, and account identifier. Do not edit the original database in place.
3. Record the complete blocker, including the fill ID, from the PAPER
   operational preflight or risk decision.

## Prove the instant

For the named fill ID, the operator must inspect the durable PAPER order/fill
record and its associated immutable order event, audit evidence, or persisted
broker response. Confirm that the evidence refers to the same account, market,
side, quantity, price, and fill ID. The evidence must contain either an explicit
UTC/offset timestamp or an unambiguous epoch timestamp recorded with the fill.
A timezone-less wall-clock string, neighboring fill, host timezone, app log
arrival time, or inferred sequence is not proof of the instant.

Preserve the evidence source and its checksum in the recovery record. If
multiple sources disagree, stop and keep the account blocked until the conflict
is resolved. Do not derive a timestamp from current machine settings.

## Approval and correction

The PAPER account owner reviews the evidence and proposed UTC instant. A
different authorized safety reviewer must independently verify the source and
approve the correction before any persisted record is changed. The person who
prepared the repair cannot provide the independent approval.

There is no automatic timestamp migration. After both approvals, use the
repository's separately approved, audited PAPER data-repair procedure to write
the proven instant in explicit UTC form (for example, `2026-12-28T15:30:00.000Z`)
to a repaired copy. Keep the original copy unchanged and preserve a before/after
diff. If no approved repair mechanism is available, do not edit the database
manually; leave PAPER execution blocked and request a reviewed repair tool or
procedure.

## Recovery record

Record all of the following in the incident/work-order record:

- fill ID and the original raw timestamp;
- account and matching fill attributes (market, side, quantity, and price);
- evidence source location, evidence checksum, and the exact UTC instant proved;
- before-copy checksum and the before/after record diff;
- operator name and timestamp of the proposed correction;
- independent reviewer name, approval, and approval timestamp;
- repair procedure/tool version and the post-repair database checksum;
- reconciliation and preflight results after restart.

Restart PAPER with automatic execution still off. Confirm the ledger
reconciliation and operational preflight pass and that the corrected fill is
counted on the expected UTC risk day. The owner may resume PAPER operation only
after the independent reviewer has recorded the successful verification.

## If proof is unavailable

Do not guess, normalize, or automatically rewrite the timestamp. Keep the
account blocked, preserve the evidence and blocker, and escalate to the PAPER
account owner and safety reviewer for a reviewed repair path. No order may be
authorized from the unresolved history.
