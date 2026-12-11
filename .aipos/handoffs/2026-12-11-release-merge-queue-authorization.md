# Merge-group authorization handoff — 2026-12-11

## Result

The stale successful `nusa/release-authorized` PR-head status no longer authorizes an update by itself in the candidate design. The canonical Release workflow only enqueues the exact audited head. A separate required `merge_group` job binds the queued synthetic commit to that PR, reruns both release-control gates, and publishes the App status on the synthetic SHA only as its last step. The job's own required Actions check provides a run-bound result; a cancelled or failed run cannot leave that job check green.

The queue workflow must be enabled by the owner before the existing Release path is re-enabled. `NUSA_RELEASE_MERGE_QUEUE_READY` remains unset until GitHub settings are read back. The first PR is protected-path bootstrap work because it changes the canonical workflow and path guard. The helper cannot be fetched from the pre-merge base during that first merge; after bootstrap, future merge-group runs fetch it from the immutable main base.

## Changed behavior and safety

- The Release App token can write pull-request queue admission and commit statuses, but has no `contents:write` permission. Direct `PUT /pulls/{number}/merge` was removed from the workflow.
- The merge-group binder accepts GitHub's exact single-PR queue ref, exact base/current main, current PR head, and a merge-group commit whose two parents are the audited base and exact PR head.
- It checks the latest exact App status on PR head and its canonical Release run. That run may be `in_progress`: it must wait for the queue result, so requiring it to finish before the merge-group check would deadlock. Cancelled and failed runs are rejected.
- The merge-group job invalidates any prior authorization on the group SHA, reruns both deterministic gates against the immutable base, rebinds PR/main/status after gates, and makes a verified success status the final step.
- PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY, Risk, orders, deployment, and host behavior are unchanged.
- The latest owner-supplied core trading master keeps this release-authorization fix as a narrow active blocker; it does not expand authority. After this work, resume P0 PAPER blockers and the official initial-risk/settlement contracts. Its independent Validator/Audit/Release requirement remains in force, so the candidate stays Draft and no self-approval is permitted.

## Local evidence

- Focused suite: **83/83 passed**. The run covered the new merge-group contract, direct-merge absence, App scope, exact status identity, gate/revalidation order, single-PR queue ref binding, canceled/failed run rejection, prior gate and path-rule checks, and the 32-case release-control rehearsal.
- Workflow authority-map tests: **17/17 passed**. The first full validator run identified the new job's undeclared `id-token: write`; the authority map and a focused regression assertion now declare exactly that OIDC scope, secret use, and protected environment.
- `pnpm run preflight` and `pnpm run validate:full`: **passed** on a separate full-tree clone in tmpfs. The clone avoided the candidate's sparse checkout and left the original worktree untouched.
- Workflow action SHA pin and input checks passed; workflow authority map passed for **57 workflows**; AIPOS YAML passed for **977 files**; provenance, drift, conformance, index, 28 embedded Bash blocks, and `git diff --check` passed.
- Exact-head GitHub CI and hosted `merge_group` behavior remain pending until the candidate is published. The latest read-only GitHub check found main at `f771fb1b6d345051809f1aa60b3380401cf7836f`, no matching open PR, and no remote branch with this work-order name.
- Draft PR #3517 was opened at `32847709abec41529c5c53f63f812d4944549a77`. That CI exposed two Windows CRLF parsing failures, fixed in `bc2238e3949b30dbea8349efd9db69050d61e152`; CI on that head then exposed three old direct-merge assertions and a completion resolver that still required the removed `Canonical expected-head merge` step. The candidate now checks queue admission, resolves `Wait for exact audited merge-queue result`, and keeps backward compatibility for completed historical direct-merge runs. Local checks pass for the 18-test deterministic workflow suite and the 6-test audit-release source contract. The shared filesystem is full, so dependency-based TypeScript/full-repository validation relies on the next exact-head CI. The latest owner master also requires independent Validator/Audit/Release criteria, so the PR remains Draft with no self-approval.
- No queue entry was enqueued, status written, Release dispatched, Worker called, Cloudflare action run, host accessed, or trading operation performed. The PR is still pending publication; repository settings remain unchanged.


## P0 blocker closure-reference follow-up

- The merge-group binder now reads the complete GraphQL `closingIssuesReferences(first:100)` connection and fails closed if the list is incomplete or malformed.
- Authorization is blocked if any matching open canonical P0 issue is absent from those GitHub-resolved closing references. PR body text, including negated text such as “does not close #903”, no longer grants an exception.
- Synthetic regressions cover negated prose, two simultaneous blockers with only one closed, all blockers explicitly closed, and missing, incomplete, or invalid closing references.
- Isolated-source Node regression fixture passed 8/8. Exact-head CI run 48816347405 passed on code-bearing head 6ff2766d99b260235bbc0520ad5d925589b26146, with 2 optional causal jobs skipped. Companion runs 48816347285, 48816347201, 48816347322, 48816347221, and 48816347284 all succeeded. Earlier d32 CI is not evidence for this change. Local full-tree preflight was unavailable with only 1.8 MB free; CI validation passed.

## Owner actions after a Draft PR

1. Review the protected-path bootstrap PR and merge it through the owner-controlled path. Do not require the newly introduced merge-group job for this first bootstrap merge because the binder is not present on the old base.
2. Enable the main-targeted merge queue with at most one PR per group and merge-commit strategy.
3. Require both `nusa/release-authorized` from App ID 4935691 and `Autopilot Deterministic Audit Release / merge-group-authorization` on the merge-group SHA. Keep the App-only Restrict updates rule and existing no-bypass/PR protections.
4. Read back the effective settings and then set `NUSA_RELEASE_MERGE_QUEUE_READY=true`.
5. Verify the first real queue run's group SHA, exact parent/head binding, both gates, required check, and exact-main merge. Do not deploy as part of this work order.
