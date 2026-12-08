# AIPOS handoff — registered breadth staged look workflow (2026-11-28)

## Current work

- Work order: `WO-RESEARCH-20261128-CODEX-BREADTH-LOOK-WORKFLOWS`
- Status: OPEN Draft. The branch is synced with main at `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`. Review-fix code commit `184e617ccde447a1f625b6153544f319ec9b717f` passed local synthetic tests and direct validators. The evidence head `bcaed4dd637f8d8c97d3f35946e97229df4925bd` then passed all six exact-head workflows; this AIPOS evidence update creates a new head that must receive its own fresh checks. The separately required non-author review remains outstanding.
- Branch: `codex/breadth-look-workflows-20261128`
- Implementation base: `9884340356e9320a38f6e2c08519c7f2749cd9cb`.
- Draft PR: [#3359](https://github.com/cinamoncandy/NUSA/pull/3359), opened from code commit `39acf818a503dd4c58f5095fafe58b1df55e0b53`. Main was `859d218a8477f5f24c149d58dc64d392dc974e24` when the PR was opened.
- The PR branch was updated with current main before the review-fix commit; `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4` is now the base ancestor.
- The preregistration amendment `docs/RESEARCH_PREREG_AMENDMENT_2026-11-26_BREADTH_STAGED_LOOKS.md` was already on main in commit `b5f0fd1d4d31c49714c306eccfebbd03325f01e6`, before its `2026-12-06T00:00Z` cutoff. PR #3359 implements the staged-look workflow; it is not the initial registration.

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

## Owner-selected advisory review follow-up (2026-12-06)

The owner supplied a static, read-only review prepared with OpenCode and DeepSeek. It is advisory evidence only: it is not a GitHub review, a non-author account review, or the reviewer required by the work order. No official review or approval was submitted.

On the reviewed pre-fix head `5abb03bd77cc15d69518e94b86575177cdd54b6a`, the report found that the ledger trusted any syntactically valid source `head_sha`, artifact visibility was checked once, the dispatch checkout retained credentials, and a cancelled run with no compute step could block future looks. It also restated known work-order limitations: repository administrators can edit or delete ledger comments, and the full manifest/candles are not retained for independent raw-input replay. No market data, registry, look result, CI log, or artifact was opened for this follow-up.

Review-fix code commit `184e617ccde447a1f625b6153544f319ec9b717f`:

- The dispatch checkout now sets `persist-credentials: false`.
- The default-branch ledger checkout fetches full history. Before recording, it requires the source run's commit to be an ancestor of the checked-out current `main` and records that validated `main` SHA with the source SHA in both result and `INDETERMINATE` records.
- Artifact listing now makes at most six reads with 1, 2, 4, 8, and 16 second waits. Only six successful empty reads lead to an `INDETERMINATE` record; an API error or incomplete sequence fails the writer job. This reduces the visibility race but cannot prove an artifact will not become visible after the bounded polling window.
- A cancelled prior job with an explicitly absent compute step is treated as pre-compute/non-participating. Unknown or successful job shapes without the compute step remain fail-closed.
- The administrator-editable comment trust boundary and lack of retained raw manifest/candles remain disclosed limitations; the approved work order does not authorize adding a signing key or another storage surface.

Local validation on the review-fix code commit: `node --test tests/alpha-lab-breadth-look.test.js` 33/33 PASS; Node syntax checks, `git diff --check`, runtime, platform-independent-test, repository-portability, workflow authority-map, action-pin, action-input, and Android release-contract validators PASS. `pnpm run preflight` and `validate:full` were not run because the workspace had insufficient disk for another dependency install; direct component validators were run instead. The AIPOS evidence commit that follows changes the PR HEAD, so exact-head CI must be checked on the resulting SHA. No real `fetch`/`look`, manual workflow dispatch, CI rerun, market-data read, or artifact access was performed.

The evidence head `bcaed4dd637f8d8c97d3f35946e97229df4925bd` completed all six exact-head workflows successfully: CI `47543552977`, Actual PAPER `47543552992`, Broker `47543553023`, Capability `47543552989`, Activation `47543553129`, and Transport `47543553019`. This AIPOS-only update advances the branch again; verify checks on the new head rather than carrying these results forward.

Keep the PR Draft. The separate non-author review and fresh exact-head checks remain pending; do not merge, run a real fetch/look, or access hosts or safety-authority paths.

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
