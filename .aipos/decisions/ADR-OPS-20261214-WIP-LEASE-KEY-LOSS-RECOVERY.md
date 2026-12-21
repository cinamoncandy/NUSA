# ADR-OPS-20261214: Owner-controlled WIP/Lease key-loss recovery

**Status:** OWNER-APPROVED IMPLEMENTATION CANDIDATE, 2026-12-14. This decision authorizes a separately reviewed recovery tool and tests. It does not authorize running the mutating `--apply` path, changing the environment secret, re-enabling lease mutations, or creating a WIP claim.

## Context

The original encryption key for `nusa-wip-lease-state` is unavailable, and the currently configured key does not authenticate the persisted AES-256-GCM state. The existing workflow correctly refuses to read or mutate that state. Replacing its secret alone cannot restore access.

At inspection, `main` was `0fc7e0d1af8336d34f25d8901729922a3baa76be`; the state ref and bootstrap marker both pointed to `65bc289200a66196018dc772ad7817c7e74a9753`, whose GitHub commit timestamp was `2026-12-13T23:57:01Z`. This evidence is a planning snapshot only. The migration tool must re-read and validate every condition at execution time.

## Decision

Add a one-time, owner-run CLI migration that appends a new encrypted state commit using a freshly generated key and the existing state ref's exact current SHA as its sole parent. The tool must:

- run the current read-only activation preflight and require PASS;
- require an exact expected state SHA, the protected environment, a valid state/bootstrap ref pair, the bootstrap marker as an ancestor, and a canonical one-file tree containing a structurally valid encrypted state envelope;
- require GitHub commit verification metadata with `verified=true`, `reason=valid`, and a valid server-provided `verification.verified_at`; measure the one-hour lease TTL plus five-minute safety margin from that timestamp, never from user-controlled Git author/committer dates;
- disable `NUSA_GITHUB_WIP_LEASE_ENABLED` before the state write and leave it disabled;
- preserve the old encrypted state in Git history, keep the marker ref unchanged, and create a child commit updated with `force:false` only;
- write schema v3 with an empty lease/receipt set, a fresh random epoch, and encrypted recovery provenance naming the exact previous state SHA;
- decrypt and validate the written state with the new key and verify the exact ref, parent, provenance, empty contents, and unchanged marker before reporting success;
- require the operator to replace the environment secret with the fresh key after read-back verification. Old requests then fail authentication under the new key. New claim envelopes must be created only after that secret replacement.

The old state cannot be decrypted, so the old receipt set cannot be retained. This migration is permitted only after the conservative lease-expiry interval and a fresh key change invalidate all pre-migration request envelopes. Git author and committer timestamps are forgeable and do not prove when GitHub verified the commit; a missing, invalid, stale, future, malformed, concurrent, or denied verification check fails closed. If any check is missing, stale, malformed, concurrent, or denied, the tool fails closed. It never deletes, resets, force-updates, or bootstraps either ref.

## Execution boundary

Implementation and exact-head review are authorized. Live execution remains a separate human/environment step after code review and integration: generate and back up a new key locally, run `--plan`, inspect its result, then run `--apply` with the exact verified SHA and work-order approval ID. Keep mutation disabled afterward, replace the environment secret only after the script verifies the new state, run preflight again, and confirm status. Do not create a lease as part of recovery.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
