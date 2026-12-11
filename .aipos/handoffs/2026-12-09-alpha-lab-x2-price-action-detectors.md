# Alpha Lab X2 price-action detectors handoff — 2026-12-09

## Scope

Work Order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`, step X2.

Implement pure research detectors for candle patterns and CRT in the existing
Alpha Lab source tree. No strategy registration, data study, order or runtime
integration is part of this step.

## Source and branch

- Branch: `codex/wo-research-20261130-alpha-lab-x2-candle-detectors`
- Base observed on GitHub: `183049648e14957c61b04236a444924a44e45dd4`
- The branch was created at that base. Before continuing, read the branch and
  any PR live from GitHub; this note does not assert a current commit or PR
  number.

## Implementation

- `scripts/alpha-lab/price-action-detectors.js` provides pure candle-pattern
  and CRT observations.
- Numeric ratios, trend lookback, swing-confirmation lag and Fibonacci band are
  required caller-supplied rule fields. The module has no default thresholds.
- Results label caller-supplied rule provenance as unverified. Synthetic test
  thresholds are not registrations.
- A 1h reference is eligible only after it is closed before the 5m bar opens.
  Timestamps represent theoretical candle-close time; real feed receipt time
  is unavailable in this contract.
- Upper sweeps are observations only. No short, fill, execution, strategy
  eligibility or profitability result is emitted.
- Product, service, and release import-boundary tests register the module as
  research-only.

## Local validation recorded

- `node --check scripts/alpha-lab/price-action-detectors.js`
- `node tests/alpha-lab-price-action-detectors.test.js`: 16/16 passed. Each of
  seven named patterns has a synthetic positive, near-miss and negative case.
- `node tests/alpha-gauntlet-research-boundary.test.js`: 2/2 passed.
- `git diff --check`: passed.

The exact current PR-head CI status is not asserted here. Check GitHub for the
branch's current PR and required checks before any gate transition. A fresh
non-author review is required; keep Draft until then.

## Evidence and safety limits

Tests use synthetic candles only. No market, blind, sealed, order-book, Actual
PAPER, account or outcome data was accessed. No profitability or model-quality
improvement is claimed.

PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, `liveAuthority=NONE`,
`productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain in
force. No Risk, TradePermission, deployment, release, or product path was
changed.

## Next action

Inspect the remote branch, any existing PR, and exact-head workflows. Continue
on that branch without duplicating a PR. Obtain fresh non-author review and
keep the PR Draft until all required checks and review gates are satisfied.
X3 exploration remains blocked until its separate data and registration
conditions are met.
