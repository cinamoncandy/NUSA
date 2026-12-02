# Post-signal quote comparison handoff

Work order: `WO-RESEARCH-20261202-POST-SIGNAL-QUOTES`
PR: [#3400](https://github.com/cinamoncandy/NUSA/pull/3400), branch `codex/WO-RESEARCH-20261202-POST-SIGNAL-QUOTES`. Keep Draft. Keep Draft pending independent non-author review. Do not approve, mark Ready, or merge this PR as its author.

## Purpose and implementation

The offline script compares a same-market close-based round-trip reference with the first supplied top-of-book ask strictly after the entry decision time and bid strictly after the exit decision time. It applies the same two-sided supplied fee rate to both. The first quote must be within the holding interval for entry, and top-level displayed size must cover the supplied fixed quantity. Invalid order, missing quotes, or insufficient size returns a fixed `UNMEASURABLE` reason.

This script is a single-market calculator. It is not wired to the registered Alpha Lab hypotheses or recorder, and supplied quotes are not evidence of actual fills, complete capture, queue priority, market impact, or profitability. Inputs are caller-supplied, including timestamps, closes, quantity and fee.

## Evidence

- Code and synthetic test implementation commit: `973885a637b0f274c53f863e727e9871ef44918f`. AIPOS status correction commit: `df2d3c82e8620352b27f966a90450e117ab54c8e`.
- `node --test tests/alpha-lab-post-signal-quotes.test.js`: 3/3 passed. Cases check strict event-time quote selection and two-sided fee math, no skipping an insufficient first quote, missing exit quote, and unordered input.
- Direct checks passed: `check-runtime`, repository portability, platform-independent tests, Android release contract, AIPOS YAML, work-order provenance, and workflow-authority map.
- `pnpm run preflight` was attempted. Its initial default-store attempt failed because the pnpm store path was unavailable. A second attempt with a temporary store started dependency installation, contacted the npm registry, then hit `ENOSPC`. The cache created by that attempt and this worktree's partial `node_modules` were removed. Do not repeat installation in this workspace without resolving the storage constraint. No market or exchange endpoints were accessed.
- Exact-head GitHub CI and required companions passed for code commit `df2d3c82e8620352b27f966a90450e117ab54c8e` (CI run `46833338803`; companion checks passed). An intermediate AIPOS evidence commit failed portability preflight because the handoff included a host-specific absolute path. The path was removed. Corrected commit `f0d4a3212b72a390709eaf935896de3f11a633a1` passed exact-head CI run `46835046988`. Main `af10d19fa` was then merged with merge commit `eb713dfd6a0dec582068097ce1c57daac73cbee9`; synchronized exact-head CI run `46837753591` passed validation, four core shards, aggregate coverage, UI/E2E, and required companion checks. This AIPOS evidence update needs a fresh check set. Do not inspect CI artifacts.

## Safety and next action

No market data, server, host, strategy threshold, capital, authority, or PAPER order path was changed. The intended surface is offline research only. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

Next permitted action: verify the latest evidence commit checks, then obtain an independent non-author review. Keep Draft until that review and release path are complete.
