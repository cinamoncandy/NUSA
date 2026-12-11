# Alpha Lab X3 exploration result — 2026-12-11

## Work order and repository snapshot

- Active work order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3` (`IN_PROGRESS`).
- X3 branch: `codex/wo-research-20261130-alpha-lab-x3-exploration`.
- Frozen evaluator implementation: `87f00c98c5769522a327f27de7b08998ff720a24`; evaluator SHA-256 `0dac25526975f89e5bbc392c35488fe30088f2d2aeb6d76908385780cad08773`.
- Current main at recheck: `d1deea7406be5dea86c4700fb5144f07896f4fcc`. PR #3456 is merged; its research limitations remain.
- X3 Draft PR #3511 was `OPEN / Draft / mergeable` at review point `a097e5f8688f62a554a075ef76ba5a03289c69ab`, based on X2 PR #3507 head `6f996cd4563539815a13a003b7573ef7c2515995`. No workflow runs were found for that head. X2 PR #3507 was still open/draft and not mergeable at the GitHub recheck.
- This report advances the X3 PR head. Recheck PR status and workflows at the resulting exact head before any further gate transition.

## Study result

The owner supplied the one-shot terminal output. It reports a read-only run with no database mutation or network fetch, using stored 1-minute candles before `2026-11-05T00:00:00Z`, deriving 5-minute and 1-hour bars in memory, charging 15 bps per side, holding 12 contiguous 5-minute bars, and comparing against a timestamp-matched five-market equal-weight basket.

- H-CRT: 19 candidate signals, 2 evaluated. Mean net return `-0.4295%`; benchmark net return `-0.1429%`; mean net excess `-0.2866` percentage points.
- H-CANDLE: 230 candidate signals, 53 evaluated. Mean net return `-0.4516%`; benchmark net return `-0.4893%`; mean net excess `+0.0376` percentage points. All five market-level mean net returns are negative.

The machine-readable run output and a fuller interpretation are in `docs/research/alpha-lab-x3-exploration-result-2026-12-10.json` and `docs/research/alpha-lab-x3-exploration-report-2026-12-10.md`. These are arithmetic mean signal returns, not compounded portfolio results. This was exploratory, not preregistered confirmation; significance was not tested and profitability was not established. Do not tune or rerun this history based on the result.

## Evidence and limitations

- The output records `UPBIT_PUBLIC_CANDLES` as the source label but marks evidence `CALLER_SUPPLIED_CANDLES_UNVERIFIED`; hashes support reproducibility, not source authentication.
- Timestamps are theoretical candle closes only. Feed receipt, decision latency, execution realism, queue position, and market impact are unverified or unmodeled.
- Promotion is ineligible; trade authority is `NONE`. No sealed/blind outcome values or Actual PAPER artifacts were used.
- This turn parsed the supplied output and asserted its read-only/no-fetch/no-promotion flags. The prior code checkpoint reported 26/26 synthetic tests; these were not rerun for this documentation/evidence update. No strategy or evaluator code changed.
- Alpha Gauntlet P1 remains incomplete: net R is unavailable without canonical initial-risk input; actual label availability remains unverified; same-bar OHLC execution is unsupported. X1/X2 review and merge gates remain open.

## Next permitted action

Update the existing Draft PR #3511 with this result, verify exact-head checks, and keep the PR Draft pending independent review and upstream X2 integration. Do not claim profitability, promote a strategy, access sealed/Actual PAPER artifacts, or modify Risk/TradePermission authority.

PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, `liveAuthority=NONE`,
`productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain in force.
