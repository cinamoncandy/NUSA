# Alpha Lab X3 exploration result — 2026-12-11

## Work order and repository snapshot

- Active work order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3` (`IN_PROGRESS`).
- X3 branch: `codex/wo-research-20261130-alpha-lab-x3-exploration`.
- Frozen evaluator implementation: `87f00c98c5769522a327f27de7b08998ff720a24`; evaluator SHA-256 `0dac25526975f89e5bbc392c35488fe30088f2d2aeb6d76908385780cad08773`.
- Current main at recheck: `d1deea7406be5dea86c4700fb5144f07896f4fcc`. PR #3456 is merged; its research limitations remain.
- X3 Draft PR #3511 was `OPEN / Draft / mergeable` at review point `a097e5f8688f62a554a075ef76ba5a03289c69ab`, based on X2 PR #3507 head `6f996cd4563539815a13a003b7573ef7c2515995`. No required workflow runs were found for that head. #3507 was non-mergeable at the earlier recheck; a later live GitHub recheck reports #3507 OPEN/Draft and mergeable=true, still unmerged.
- The correction is being carried on the existing X3 PR branch. Recheck the live PR head and workflows before any gate transition; keep it Draft until required CI and an updated independent review are present.

## Study result

The owner supplied the one-shot terminal output. It reports a read-only run with no database mutation or network fetch, using stored 1-minute candles before `2026-11-05T00:00:00Z`, deriving 5-minute and 1-hour bars in memory, charging 15 bps per side, holding 12 contiguous 5-minute bars, and comparing against a timestamp-matched five-market equal-weight basket.

- H-CRT: 19 candidate signals, 2 evaluated. Mean net return `-0.4295%`; benchmark net return `-0.1429%`; mean net excess `-0.2866` percentage points.
- H-CANDLE: 230 candidate signals, 53 evaluated. Mean net return `-0.4516%`; benchmark net return `-0.4893%`; mean net excess `+0.0376` percentage points. All five market-level mean net returns are negative.

The machine-readable run output and a fuller interpretation are in `docs/research/alpha-lab-x3-exploration-result-2026-12-10.json` and `docs/research/alpha-lab-x3-exploration-report-2026-12-10.md`. These are arithmetic mean signal returns, not compounded portfolio results. This was exploratory, not preregistered confirmation; significance was not tested and profitability was not established. Do not tune or rerun this history based on the result.

## Evidence and limitations

- The output records `UPBIT_PUBLIC_CANDLES` as the source label but marks evidence `CALLER_SUPPLIED_CANDLES_UNVERIFIED`; hashes support reproducibility, not source authentication.
- Timestamps are theoretical candle closes only. Feed receipt, decision latency, execution realism, queue position, and market impact are unverified or unmodeled.
- Promotion is ineligible; trade authority is `NONE`. No sealed/blind outcome values or Actual PAPER artifacts were used.
- At the result-recording checkpoint, the supplied output's read-only/no-fetch/no-promotion flags were asserted and the prior evaluator checkpoint reported 26/26 synthetic tests. The later review correction and its tests are recorded below.
- Alpha Gauntlet P1 remains incomplete: net R is unavailable without canonical initial-risk input; actual label availability remains unverified; same-bar OHLC execution is unsupported. X1/X2 review and merge gates remain open.

## Next permitted action

If the locally validated correction is not yet reflected in PR #3511, publish it only on that existing branch. Then recheck the live exact head, required CI, and independent review; keep the stacked PR Draft while any gate is missing. Do not claim profitability, promote a strategy, access sealed/Actual PAPER artifacts, or modify Risk/TradePermission authority.

PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, `liveAuthority=NONE`,
`productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain in force.

## Independent review correction — 2026-12-11

Review of PR #3511 at `809eec947a22da1529dbf158fd945374639d9b4d` found a
protocol-fidelity defect: if the first 5-minute bar after a signal was missing,
the evaluator could silently treat a later bar as entry. The evaluator now
requires exact signal-close/entry-open adjacency and counts a gap as an
incomplete hold window. Synthetic red/green regressions cover both H-CRT and
H-CANDLE; the focused X3 suite passes 10/10, detector tests 16/16, and boundary
tests 2/2. The one-shot JSON is preserved unchanged, but its numeric results are
not protocol-conformant evidence and must not be used for selection or
profitability; the same history was not rerun. Benchmark-missing exclusions
were 13/19 for H-CRT and 117/230 for H-CANDLE; missingness dependence on
outcomes is unanalysed.

The review baseline has no required exact-head CI status and no formal review.
A Draft PR's base branch is the X2 branch; the workflow trigger currently
targets `main`, so hosted CI coverage for this stacked PR remains unresolved.
Keep PR #3511 Draft. Synthetic tests pass: X3 10/10, detector 16/16, research
boundary 2/2, and AIPOS state-directory 1/1. Runtime, repository portability,
platform-independent tests, and Android release contract checks pass when
invoked directly. `pnpm run preflight` could not start because pnpm could not
open its SQLite store and fetch registry metadata. The strict AIPOS validator
reached work-order status PASS (854 records) but its `spawnSync git` call hit
EPERM; rerunning its validation functions with the exact tracked-file list
obtained by shell `git ls-files` passed all 974 tracked YAML files and the
854-work-order status check. No historical study was rerun.

## Upstream merge-control incident — PR #3456

The supplied review report and direct GitHub reads show PR #3456 merged at
`2026-12-09T14:08:37Z` with zero formal reviews while a non-author review
request was pending. Merge commit `445589444298fd37ae98998bc5e143d69966029d`
and reviewed head `8f5031a83556e072ef927a63ebb98138079da641` have identical
tree SHA `d7530e05cf67b1a6ecb0c035dec2250328f6801b`. The report finds the code
passes and does not recommend a revert. This is recorded as an independent
review gate bypass; no change was made to PR #3456 or to release controls.
