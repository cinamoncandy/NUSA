# Alpha Gauntlet ledger count repair (2026-12-07)

## Outcome

Implemented the P2 ledger accounting repair identified in the read-only re-verification of PR #3456 at parent HEAD 8584d6920cd538b1489904623f576611896be9d9. The Work Order requires every attempted hypothesis to remain in the append-only ledger, including failed verification attempts. The repair therefore preserves failed rows and makes their declared search budget trustworthy.

## Change

- Walk-Forward family-wise counts and grid hashes come directly from the request's parameterGrid.
- Parameter Robustness counts and grid hashes come from the explicit request candidateGrid, or from rebuilding the legacy offset grid with the shared runner builder and the same training-candle bound.
- New ledger rows label this derivation REQUEST_GRID_V1. These rows count toward cumulative alpha spending even when result verification fails.
- Legacy rows without the request-derived source fail closed when an explicit result or verification status is not PASS. If either status is absent, cumulative accounting uses declaredLookCount conservatively instead of trusting a self-reported family-wise count.
- Both runners continue to append unsuccessful attempts before exiting non-zero. No attempt is suppressed or deleted.

Implementation commit: fe51b085c2e20cd0bd0c539c96a74cad18d7b34a.

## Verification

- Seven focused synthetic test suites: 61/61 passed.
- pnpm run validate:full: passed.
- Scoped ESLint on the changed source and test files: passed.
- git diff --check: passed.
- Only synthetic fixtures were used. No market, sealed, blind-window, or order-book data was accessed.

## Status and next step

PR #3456 is still OPEN / Draft at the reviewed parent 8584d6920cd538b1489904623f576611896be9d9; the implementation and documentation commits have not yet been published. Exact-head CI for the successor has not run. Publish as a fast-forward to the existing Draft branch only if the remote head still matches the verified parent, then verify the new exact-head checks and obtain a fresh independent review. Keep the PR Draft. The Work Order remains IN_PROGRESS; other P1 requirements and previously reported P3 observations remain outstanding. No profitability improvement is claimed.
