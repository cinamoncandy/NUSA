# AIPOS handoff — Alpha Lab E2 screen runner (2026-11-28)

## BTC benchmark validation follow-up

- BTC_BETA_ROT requires KRW-BTC data for the registered BTC trend and beta. A synthetic grammar lacking BTC previously passed validation and could produce no beta cohorts instead of identifying the impossible input. Validation now refuses it before any input file is opened; families that do not require BTC remain valid without it.
- Synthetic focused tests 16/16, syntax, scoped lint, preflight, AIPOS index and diff checks pass. Fresh exact-head CI and non-author review are needed. No historical market data was accessed, and the recorded 141-rule result remains unreproduced.

## Current work

- Parent work order: `WO-RESEARCH-20261128-CODEX-ALPHA-LAB-ENGINE`.
- Subtask: E2 offline declared-rule screen runner.
- Branch: `codex/alpha-lab-screen-runner-20261128`.
- Independent-review P1 implementation commit: `c9f516692986bf2f574a043666319f791734848e` (local; final AIPOS evidence commit and push pending).
- Base: `6e908e4f9d2339775f392f9f00279192b3298f3c`.
- Draft pull request: [#3357](https://github.com/cinamoncandy/NUSA/pull/3357), created at implementation commit `12d178b1868b64224d0f07d7e85ebff194c9a029`.

## Implementation

- `scripts/alpha-lab/screen.js` defines a canonical, hashed grammar for the six daily rule families in desk batch A. It fixes 15 bp base and 30 bp stress costs, 90-day minimum history, top-five long-only ranking, six-window discovery, one-sided normal second filter, and `0.05/K` Bonferroni bar.
- The runner accepts only a sorted, exact-match KRW universe, canonical grammar, regular market files, ascending UTC-daily OHLCV rows, and history strictly before `2026-11-05T00:00:00Z`. It hashes the grammar, each input file, and deterministic output; it performs no network access.
- `tests/alpha-lab-screen.test.js` uses synthetic fixtures only. Seven tests pass, including the original cutoff, hash, six-family, universe and row checks plus regressions for a non-overlapping weekday holding period, outcomes crossing the discovery/confirmation boundary, and a missing exit candle.
- `WEEKDAY_XS` now rejects holding periods above seven days. Discovery cohorts must exit on or before the cutoff; cohorts crossing it are excluded. A missing exit return in the eligible universe is recorded with signal date, exit date, evaluation period, and affected markets. The incomplete cohort is excluded from arithmetic, and any such gap blocks both screen-pass flags and forward-registration eligibility. The output disclosure states this conservative fail-closed policy; no missing return is imputed.
- The independent-review P1 fix passes the focused 7/7 suite, `node --check`, and `git diff --check` locally. Exact-head CI after this fix is pending.

## Sources and boundaries

- Read the parent work order, the Alpha Lab completion roadmap, the cross-section e-value design, the small-farm design, the desk batch A preregistration and result, and the existing `scripts/offline-desk-a-screen.js`.
- Scope is offline, read-only, daily-history research. Keep the existing historical scripts and their result records unchanged.
- The screen input cutoff is `2026-11-04`. Never access or derive prices from `2026-11-05` through `2026-12-05`, or order-book values from `2026-11-25T19:00Z` through the work order's release date.
- No network in tests; no host, app, trading, authority, threshold, gate or capital changes.

## Evidence limits

The checked-in repository has the preregistration and recorded summary, but no raw daily OHLCV directory for desk batch 1. Existing input-fetch scripts use public network access outside the repository. Therefore the synthetic tests verify input checks, costs, fixed filters, output hashing and cutoff refusal, but they do not substantiate byte-for-byte reproduction of the historical 141-rule result. That acceptance item remains unverified. Do not claim reproduction unless an existing permitted input artifact is available and independently verified without touching the blind window.

## Next action

Review follow-up was previously committed and pushed at `1e2a49695efdcc47f90cfd4fe03775218b5a1af7`. The additional missing-outcome fix was subsequently pushed; see the input coverage follow-up below for the current state. Keep #3357 Draft. The repository contains no raw daily desk-batch OHLCV input; byte-for-byte reproduction of the recorded 141-rule summary remains unverified. Do not access prices after the 2026-11-04 cutoff. Do not alter the previous scripts or recorded results.

## Input coverage follow-up — 2026-11-29

- The earlier missing-exit fix was pushed in head `e1ef61e5198d86f1d92e296987c56835815f444f` and its six GitHub workflows passed; non-author review remained pending. A synthetic regression now demonstrates a distinct gap: a missing signal-day price could silently drop a market from the eligible universe without setting the missing-exit flag.
- Each input market is checked for missing UTC daily rows from its first supplied row to the common last supplied date, including a trailing gap. The report lists affected markets, counts and the first/last missing dates. Any detected input gap prevents every family from passing discovery, confirmation or forward registration. No missing prices or returns are imputed. This is deliberately conservative: a gap outside a family's actual decision periods also blocks that family's pass.
- Data before a market's first supplied row is not inferred. Listing dates, completely omitted historical markets and survivor bias are not verified; existing survivorship and fill disclosures remain. No real market input or held-out data was read.
- Focused tests pass 10/10 with synthetic fixtures, including signal-day gaps, trailing gaps, unchanged full coverage, and later first supplied rows. The new head needs local preflight, exact-head GitHub CI and non-author review. Historical 141-rule reproduction remains unverified.

## Compression lookback follow-up — 2026-11-29

- A valid declared `VOL_COMPRESS_BREAK` grammar can have breakout or volume lookbacks longer than its range history. The earlier runner could index before the available segment and throw, or use a shortened volume history. The runner now requires a contiguous segment covering all three declared lookbacks and calculates historical ranges relative to its final candle.
- Synthetic regressions exercise the previously throwing parameters, a high outside a short breakout window but inside a long one, and different rankings from 20- versus 180-day volume history. These tests use no real market data. No thresholds, authority, trading behavior or forward eligibility criteria changed.
- Local tests and exact-head CI must be reported for the new head. The historical 141-rule reproduction and independent review remain outstanding.

## OHLC input validation follow-up — 2026-11-29

- A synthetic regression showed that candles with an open or close outside their reported high-low range were previously accepted. The input parser now rejects those internally inconsistent rows, including either boundary violation; opens and closes exactly on the boundaries remain valid.
- This check does not establish the authenticity or completeness of historical input. No market data was read. The historical 141-rule reproduction and non-author review remain outstanding; report local and exact-head CI evidence for the new commit separately.

## Synthetic reference comparison — 2026-11-29

- Added a no-network regression that feeds the same generated daily candles to the new runner and the existing `scripts/offline-desk-a-screen.js`. For all six declared desk families it compares cohort count, confirmation cohort count, discovery decision and second-filter decision. This checks one synthetic dataset, not every calculation, edge case or historical result; the known stricter missing-data and period-boundary policies can intentionally differ from the old script.
- The 141-rule acceptance wording needs reconciliation: `docs/ALPHA_LAB_TO_LIVE_DESIGN_2026-11-26.md` describes 141 across several historical research groups, whereas the cited desk-A reference script contains six families. The recorded aggregate cannot be established by this six-family synthetic check, and the raw historical inputs were not available. A design owner should clarify the expected acceptance artifact before anyone claims byte-for-byte 141-rule reproduction.
- Exact-head CI and non-author review are pending after this test change. No real candles, prices, order-book data or registry entries were accessed.

## Independent review follow-up — 2026-11-30

- Reconciled the E2 acceptance wording: the scope is reproduction of the recorded desk A verdicts on permitted original files when the owner runs the documented command, and the result remains `PARTIAL` until that run. The aggregate 141-rule summary is not an E2 output. The prior pinned head `8ee8798...` was removed from the work-order note; use the live GitHub PR head.
- The desk compression grammar now requires the reference's 139-day lookback (140 rows including the current day). A synthetic regression with one fewer leading row fails on the pre-fix code and passes on the fixed code.
- Incomplete input or outcome coverage now yields `INDETERMINATE_INCOMPLETE_DATA`. Confirmation excess, normal-approximation p-value, and stress excess are withheld when coverage is incomplete; missing coverage remains reported. Boundary-straddling missing outcomes include their signal cohort date.
- Output disclosures list remaining reproduction differences and their effect/direction: purged discovery removes boundary-crossing cohorts, tied SIZE_REV scores resolve by market name rather than input directory order, singleton sample standard deviation differs (`0` versus reference `NaN`) but is outside declared family input minima, and any input gap conservatively blocks all families.
- Code-fix commit: `30932bef09f9604ddebf46df116d74539d5d5420`.
- Local verification: 18/18 synthetic tests, including regression assertions that fail on the pre-fix review head; `node --check`, scoped ESLint, repository preflight, AIPOS YAML/provenance/index checks, and `git diff --check` pass. The 140-row test was rerun against pre-fix code and failed with one premature cohort; it passes on the fix. No historical price data or order-book data was read.
- Exact-head GitHub workflows passed on code-bearing PR SHA `180da8f394d813bec97981c7204f0427aa08eb6c`: CI [46413554396](https://github.com/cinamoncandy/NUSA/actions/runs/46413554396), Actual PAPER Public-Market Runtime Evidence [46413554438](https://github.com/cinamoncandy/NUSA/actions/runs/46413554438), Read-only Broker Credential Integration [46413554231](https://github.com/cinamoncandy/NUSA/actions/runs/46413554231), Restricted LIVE Transport [46413554277](https://github.com/cinamoncandy/NUSA/actions/runs/46413554277), Restricted LIVE Activation [46413554323](https://github.com/cinamoncandy/NUSA/actions/runs/46413554323), and Restricted LIVE Capability Surface Guard [46413554330](https://github.com/cinamoncandy/NUSA/actions/runs/46413554330). Optional causal-regression jobs were skipped.
- Limits: original desk A OHLCV files are absent, so exact historical verdict reproduction is still unverified; no screen was run. The broader 141-rule result is outside E2's six desk A families.
