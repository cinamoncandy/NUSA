# Handoff — REGIME_BREAKOUT Forward Test FAIL (2026-12-13)

## Scope and source

- Scope: preserve the frozen forward-test verdict, failure causes, and PAPER promotion block.
- Baseline: main@7907b44dd249196d3c96753934a561be01b3e55c.
- Existing PR: [#3550](https://github.com/cinamoncandy/NUSA/pull/3550), kept Open/Draft; this work extends the existing draft rather than opening another PR.
- Original run time: 2026-12-13T01:00:00Z, as reported in the pre-existing PR summary. The script does not persist its internal clock.
- Original stdout and exact non-BTC market trade counts / per-market 2x-cost returns were not retained. No stdout hash is claimed.
- Frozen commit: d915e5afedf48f6732f19e16c5d1d2bb8d55ae4.
- Frozen script SHA-256: b0b495b52d5317d93d7bdd914f0afbb2fe3342ca12d4b801bbb444854ac3a9e3.
- Result summary JSON SHA-256: 7fb7170a0ad1b1949c77c0a02b8e331b0b17cdec71a60a50c8a9dd6a79173fcf; this hashes the retained summary, not the original stdout.

## Verdict and disposition

- FAIL at 60.0 forward days: 7 total round trips, base mean -4.32%, 2x-cost mean -4.58%, 0/5 markets positive.
- Base-cost net returns: BTC 0.00% (0 trades), ETH -6.06%, XRP -9.87%, SOL -5.09%, DOGE -0.58%.
- The unchanged preregistered gate required both net means >0, at least 20 round trips, and at least 3/5 positive markets.
- PAPER promotion is BLOCKED. Pinned-main candidate records show NO_ELIGIBLE_STRATEGY.
- No strategy, threshold, risk, capital, runtime binding, or order path was changed.

## Cause analysis

- Trade scarcity: 7 vs. 20 required.
- Costs: mean drops another 0.26 percentage points under 2x costs; the original record cannot separate exact gross-to-net cost effects.
- Market losses: all four traded markets show negative base-cost net returns; zero of five are positive.
- Execution assumption: same-close signal/fill, no explicit current partial-candle exclusion, and terminal open positions force-closed at the last close.

## Protocol note

A later local invocation at 2026-12-13T02:53:07Z occurred during the earlier follow-up before PR #3550 was discovered. It is excluded from this canonical record and is not treated as an independent validation. No further run, parameter change, or holdout reuse is permitted.

## Independent scope

Main's PAPER/Risk/Lease/ledger readiness and Claude's deployed-host/data-health checks are separate gates and were not performed by this research record. PAPER restart must remain blocked until those gates and independent approval are satisfied.
