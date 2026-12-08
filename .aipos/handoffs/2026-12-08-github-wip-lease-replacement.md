# GitHub-native WIP/Lease candidate handoff — 2026-12-08

## Result

Implemented a manual, owner-controlled GitHub Actions candidate on branch `codex/github-wip-lease-replacement-20261208`, based on main commit `54b4631a7bf372d9fc29456703ae90d01796788b`. Implementation commit: `c558c989fdaccd4946ffd0a0ac6c36ecf8aa9b4b`. Draft PR: #3492.

This is a review candidate, not an activated replacement. The mutation gate remains disabled by default. The existing Cloudflare coordinator and its callers are unchanged. No live lease/state branch was created and no WIP claim was made.

## Contract implemented

- Manual `workflow_dispatch` with `status`, `claim`, `renew`, and `release` only; no schedule or autonomous dispatch.
- Canonical repository, owner actor, and `refs/heads/main` are required before state access. Mutations additionally require `NUSA_GITHUB_WIP_LEASE_ENABLED=true`.
- State is stored as canonical `state.json` on the dedicated orphan ref `nusa-wip-lease-state`; updates use non-force Git ref compare-and-swap with five bounded attempts.
- Fixed cap of two active claims, one-hour TTL, and GitHub REST `Date` as the only clock source.
- GitHub Actions run ID is the idempotency key. Up to 8,192 receipts are retained without eviction; new mutations fail closed at the limit. Serialized state is capped at 4 MiB.
- Duplicate work items, branches, and conflict keys are refused. There is no Cloudflare call, branch-protection change, main write, PAPER/production permission, or automatic coding/PR/merge behavior.

## Validation

- `node --test tests/github-wip-lease.test.js`: 17/17 PASS, including concurrent last-slot contention, bounded CAS retries, strict state parsing, provider-Date clock, non-force ref update, initial orphan ref creation, and no-eviction receipt-capacity refusal.
- Repository preflight passed on Node 24.22.3 with the already-installed `js-yaml` path and pnpm `verify-deps-before-run=warn`. The sparse worktree had no local `node_modules`; pnpm warned and skipped dependency installation.
- Workflow authority map (58 workflows), action SHA pins, strict AIPOS YAML (940 files / 845 work orders), AIPOS drift, cross-AI conformance, work-order provenance, safety architecture, and AI zero-authority validators passed.
- Node syntax checks and `git diff --check` passed. The first PR head exposed a false-positive in the repository secret scanner on the synthetic test credential literal; the test now supplies it through a generic variable, and the changed test source returns zero scanner findings. Exact-head CI after this fix is pending.
- Full build, `validate:full`, and the complete repository test suite were not run. `validate-safety-invariants` could not run in this sparse worktree because `config/live/restricted-live-governance.json` was absent.

## Remaining gates

- Exact-head GitHub CI and fresh review are pending for the current PR head. PR #3492 remains Draft.
- No live GitHub API/state-branch rehearsal was run; adapter tests use synthetic responses only.
- Branch protections for `main`, workflow files, and the dedicated state ref were not verified or changed.
- Mutation activation, shadow/equivalence rehearsal, caller migration, cutover, merge, release, and deployment all require separate authorization and evidence.

## Safety

`PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain unchanged. The workflow code can use the repository-scoped `GITHUB_TOKEN` with `contents: write`; this broad token is why the mutation path remains disabled pending owner verification of protections.
