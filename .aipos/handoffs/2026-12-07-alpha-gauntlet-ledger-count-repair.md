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
- Local tests used synthetic fixtures. The GitHub Actual PAPER Public-Market Runtime workflow ran and passed; its artifact and logs were not opened. No sealed, blind-window, or order-book data was accessed.

## Published exact-head checkpoint

The implementation and AIPOS record were published as fast-forward commits to the existing Draft PR. The implementation commit is fe51b085c2e20cd0bd0c539c96a74cad18d7b34a; the recorded PR head is 28b619a4ebd4c6d049ade31fcabbc454b6533278. GitHub confirmed the PR remains OPEN / Draft and unmerged.

At 28b619a4ebd4c6d049ade31fcabbc454b6533278, exact-head workflows all passed: CI run 47723850211, Actual PAPER 47723850197, Activation 47723850234, Transport 47723850151, Capability 47723850184, and Broker 47723850159. CI check-runs were 13 success and two optional causal checks skipped. The separate Autopilot GitHub Event Bridge pull_request_target run 47723845661 had startup_failure; its logs and cause were not inspected.

The protected-branch release authorization is still absent: the commit status response remains pending with zero legacy statuses, including no nusa/release-authorized context. GitHub showed no official PR review at the status query. Obtain a fresh independent review for the successor head and keep the PR Draft. The Work Order remains IN_PROGRESS; other P1 requirements and previously reported P3 observations remain outstanding. No profitability improvement is claimed.
