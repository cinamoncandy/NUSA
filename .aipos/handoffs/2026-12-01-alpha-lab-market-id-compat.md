# Alpha Lab market identifier compatibility (2026-12-01)

## Current work

- Work order: `WO-RESEARCH-20261201-CODEX-ALPHA-LAB-MARKET-ID-COMPAT`, `IN_PROGRESS`.
- Repository: `cinamoncandy/NUSA`.
- Implementation branch: `claude/market-regex-1char`.
- Implementation PR: [#3382](https://github.com/cinamoncandy/NUSA/pull/3382), **merged** at `2026-12-01T12:11:48Z`.
- Exact code head: `38de0e9d32944ed573569b5ef61e4a74529ead2d`; merge commit `3ea89f9a0ea0f5b999f1946e69773a2c5853191b`.
- This work order and AIPOS record are retrospective and were prepared after the code PR merged. They do not claim a pre-implementation work order or a pre-merge review.
- AIPOS follow-up branch: `codex/WO-RESEARCH-20261201-CODEX-ALPHA-LAB-MARKET-ID-COMPAT`; documentation-only PR not yet opened.

## Scope and rationale

The pinned 56-market cohort includes `KRW-A`. The three Alpha Lab validators previously required a suffix of 2 to 12 characters, so they rejected that member. Merged PR #3382 changes only the lower bound to 1 in the registry, screener and cross-section recorder; the upper bound of 12 and all other checks remain.

The PR also adds behavioral tests for the screener and recorder, in addition to registry checks. GitHub's PR reviews endpoint returned no review submissions. Codex's post-merge source read and local tests found no code-level blocker, but this is not a pre-merge review event, approval, or a retroactive satisfaction of that gate.

## Evidence and limits

- GitHub exact-head checks for code head `38de0e9d32944ed573569b5ef61e4a74529ead2d`: 14 successful, 3 skipped, 0 failed before merge.
- Codex ran the five focused test files locally: 101/101 passed. The first attempt lacked the repository `js-yaml` dependency on `NODE_PATH`; the rerun with the repository dependency passed.
- `node --check` passed for `registry.js`, `screen.js`, and `cross-section.js`.
- AIPOS YAML, work-order provenance, work-order index, and diff checks passed on the documentation follow-up branch.
- A generic Actual PAPER companion run is listed among the GitHub runs. Its logs and artifacts were not inspected or used as Alpha Lab evidence.
- Codex did not fetch or read candles, prices, order-book values, the production registry or protected windows.
- The merged PR body still states `new 4` tests, while the new test file contains six tests; it was not edited after the PR merged.
- The PR merge occurred without a review submission visible through the GitHub reviews endpoint. This process deviation remains explicit in this handoff.

## Next action

Keep #3382 closed; do not reopen it, push to its old branch, or create a replacement code PR. Open the AIPOS-only reconciliation from the current `main` as a documentation-only draft PR. The record does not satisfy the missed pre-merge review gate. Do not register hypotheses, edit the pinned cohort module, or request Alpha Lab market data.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.
