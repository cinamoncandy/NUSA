# Handoff — all-KRW dynamic opportunity research

- Work order: WO-RESEARCH-20261214-ALLKRW-DYNAMIC-OPPORTUNITY
- Branch: codex/wo-research-20261214-allkrw-dynamic-opportunity
- Base main: b492bfa6a8ea7433a7e8ee95077fe5354ad5e69a
- Draft PR: #3574; current remediation source commit: 9fa6599683fe3267d476c4044b5d472cb63b92e4.
- Current stage: synthetic M0-M3 signal adapter; no market-data experiment.

## Completed

- Added a draft signal preregistration with fixed hourly M0-M3 definitions and a single primary 60-minute exit. Alternate exits and the outcome protocol remain open and non-pass-eligible.
- Added a pure point-in-time rank adapter. It requires at least 20 markets and a complete point-in-time universe, rejects missing, stale, or future feature inputs, sorts deterministically, and abstains if no market qualifies. It emits no order/fill.
- Added synthetic regressions. The focused test command, JS syntax check, diff check, Python YAML parse, AIPOS drift, work-order index, and research architecture guard passed.
- The repository YAML validator could not run because js-yaml is not installed in the worktree; no dependency installation was attempted.
- Independent review of initial PR HEAD 72fc57ae8c2528bc3b782cef1ca86fcc3893613c found P1: M2 ATR included the breakout hour; P2: M3 did not demonstrate liquidity-driven rank change; P2: upstream feature-window/availability proof remains required. Fixed the first two in a successor and added the upstream-proof gate; exact-head re-review pending.
- Remediation source head 9fa6599683fe3267d476c4044b5d472cb63b92e4 passed the focused synthetic test, syntax, diff, YAML parsing, AIPOS drift, work-order index and research architecture checks.
- Independent exact-head review of 905e495d9c9ae1660e60c6143d29187235d2f770 passed the scoped synthetic ranker/preregistration with no P0/P1/P2 findings. This is not a formal GitHub review, Audit, Release, data authorization or profitability evidence. Four exact-head workflows succeeded; repository CI and Actual PAPER Runtime Evidence were still running. No Actual PAPER logs or artifacts were opened.

## Blocker and next permitted step

Market values remain blocked. Before any retrieval or experiment, record the exact source/artifact, UTC evaluation dates, point-in-time listing/delisting universe, data provenance and operation; freeze alternative exits, total trial count and statistical pass rule; and obtain independent preregistration review plus owner data-scope authorization. Do not reuse the spent historical holdouts. Preserve NO_ELIGIBLE_STRATEGY until a separate future evaluation independently passes.

No profitability improvement is claimed. No market data, sealed data, or Actual PAPER artifact was accessed. PAPER_ONLY, ZERO_AUTHORITY, and FAIL_CLOSED remain unchanged.


## CI failure diagnosis and scoped repair

At PR head `dd5ca867c27143985d897c206ca013456df7ffb3`, CI's `coverage-core-0` failed in the Autopilot unwired-export ledger test. The test found `opportunityPlanner.ts#rankOpportunities` had a production call site; the apparent call was actually this research branch's separate `rankOpportunities` function declaration. Renamed the adapter function to `rankDynamicOpportunity`. The focused synthetic test and a standalone run of the repository detector algorithm pass with zero stale/undeclared entries. `pnpm run build` could not start locally (pnpm SQLite store error/registry fetch failure); preflight component scripts passed. Exact-head CI remains required.

A separate planning-only dataset work order `WO-RESEARCH-20261215-ALLKRW-FORWARD-DATASET` was drafted under OWNER approval for authoring only. It does not authorize HTTP requests, collection, storage, outcome reads, or experiments. The approved proposal covers Upbit full-KRW completed 60m candles and hourly market snapshots for `[2026-12-15T00:00:00Z, 2027-01-14T00:00:00Z)`. M1 (15m input), execution quality/spread/impact, run code, storage destination, independent run review, and OWNER run authorization remain blocked.


- AIPOS now records `reviewed_source_head: 8696dc048742a884f04519708f5be8cecb2403b8`; it intentionally does not claim this is the mutable PR's current head. Read current PR head and CI directly from GitHub after any documentation update.
