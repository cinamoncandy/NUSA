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

The protected-branch release authorization is still absent: the commit status response remains pending with zero legacy statuses, including no nusa/release-authorized context. GitHub showed no official PR review at the status query. Obtain a fresh independent review for the successor head and keep the PR Draft. The Work Order remains IN_PROGRESS; other P1 requirements remain outstanding. No profitability improvement is claimed.


## Static review P3 follow-up (2026-12-07)

P2 request-derived ledger accounting is published in commit
`fe51b085c2e20cd0bd0c539c96a74cad18d7b34a`. This follow-up closes the four P3
auditability items from the static review in implementation commit
`9642ab226a71b49f915fed3928dd1d2201dcd312`:

- Direct library inputs label prior look counts as caller supplied; the persisted CLIs
  label them ledger verified only after validating the hash-chain anchor.
- Degenerate candidate return series have a null sign-test p-value and
  `NOT_ESTIMABLE_DEGENERATE_SERIES` status.
- The import-surface regression guard covers desktop, packages, executor, autopilot,
  Supabase, cloud/mobile, deploy, and workflow roots, and strips comments before scanning.
- Both verifier results expose
  `RECORDED_SUMMARIES_ONLY; DOES_NOT_RERUN_BACKTEST`.

Local verification on synthetic fixtures: 53 focused tests passed across six suites.
Two subprocess-based CLI cases were blocked by sandbox `EPERM` in the test harness;
both CLIs were separately run directly and returned runner and verifier PASS. JavaScript
syntax checks, `git diff --check`, the AIPOS state-directory test, and direct parsing
of changed AIPOS YAML passed. The final P3 exact-head workflows passed at `26a0dc6beed702f64120061ac33e633cd4bc734f`: CI 47725988497, Actual PAPER 47725988541, Activation 47725988520, Transport 47725988586, Capability 47725988545, and Broker 47725988524. Two optional causal jobs were skipped. The Actual PAPER artifact and logs were not opened. No market,
sealed/blind-window, order-book, or Actual PAPER artifact data was accessed, and no
profitability improvement is claimed.

PR #3456 remains OPEN / Draft. Independent non-author review, remaining P1 work, and
PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED restrictions remain in effect.
