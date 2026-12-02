# Post-signal quote comparison handoff

Work order: `WO-RESEARCH-20261202-POST-SIGNAL-QUOTES`
PR: [#3400](https://github.com/cinamoncandy/NUSA/pull/3400), branch `codex/WO-RESEARCH-20261202-POST-SIGNAL-QUOTES`. Keep Draft. Keep Draft pending independent non-author review. Do not approve, mark Ready, or merge this PR as its author.

## Purpose and implementation

The offline script compares a same-market close-based round-trip reference with the first supplied top-of-book ask strictly after the entry decision time and bid strictly after the exit decision time. It applies the same two-sided supplied fee rate to both. The caller must supply separate positive integer delay caps for entry and exit; the first eligible quote is never skipped, and exceeding a cap returns `STALE_QUOTE` with observed delays. Top-level displayed size must cover the supplied fixed quantity. Malformed JSON, invalid order, missing/crossed/stale quote, or insufficient size returns a fixed `UNMEASURABLE` reason.

Every result identifies `TOP_OF_BOOK_QUOTE_NOT_FILL` and lists unverified capture completeness/source, queue priority, market impact, actual fill, venue tick size, and minimum-order value. Millisecond ties remain rejected because their order cannot be established from these timestamps. Delay caps are caller assumptions, not universal policy values.

This script is a single-market calculator. It is not wired to the registered Alpha Lab hypotheses or recorder, and supplied quotes are not evidence of actual fills, complete capture, queue priority, market impact, or profitability. Inputs are caller-supplied, including timestamps, closes, quantity, fee, and delay caps.

## Independent review and repair

- Non-author review of exact head `c40ba0fa5cf8241b676a0bf1414bb99081753b96`: `ACCEPT WITH P2`, no P1. Four P2 findings: no quote-delay bound; null/malformed JSON throws; result omitted quote-not-fill caveats; crossed same-snapshot bid/ask was accepted. P3 asked for broader edge-case tests and explicit same-millisecond semantics.
- Repairs added to the existing branch in code commit `657e0b5c187d9292356368e873be3a33df6fba7b`: required caller-supplied entry/exit delay caps with `STALE_QUOTE`; fixed refusal for null/non-object and malformed JSON; stable `basis` and `unverified` output fields; refusal of non-positive/non-finite quote sides/sizes and `bid > ask`; added synthetic tests for late entry/exit, delay boundaries, malformed input, crossed quotes, duplicate milliseconds, wrong market, exit size, fee and numeric boundaries.
- A cross-time price rise is not rejected solely for being large: it can be a real market move. The crossed-book check applies to `bid > ask` within each individual snapshot. The tool still does not authenticate input provenance or completeness.

## Evidence

- Code and synthetic test implementation commit: `973885a637b0f274c53f863e727e9871ef44918f`. AIPOS status correction commit: `df2d3c82e8620352b27f966a90450e117ab54c8e`.
- `node --test tests/alpha-lab-post-signal-quotes.test.js`: 3/3 passed. Cases check strict event-time quote selection and two-sided fee math, no skipping an insufficient first quote, missing exit quote, and unordered input.
- Direct checks passed: `check-runtime`, repository portability, platform-independent tests, Android release contract, AIPOS YAML, work-order provenance, and workflow-authority map.
- `pnpm run preflight` was attempted. Its initial default-store attempt failed because the pnpm store path was unavailable. A second attempt with a temporary store started dependency installation, contacted the npm registry, then hit `ENOSPC`. The cache created by that attempt and this worktree's partial `node_modules` were removed. Do not repeat installation in this workspace without resolving the storage constraint. No market or exchange endpoints were accessed.
- Exact-head GitHub CI and required companions passed for code commit `df2d3c82e8620352b27f966a90450e117ab54c8e` (CI run `46833338803`; companion checks passed). An intermediate AIPOS evidence commit failed portability preflight because the handoff included a host-specific absolute path. The path was removed. Corrected commit `f0d4a3212b72a390709eaf935896de3f11a633a1` passed exact-head CI run `46835046988`. Main `af10d19fa` was then merged with merge commit `eb713dfd6a0dec582068097ce1c57daac73cbee9`; synchronized exact-head CI run `46837753591` passed validation, four core shards, aggregate coverage, UI/E2E, and required companion checks. This AIPOS evidence update needs a fresh check set. Do not inspect CI artifacts.
- After the independent review, `node --test tests/alpha-lab-post-signal-quotes.test.js` passes 8/8 and `git diff --check` passes for the repair. Full `pnpm run preflight` is not rerun: this filesystem has 37 MB free and the prior install attempt hit `ENOSPC`; per the work order, do not retry dependency installation without resolving storage. Local `validate-aipos-yaml.js` could not load missing `js-yaml`; Python YAML syntax parsing passed. Exact-head GitHub preflight/CI subsequently passed on PR head `5efb730c612849c1f2686b7cc4cd30f3e3eddd1c`: CI run `46846042913` passed validation, four core shards, aggregate coverage, and UI/E2E. Required companions all passed: Actual PAPER `46846042917`, read-only broker `46846042890`, LIVE capability `46846042925`, LIVE transport `46846042961`, and LIVE activation rehearsal `46846042989`. No CI artifacts were opened.
- Current code-commit direct checks passed: `node --check` for implementation and tests; `node scripts/check-runtime.js`; `node scripts/validate-repository-portability.js`; `node scripts/validate-platform-independent-tests.js`; `node scripts/validate-android-release-contract.js`; `node scripts/validate-workflow-authority-map.js` (55 workflows); `node scripts/validate-aipos-work-order-provenance.js`; `node scripts/validate-aipos-drift.js`; `node scripts/validate-aipos-cross-ai-conformance.js`; Python `yaml.safe_load` syntax parsing for the two changed YAML files; and `git diff --check`. `node scripts/validate-aipos-yaml.js` could not run because `js-yaml` is absent. No dependency installation was attempted because only 37 MB is free.

## Safety and next action

No market data, server, host, strategy threshold, capital, authority, or PAPER order path was changed. The intended surface is offline research only. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

Next permitted action: obtain a fresh non-author review of the current exact PR head; verify and include its SHA immediately before review. Keep Draft; do not approve, mark Ready, or merge as author. Any later AIPOS-only commit requires fresh exact-head CI.
