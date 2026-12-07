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

## Trade-metric summary consistency follow-up

The current PR parent was rechecked at `eacd5c949192f94c7e386014466632addc2375c1`.
The earlier static-review P2 and P3 findings were already fixed in the existing
PR, so this follow-up does not duplicate them. A separate accounting consistency
gap remained: the verifier checked calculations within `tradeMetrics`, and some
other duplicated fields, but did not compare fill count, rejection count, spread
cost, slippage cost, total trading cost, and turnover with the enclosing window
summary.

The verifier now checks those six duplicated values. The synthetic regression
changes each value in training, validation, and test summaries, keeps the
underlying metric arithmetic and pooled test metrics consistent, reseals the
window and aggregate hashes, and confirms rejection on the cross-summary check.
This strengthens report integrity only. It does not recompute fills from raw
trades or candles, alter execution assumptions, or establish profitability.

On the isolated PR-head worktree, direct test execution passed 35/35 cases:
walk-forward aggregate 11/11, verifier 22/22, and the two in-process determinism
cases 2/2. The two determinism CLI subprocess cases could not run inside
`node:test` because the sandbox returned `spawnSync EPERM`; the equivalent direct
synthetic CLI run and verifier passed, and a second direct invocation confirmed
the output-overwrite guard. Scoped ESLint, syntax checks, and `git diff --check`
passed. Runtime, portability, platform-independent, Android contract, and
work-order status validators passed. Strict AIPOS YAML passed for 922 files via
the validator API; the validator CLI's nested `git` listing was blocked by the
same sandbox `spawnSync EPERM`. The `pnpm run preflight` wrapper also cannot use
the isolated worktree's shared `node_modules` symlink. The TypeScript build
emitted the needed dist files but returned errors for missing React / React
Native dependencies in the shared workspace install; this change touches
JavaScript only. No market, sealed, blind-window, order-book, or Actual PAPER
artifact data was accessed.

The code and AIPOS record are based on current PR parent `eacd5c949192f94c7e386014466632addc2375c1`.
Exact-head CI and independent review for this follow-up remain pending. Keep the
existing PR Draft. Remaining P1 gaps include multi-market equal-weight parity,
a valid declared risk unit for net R-multiple, label-horizon derivation, and
adverse same-bar modeling. Preserve `PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED`;
no merge, deployment, risk change, or profitability claim is permitted.


## Exact-head checkpoint after publication

Commit `31e46e52fe6f9983af1313c57d957a3a6e25df30` is the current PR #3456
head; the PR remains OPEN / Draft and unmerged. All six exact-head workflows
passed: CI 47757143327, Actual PAPER 47757143299, Transport 47757143345,
Activation 47757143379, Broker 47757143291, and Capability 47757143330. The
CI's two optional causal jobs were skipped. The Actual PAPER evidence artifact
and logs were not opened. No independent PR review has been submitted. The
change improves recorded-summary consistency only; it is not a backtest rerun
or profitability result. Remaining P1 work and PAPER_ONLY / ZERO_AUTHORITY /
FAIL_CLOSED restrictions remain in force.
