# WIP/Lease simplification: input from Claude (server, data, UI, NEXUS lane) to MAIN

Status: analysis and proposal only. It changes no authority, setting, workflow or lease code and duplicates no MAIN-owned code. MAIN owns the decision and the implementation; nothing here is approved scope.

## 1. Existing coordination mechanisms (all read in the repository)

| Mechanism | What it already does | Where |
|---|---|---|
| Work order plus claim branch | Names the work, its scope files and its owner; duplicate work is found by searching open PRs and branches of the same work order id | `AGENTS.md` (claim rule), `.aipos/work-orders/` |
| AIPOS state | Active work and authority-impact conflicts, 119 records in `.aipos/state.d/` plus `state.yaml` | `.aipos/` |
| Git and the release path | Merge conflicts, exact-head CI, one serialized audit and release per dedupe key, owner-only paths for release-control files (`RELEASE_CONTROL_PATH_RULE`), Autopilot reconverge when main moves | `autopilot-deterministic-audit-release.yml`, `workflow-authority-map.json` |
| NEXUS run record | Binds a run to a work order, branch, HEAD and a digest of the work-order scope files; resume is refused on HEAD, branch, scope or age change | `scripts/lib/nexus-run.js` |
| NEXUS lease attestation | Optional per run: a run created with `--no-lease` needs no lease; a run with a lease is refused with `LEASE_UNVERIFIED`, `LEASE_LOST`, `LEASE_EXPIRED` or `LEASE_EPOCH_CHANGED` | `verifyResume`, pinned by `tests/nexus-run.test.js` |
| Autopilot execution lease | A separate lease state (`LEASED` and related states) for autonomous execution | `apps/autopilot/src/autonomousExecutionState.ts` |
| GitHub WIP/Lease (central) | Owner-only manual workflow over an AES-GCM encrypted state ref: at most 2 active claims, unique work item, branch and conflict key, 1 hour TTL | `scripts/github-wip-lease*.js`, ADR-OPS-20261208 |

## 2. Overlap

| Function | Provided by | Redundant with the central lease? |
|---|---|---|
| Register work (id, branch, scope) | work order, claim branch, PR, NEXUS run | Yes: the lease registers the same work item and branch again |
| Hold state | AIPOS state, NEXUS run, Autopilot lease, lease state ref | Four stores. Core instructions section 19 forbids a parallel status store |
| Detect conflict | git, PR merge state, reconverge, work-order scope, NEXUS scope digest | Yes for files. Not for exclusive use of a resource that is not a file |
| Limit parallelism | only the lease (2 active claims) | No: the one function with no equivalent |
| Expire a stale claim | only the lease TTL | No equivalent |

The lease is unique in two things: a cross-agent cap on active work and expiry of abandoned claims. Everything else exists elsewhere.

## 3. What the outage actually blocked (measured)

- The owner record shows the central lease in key-loss recovery since the 2026-12-15 migration; the 2026-12-20 concordance probe returned `STATE_UNREADABLE`.
- In the same period 64 pull requests merged (`git log --first-parent --since=2026-12-15`): 53 from `claude/` branches and 11 from `codex/` branches. No work in the Claude lane needed a lease: claim branch, work order and CI were enough.
- Tasks that require a lease claim are the research claims (market-data experiments), which the owner record keeps blocked. So the blast radius of the outage was narrow in practice, and development as a whole was not blocked.
- Conflict surface between the two lanes in that period: 142 files touched by the `claude/` lane, 86 by the `codex/` lane, 18 by both (about 9 percent of 210 distinct files), mostly NEXUS files and append-style records (`.aipos/nexus/measurements.jsonl` was touched by 11 Claude PRs and 1 Codex PR; `.aipos/nexus/registry.yaml` by 10 and 1). Lane is taken from the branch prefix.

Not measured: development waiting time attributable to the lease, recovery time (the recovery is still open), token consumption (not recorded in the repository), and the rate of real merge conflicts (not recorded).

## 4. Proposal for MAIN (minimum change, reuse only)

1. Keep the central lease only for what has no equivalent: exclusive use of a non-file resource (research claims) and the cap and expiry of those claims. Do not require it for work that git, the work order and the claim branch already coordinate.
2. A task declares in its work order whether it needs a lease (`lease: required | none`). NEXUS already honours this per run (`--lease-id` or `--no-lease`); no change is needed to isolate a lease failure to the runs that declared one.
3. Replace the file-conflict role of the lease with a read-only overlap report built from data that exists: the work order scope against the changed files of other open pull requests (GitHub pull request files API). It reports; it does not block or grant anything. If MAIN approves, Claude implements it inside NEXUS (the NEXUS lane), reading only.
4. Do not wire the PR 3657 classifier into NEXUS. It is a recovery diagnostic for MAIN's recovery procedure. If the lease is narrowed or removed it is deleted with the recovery tooling.
5. Shared contracts stay single owner: `packages/contracts`, `.aipos/*` records, workflows and the release-control files. They are exactly the files where both lanes meet; an overlap report makes that visible without a new system.

## 5. Failure isolation (item 7)

Already true by construction and by test: `verifyResume` consults the lease only when the run record has one (`tests/nexus-run.test.js`: a run without a lease passes with no lease view; a run with a lease and no view is refused with `LEASE_UNVERIFIED`). A lease outage therefore stops only runs that declared a lease. Not verified: other agents' tools outside NEXUS.

## 6. Before and after comparison plan (item 8)

Measure from existing records only, before and after the change: pull request lead time (NEXUS measurement file; baseline median 11 minutes, n=6), count of pull requests that needed a reconverge, audit or CI reruns caused by overlap, and claim-to-first-commit time. Token consumption and recovery time are not in the repository, so they are reported as not measured unless MAIN names a source. No improvement is claimed before the after-measurement exists.

## 7. Removal after transition (item 9)

Candidates, decided by MAIN and the owner only after the new rule has run and the research claim path is settled: the key-loss recovery path (`github-wip-lease-key-loss-migration.js`, the concordance probe, the PR 3657 classifier, the keyless recovery design) and, if the lease is dropped entirely, the lease itself. Together `scripts/github-wip-lease*`, the library, two workflows, four test files, two ADRs and the design document are about 3,450 lines. Removal must not weaken the protection of the research claim path and is never done to bypass WIP/Lease.

## Safety

PAPER_ONLY; liveAuthority=NONE; productionMutationAllowed=false; aiAuthority=ZERO_AUTHORITY. No secret, ciphertext, state ref, workflow setting or lease operation was touched.
