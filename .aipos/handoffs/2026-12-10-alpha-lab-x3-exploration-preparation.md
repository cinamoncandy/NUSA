# Alpha Lab X3 pre-data preparation — 2026-12-10

## Work order and source

- Work order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3` (still `IN_PROGRESS`).
- Branch: `codex/wo-research-20261130-alpha-lab-x3-exploration`.
- Implementation commit: `87f00c98c5769522a327f27de7b08998ff720a24`.
- Parent: X2 PR #3507 head `6f996cd4563539815a13a003b7573ef7c2515995`.
- Fresh GitHub snapshot: main `a1b17042facd66aaacab965a592f37768c6d7472`; PR #3456
  is merged but P1 limits remain. X1 PR #3460 and X2 PR #3507 remain OPEN/Draft;
  #3507 is mergeable and has no formal review.
- Draft PR #3511 was opened against the X2 branch at initial head
  `ae1073feaefdc7c62211e341a1ac2ccd460e8a81`; GitHub reported it mergeable.
  Its initial exact-head query had no workflow runs, combined statuses, or
  formal reviews. This handoff commit changes the PR head, so re-query current
  exact-head status before any gate transition.
- Keep PR #3511 Draft; exact-head CI and independent review for this X3
  implementation are pending.

## Implemented

`scripts/alpha-lab/x3-exploration.js` is a frozen, non-confirmatory evaluator
for H-CRT and a single H-CANDLE union. It fixes ten hypothesis-market looks,
five X1 markets, a strict pre-2026-11-05 UTC cutoff, a 12-contiguous-5m-bar
holding period, 15 bps per-side theoretical costs, and a timestamp-matched
five-market equal-weight baseline. It excludes incomplete signal and benchmark
windows without imputing data, and emits no p-values, pass/fail, promotion, or
trade permission. Each result records the evaluator source SHA-256.

Timestamp semantics are explicitly limited to theoretical candle close times.
Feed-receipt time and decision latency are unverified/unmodeled; caller hashes
do not authenticate data provenance or prove point-in-time availability.

## Local verification

- `node --check scripts/alpha-lab/x3-exploration.js` — PASS.
- `node tests/alpha-lab-x3-exploration.test.js` — 8/8 synthetic tests PASS.
- `node tests/alpha-lab-price-action-detectors.test.js` — 16/16 synthetic tests PASS.
- `node tests/alpha-gauntlet-research-boundary.test.js` — 2/2 PASS.
- Scoped ESLint over the changed JS files — PASS with no warnings after removing
  an unused helper.
- Runtime, repository portability, platform-independent tests, and Android
  release contract preflight components — PASS.
- `git diff --check` — PASS.
- `pnpm run preflight` — BLOCKED before scripts: pnpm could not open its
  SQLite store and package-registry fetch failed in this environment.
- No GitHub Actions ran for this implementation commit; no independent review
  is present.

## Data and result status

The X1 handoff found 1h discovery coverage only and no safe 5m manifest for the
five markets. The work order forbids a new fetch unless the existing collector
already covers the needed interval. Therefore this evaluator has not been run
on market candles, no X3 signal counts or returns exist, and no profitability
claim is made. No sealed/blind data, order-book values, or Actual PAPER artifacts
were accessed.

## Next action

Keep X3 evaluation blocked until an authorized existing 5m source/manifest is
confirmed. Do not fetch or open sealed data. Separately complete remaining P1
and X1/X2 review gates. PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED,
`liveAuthority=NONE`, `productionMutationAllowed=false`, and
`aiAuthority=ZERO_AUTHORITY` remain unchanged.
