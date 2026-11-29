# AIPOS handoff — registered breadth staged look workflow (2026-11-28)

## Current work

- Work order: `WO-RESEARCH-20261128-CODEX-BREADTH-LOOK-WORKFLOWS`
- Status: Draft PR open; CI passed on code-validation head `a3390bcf8028b6df9bacacb71d75ee5853eb4fc9`. AIPOS evidence-only follow-up creates a new head that must receive fresh exact-head CI before independent review.
- Branch: `codex/breadth-look-workflows-20261128`
- Implementation base: `9884340356e9320a38f6e2c08519c7f2749cd9cb`.
- Draft PR: [#3359](https://github.com/cinamoncandy/NUSA/pull/3359), opened from code commit `39acf818a503dd4c58f5095fafe58b1df55e0b53`. Main was `859d218a8477f5f24c149d58dc64d392dc974e24` when the PR was opened.
- The AIPOS follow-up commit advances the PR head and requires fresh exact-head CI.

## Scope and safety

The change adds the registered Upbit daily-candle fetch and staged-look script, its manual GitHub-hosted workflow, and synthetic-only tests. It does not touch host or app code, order paths, releases, gates, thresholds, capital, or authority.

Only the registered market symbols were extracted from the registered pool fields plus KRW-BTC. No historical daily-candle values were read or used for this breadth study, and no breadth fetch/look has been run. The fetch and look commands have date guards; tests use synthetic candles and no network. The separate Actual PAPER runtime CI may query a current public ticker but does not execute this study or supply its result.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, and `aiAuthority=ZERO_AUTHORITY`.

## Validation on the code commit

- `node --check scripts/alpha-lab/breadth-look.js`: PASS.
- `node --test tests/alpha-lab-breadth-look.test.js`: PASS; synthetic candles only.
- Workflow action-pin, action-input, and authority-map validators: PASS.
- `pnpm run preflight`: PASS.
- `pnpm run validate:full`: PASS.
- `pnpm run aipos:provenance`: PASS.
- `git diff --check`: PASS.

## Next permitted action

The artifact replay guard was hardened in implementation commit `7f726256a4c46ce47ecb00abc06558589c432235`: it now checks GitHub run metadata and treats only an unexpired artifact from a successful `workflow_dispatch` on same-repository `main`, using this workflow path/name, as a prior result. This prevents an artifact uploaded by a modified non-main branch workflow from impersonating the registered result.

Review fix `60dc3088e0966a44d1c44a96b5bd7b518666ac9a` removes conditioning the placebo schedule's first state on the observed filter. The sampler now conditions only on the registered invested-day count H, internal switch count S, and daily availability; the registered Mulberry32 seed and one-draw-per-step rule are unchanged. The deterministic synthetic L90 fixture changes from 8,278 to 9,138 placebo wins because the prior sampler excluded valid schedules. Focused synthetic tests pass 12/12; `node --check`, workflow action-pin/input/authority-map validators, `pnpm run preflight`, AIPOS provenance, and `git diff --check` pass. Exact-head CI is pending after push.

**Replay limitation:** artifacts expire after 90 days or can be deleted. Once absent, this workflow cannot know a result existed. Do not rerun a look after its artifact expires; a durable replay marker would require separately approved persistent-write scope. The workflow is read-only, so a dispatch from a non-main ref cannot write official artifacts or host state; however that ref runs its own editable workflow guard, and only same-repository main artifacts count as official prior results. No real fetch/look has been run.

Keep PR #3359 in Draft and obtain independent review after exact-head CI. Do not run a real fetch/look, merge, release, access a host, or change safety authority.

## Owner-approved P1 follow-up (2026-11-29)

The owner approved closing both P1s from the independent review on the existing Draft PR #3359. The follow-up keeps the dispatch workflow read-only and adds `.github/workflows/research-breadth-ledger.yml`, a default-branch `workflow_run` handler. Its `record` job is the only job with `issues:write`; the scope is repository-level, recorded in `.github/workflow-authority-map.json`, and the code posts only to the fixed comment endpoint for PR #3359. It has no `contents`, `actions`, or `pull-requests` write scope. Repository administrators can edit/delete comments, so the ledger is described as append-only by the workflow, not immutable.

The staged guard now enforces L30 → L60 → L90 → L183, stops after early/L90 failure, rejects duplicate or indeterminate entries, and consults same-repository `main` run history while available. The ledger carries the validated result payload after artifact expiry. A computation attempt with a missing/invalid artifact becomes `INDETERMINATE`; absence of a result after the 90-day recovery window fails closed rather than permitting a rerun. A failed/cancelled compute step without a ledger blocks retry; a fetch failure with compute explicitly skipped can retry.

Current local validation on the P1 follow-up:

- `node --test tests/alpha-lab-breadth-look.test.js`: 18/18 PASS; synthetic-only, no network.
- `node --check scripts/alpha-lab/breadth-look.js`: PASS.
- Workflow authority, action-input and action-pin validators; AIPOS YAML/provenance; platform-independent-test, repository-portability, Android-release-contract and runtime preflight validators: PASS.
- The five component commands in `preflight` were run directly and all passed. `pnpm run preflight` was not run because pnpm 11.25 tried to purge the existing `node_modules` without a TTY and aborted before dependency changes. `pnpm run validate:full` was not rerun for this follow-up.
- `git diff --check`: PASS. Exact-head CI was pending before the implementation push; see the post-push result below.
- After this implementation commit, exact-head CI run `46217472474` passed on `a3390bcf8028b6df9bacacb71d75ee5853eb4fc9`; all six associated workflows succeeded, including public-market PAPER runtime evidence run `46217472573`. The AIPOS record update is metadata-only and requires a fresh CI check on its resulting PR head.

No real fetch/look or historical candle-value read was run. The durable ledger stores the result and manifest hash, not the raw candle files/full manifest; independent raw-input replay remains a follow-up limitation. PR #3359 stays Draft; do not merge, release, access a host, or change order/authority behavior.
