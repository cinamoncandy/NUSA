# Alpha Gauntlet label horizon purge handoff

## Result

Partial P1 progress in the existing walk-forward evaluator. The code change is committed locally as `4aaecf699bd12369b6927260641c6d3d40a7c27f` on `codex/wo-research-20261130-alpha-lab-p1-p3`. Draft PR #3456 is open against `main`; when this note was prepared its remote head was still `858faef599915651375355edc82fa84cac2508ce`, so this slice had not yet reached GitHub or exact-head CI.

## Change

- Supports caller-declared `labelHorizonCandles` and a separately recorded `embargoCandles`, while retaining the legacy `boundaryGapCandles` compatibility path.
- Strict requests can require a positive horizon. The runner separates adjacent test windows by the test length plus label horizon and embargo.
- The independent verifier reconstructs the windows and checks label/embargo separation and exploration-only classification.
- Every result is marked `EXPLORATION_ONLY` and `promotionEligible: false`.
- Updated `docs/research/walk-forward-contract.md` and synthetic regression coverage.

## Verification

- `pnpm exec tsc -p tsconfig.json`: PASS.
- `node -r ./tests/register-dist.cjs --test tests/walk-forward-*.test.js tests/research-walk-forward-windows.test.js`: 86/86 PASS on synthetic fixtures.
- Scoped ESLint on changed JavaScript/test files: PASS.
- `pnpm run preflight`: PASS (runtime, repository portability, platform-independent tests, Android contract, 819 work-order status records, strict YAML validation).
- `git diff --check`: PASS.
- No market, sealed, or outcome data accessed; no external model or market data downloaded.

## Limits and remaining P1 work

The label horizon remains caller-supplied: this evaluator does not derive or prove the bound from a label definition. The common evaluator is not complete. Untouched holdout reservation, realistic cost/fill constraints, baseline parity, required metric set and confidence intervals, predeclared regime splits, family-wise/data-snooping control, and append-only hash-chained results still need work. No performance improvement or profitable strategy is claimed. The reused engine executes at the next observation close; it still does not model queue position, order-book depth, minimum-notional constraints, or partial fills.

## Next permitted action

Verify CI against the current exact head of the existing Draft PR #3456. Keep the PR Draft and obtain non-author review. Continue only the remaining P1 controls under the active work order; MAPIE/model comparisons stay blocked until the evaluator and independent gates are ready.

## Safety

PAPER_ONLY; `liveAuthority=NONE`; `productionMutationAllowed=false`; `aiAuthority=ZERO_AUTHORITY`; FAIL_CLOSED. No orders, transfers, risk-limit changes, merge, or deployment.

## Publication checkpoint update

The implementation and handoff were pushed to the existing Draft PR with a guarded fast-forward from the previously observed remote head. The PR body now records the new scope and limitations. The first workflow/status lookup for the published checkpoint returned no CI runs yet, so exact-head CI is still pending. Check the current PR head before relying on any result.

## Exact-head CI checkpoint

PR #3456 remained open and Draft at exact head `475be5d17fbcff04fa5cec47b0e75c37f5b31194` on base `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`. GitHub checks passed: CI run 47624925792, PAPER public-market E2E 47624925790, Restricted LIVE Activation Rehearsal 47624925915, Capability Surface Guard 47624925809, Transport Credential Readiness 47624925827, and Read-only Broker Credential Integration 47624925814. This is repository CI evidence only; it is not evidence of strategy performance or production deployment. Independent non-author review is still required. The remaining evaluator work listed above is not complete.

## Fill-contract correction awaiting publication

A source/test cross-check found the runner header and contract had incorrectly described same-candle fills. The reused `BacktestEngine` actually forms a signal from completed observation `t`, then attempts execution at the next observation close (`t+1`). Its `BacktestPoint` input has close prices only; there is no next-open, queue-position, order-book-depth, minimum-notional, or partial-fill model. The runner contract, request-validation error, and handoff were corrected without changing execution logic. Local validation: TypeScript PASS; `tests/backtest-engine.test.js` and `tests/walk-forward-request.test.js` PASS; scoped ESLint and `git diff --check` PASS. The follow-up was published to Draft PR #3456 at `dca7a9e75b182128f8cb600d80439b4a977aea58`; exact-head CI, PAPER E2E, and all safety companion workflows passed. The PR remains Draft and independent non-author review is pending. The previous remote PR head `475be5d17fbcff04fa5cec47b0e75c37f5b31194` had passed CI, PAPER E2E, and safety companion checks as recorded above.


Next permitted step: obtain the independent review and continue the remaining P1 requirements under the same work order. Do not claim performance improvement; MAPIE/model comparisons remain blocked until the common evaluator and separate gates are complete.

## Minimum cost floor checkpoint

The local follow-up is committed as `e1547dcd7cd90d21a7dbb839ebe00903c75d3648` on the existing Alpha Gauntlet branch. It requires a minimum modeled execution cost of 15 bps per side across walk-forward requests and every parameter-robustness condition. The recorded basis is fee + half the full quoted spread + slippage. Results include the component breakdown and hash; independent verifiers recompute the basis from the request and reject under-floor inputs even when the runner returns a request-level failure. The canonical synthetic real-market request now starts at 15 bps per side.

Verification on synthetic fixtures: TypeScript PASS; Alpha Gauntlet regression suite 139/139 PASS, including the research-only boundary guard; scoped ESLint 0 errors and 5 pre-existing warnings; `git diff --check` PASS. `pnpm run preflight` PASS (runtime, repository portability, platform-independent tests, Android release contract, 819 work-order records, strict YAML 913 files). No market, sealed, or outcome data was accessed. This does not add minimum-order, queue-position, liquidity, or partial-fill handling and is not a profitability result.

The cost-floor tree was published to the existing Draft PR #3456 as `53c6200e0a1c7631b8725a35f35da9dc8e9708a4`, parented to the rechecked remote head `dca7a9e75b182128f8cb600d80439b4a977aea58`. GitHub's tree SHA exactly matches the validated local tree (`e2e96d41612c62c8d0be047af555d7596430b396`). Main remains `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`; the PR remains Draft. Exact-head workflows are 6/6 PASS at 53c6200e0a1c7631b8725a35f35da9dc8e9708a4: CI 47633923458; PAPER public-market evidence 47633923481; Restricted LIVE Activation Rehearsal 47633923504; Capability Surface Guard 47633923324; Transport Credential Readiness 47633923451; and Read-only Broker Credential Integration 47633923503. Independent non-author review remains pending. The ordinary `git push` path was unavailable because the workspace proxy refused the connection; the guarded GitHub ref update succeeded without changing main.
