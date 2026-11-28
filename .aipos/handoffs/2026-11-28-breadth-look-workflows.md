# AIPOS handoff — registered breadth staged look workflow (2026-11-28)

## Current work

- Work order: `WO-RESEARCH-20261128-CODEX-BREADTH-LOOK-WORKFLOWS`
- Status: Draft PR open; awaiting fresh exact-head CI and independent review.
- Branch: `codex/breadth-look-workflows-20261128`
- Implementation base: `6e908e4f9d2339775f392f9f00279192b3298f3c`.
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

After that change, the focused breadth suite passed 11/11, `pnpm run preflight` passed, action-pin/input/authority-map validators passed, and `git diff --check` passed. These local checks were run before this AIPOS-only update; the live PR checks must be matched to the final pushed HEAD.

**Replay limitation:** artifacts expire after 90 days or can be deleted. Once absent, this workflow cannot know a result existed. Do not rerun a look after its artifact expires; a durable replay marker would require separately approved persistent-write scope. No real fetch/look has been run.

Keep PR #3359 in Draft and obtain independent review after exact-head CI. Do not run a real fetch/look, merge, release, access a host, or change safety authority.
