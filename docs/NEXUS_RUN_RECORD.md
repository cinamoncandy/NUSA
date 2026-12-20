# NEXUS run record: checkpoint and safe resume (P0)

Model independent: Claude, Codex or a person use the same CLI (`scripts/nexus-run.js`) and library (`scripts/lib/nexus-run.js`). It lives inside the repository, adds no service, and grants no authority (it never claims, renews or releases a WIP/Lease, never deploys, never touches a trade path). Safety stays PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED; independent Validator, Audit and Release are unchanged.

## What it solves

A repeated multi-step operation (merge wait, release SHA check, release, post-release measurement) was re-typed by hand and lost on every context reset. A record now stores which step finished, with what key, so a restart continues instead of repeating a side effect. Measured pain it targets: 7 failed host releases on 2026-12-16 from a mistyped input, and manual re-entry of the same sequence in every session.

## Gate before any step (`begin` and `verify`)

Every check fails closed; a check that cannot be made is a refusal.

| Check | Refusal code |
|---|---|
| record checksum, shape and enums | `CHECKPOINT_CORRUPT` |
| git HEAD equals the HEAD the run started on | `HEAD_MISMATCH` |
| content of the work-order scope files unchanged (a created or deleted file counts) | `SCOPE_CHANGED` |
| checkpoint not older than 24 h (and not from the future) | `CHECKPOINT_STALE` |
| lease attestation present, fresh (5 min), lease id, work item and branch match, at least 1 min left, same epoch | `LEASE_UNVERIFIED`, `LEASE_VIEW_STALE`, `LEASE_LOST`, `LEASE_EXPIRED`, `LEASE_EPOCH_CHANGED` |

The lease attestation is the existing WIP/Lease `stateView` JSON, supplied by whoever can read the lease (`--lease-view file`). A run that declares `--no-lease` (read-only work) skips it. The lease implementation is not used or changed here.

## Step rules

- Steps run in order, one in flight at a time.
- Same step, same key, already DONE: `SKIP` (the side effect is not repeated). Different key: `KEY_CONFLICT`.
- A step left IN_PROGRESS (crash, kill) is never re-run: `STEP_IN_PROGRESS_UNKNOWN_OUTCOME`. State what happened with `reconcile --outcome DONE | FAILED_NO_EFFECT | UNCERTAIN`; UNCERTAIN stops the run.
- Retry budget per step (default 2). `LEASE_LOST`, `PERMISSION_DENIED`, `POLICY_VIOLATION`, `UNCERTAIN_EXTERNAL_CHANGE` are never retried.
- One writer at a time (lock file). A leftover lock is never broken automatically (`RUN_LOCKED`).

## Handoff between agents

`handoff --from claude --to codex` seals a new revision and writes `.aipos/runs/<run>.handoff.json` (next step, done steps, head, scope digest, checksum, and the sealed run record itself, which holds the lease id and epoch but no secret or lease contents). Commit that packet. The run record is git-ignored, so the packet is what lets an agent on another machine resume: the receiver runs `accept --packet <file>`, which validates the packet and the record checksum, writes the record only if there is no local copy or the local copy is strictly older on the same lineage (a newer or diverged copy is refused with `REVISION_CONFLICT`, the same packet twice is a no-op), and then must still pass `verify` with its own HEAD, scope and lease view before any step. Importing grants no authority.

## Files

Records are `.aipos/runs/<run>.json` (git-ignored). Only `*.handoff.json` is committed.

## Evidence (tests/nexus-run.test.js, 17 tests)

Corrupt, truncated, hand-edited and forged-enum checkpoints; HEAD, scope and age; all lease-loss forms; idempotent skip; crash mid-step with a real process; retry budget and non-retryable classes; reconcile outcomes; handoff verify by the receiver; leftover lock.

Not yet measured: time saved and repeat-error rate against the pre-NEXUS baseline. Independent validation is not claimed.
