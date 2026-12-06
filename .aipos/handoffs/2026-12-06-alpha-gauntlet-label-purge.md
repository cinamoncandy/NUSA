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

The label horizon remains caller-supplied: this evaluator does not derive or prove the bound from a label definition. The common evaluator is not complete. Untouched holdout reservation, realistic cost/fill constraints, baseline parity, required metric set and confidence intervals, predeclared regime splits, family-wise/data-snooping control, and append-only hash-chained results still need work. No performance improvement or profitable strategy is claimed. The current walk-forward same-candle close-fill assumption remains optimistic until the fill work is completed.

## Next permitted action

Verify CI against the current exact head of the existing Draft PR #3456. Keep the PR Draft and obtain non-author review. Continue only the remaining P1 controls under the active work order; MAPIE/model comparisons stay blocked until the evaluator and independent gates are ready.

## Safety

PAPER_ONLY; `liveAuthority=NONE`; `productionMutationAllowed=false`; `aiAuthority=ZERO_AUTHORITY`; FAIL_CLOSED. No orders, transfers, risk-limit changes, merge, or deployment.

## Publication checkpoint update

The implementation and handoff were pushed to the existing Draft PR with a guarded fast-forward from the previously observed remote head. The PR body now records the new scope and limitations. The first workflow/status lookup for the published checkpoint returned no CI runs yet, so exact-head CI is still pending. Check the current PR head before relying on any result.

## Exact-head CI checkpoint

PR #3456 remained open and Draft at exact head `475be5d17fbcff04fa5cec47b0e75c37f5b31194` on base `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`. GitHub checks passed: CI run 47624925792, PAPER public-market E2E 47624925790, Restricted LIVE Activation Rehearsal 47624925915, Capability Surface Guard 47624925809, Transport Credential Readiness 47624925827, and Read-only Broker Credential Integration 47624925814. This is repository CI evidence only; it is not evidence of strategy performance or production deployment. Independent non-author review is still required. The remaining evaluator work listed above is not complete.
