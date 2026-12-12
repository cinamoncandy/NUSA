# Gap-fill absence and maximum stall health evidence

## Request and safety boundary

Implement display/evidence-only fields in the existing research gap-fill and `/health` paths. Do not change the gap-fill algorithm, cursor, absence recording, exchange API calls, schedule, event-loop sampling interval, stall threshold, trading authority, Risk, orders, or PAPER/LIVE behavior. No host diagnosis, release, restart, deployment, Ready transition, merge, sealed data access, or closure of #2815 was performed.

## Implementation

- `researchCandleBackfill.ts` optionally reads the existing bounded absence records for the evaluated window. It emits `absentConfirmedInWindow` and `fillableMissing` only when this read is valid. The latter uses the owner-confirmed formula `max(0, missing - recorded - absentConfirmedInWindow)`, because `missing` is captured before this attempt and `recorded` counts this attempt's writes. A failed/malformed display read omits both fields and leaves the underlying result untouched. `NO_GAPS` remains unassessed and fieldless.
- The orchestrator and `/health` independently retain only non-negative safe integers. Existing 20-market and market-key bounds, fixed status/error codes, and old-payload compatibility remain.
- `eventLoopStallMonitor.ts` records direct synchronous attribution with the largest sampled stall only when a measured segment covers the sampled lateness; otherwise its direct-attribution label is `UNATTRIBUTED`. It separately records the active fixed work label as correlation evidence, including counts for the active label. A later smaller stall cannot overwrite either max-sample label. Existing sampling and threshold are unchanged. Runtime wiring already spreads the monitor snapshot and carries the typed research summary; integration tests cover the path through HTTP `/health`.
- No evidence currently identifies which production task held the loop at the historical 4–5 second maxima. This change adds the missing attribution for a separately authorized future health observation; it does not claim a yielding culprit or change yield behavior.

## Validation

- Focused synthetic backfill, orchestrator-to-HTTP, event-loop monitor, and runtime liveness suites: 85/85 pass on Node 24.22.3.
- AIPOS YAML, portability, platform-independent tests, preflight constituent validators, Android release contract, WO provenance, AIPOS drift and cross-AI conformance, safety architecture/invariants, zero-authority guard, architecture validation/surfaces, research architecture, and `git diff --check`: pass.
- Root `tsc -p tsconfig.json --noEmit --incremental false`: no diagnostics in changed Cloud files; exits 2 on existing mobile missing dependencies (`react`, `@react-native-async-storage/async-storage`) and resulting implicit-any diagnostics.
- `pnpm run preflight` did not reach its script: pnpm attempted automatic workspace dependency installation and could not create its default store directory. No install completed or was retried because disk headroom was low; every command in the preflight script passed individually.
- Local repository-truth validation is limited by a shallow checkout. GitHub compare confirms `a1b17042` is 8088 commits ahead of and descends from `f875980e`, the AIPOS base.
- No production/health-only/host evidence was read. The owner instructed that no non-author review be requested; exact-head CI evidence is recorded below.

## Next

Keep Draft PR #3523 open for the owner's decision. Do not request a non-author review per the owner's instruction. Keep #2815 open. A later health-only observation requires separate Release approval.

## 2026-12-12 fixed work-label follow-up

- Added fixed labels `GAP_FILL_RUN`, `GAP_FILL_WRITE`, `RESEARCH_STORE_READ`, and `OBSERVATION_WRITE`; existing `RESEARCH_MANIFEST_BUILD` and `UNATTRIBUTED` remain. The `/health` sanitizer uses this fixed allowlist and still drops unknown strings.
- One shared process-local timer tracker now covers the whole asynchronous `fillGaps` run, synchronous research candle/progress/manifest store reads, gap-fill and materialization writes, plus WebSocket/REST order-book and trade observation writes. No market/value fields are part of labels.
- Direct attribution uses the longest single synchronous segment since the previous sample only when its measured duration covers the monitor's sampled lateness; otherwise the direct-attribution label is `UNATTRIBUTED`. The active high-level fixed label (including `GAP_FILL_RUN`) is reported separately as correlation evidence and is never presented as direct attribution.
- Overlapping async scopes remove their own token when restored. If an earlier operation completes first, the latest still-active label remains in `/health`, and completion of that operation cannot resurrect the completed scope.
- No awaits, yields, API requests, schedules, thresholds, logging, trading paths, or data algorithms were changed.
- The earlier 85/85 results describe only the pre-label implementation. At prior head `8a91530bbe989f99ba8409be91d115cfa4a75684`, CI passed preflight/typecheck but `coverage-core-2` exposed a stale 24-argument assertion in `tests/cloud-runtime-options.test.js`; `eventLoopWorkTracker` makes the positional contract 25 arguments. The count was updated and the option interface order now matches the positional slot. The focused options test passes 2/2 and `git diff --check` passes. Exact-head CI at code head `e18a0ed4658d190fb10778cd37e213faa527dc0b` (run `48916046324`) passed validation, all coverage shards and aggregate, UI E2E, and test; Actual PAPER, Linux Host Control, Restricted LIVE, and read-only broker companion workflows also passed. Those results predate the reviewer follow-up below.
- No production access, release, restart, or `health_only` run was performed.
- Published as Draft PR [#3523](https://github.com/cinamoncandy/NUSA/pull/3523); the implementation commit is `9e14ff704787001400eb493b27f55ea134b82c44`. The live PR page is the source for its current head and CI state. No non-author reviewer was requested per the owner's instruction.
- The first exact-head CI attempt failed at AIPOS preflight because the work-order status was outside its allowed enum; runtime, portability, platform-independent, and Android release-contract preflight steps passed. The work-order status is corrected to `IN_PROGRESS`.
- After the startup-order correction, exact-head CI at `8a91530bbe989f99ba8409be91d115cfa4a75684` exposed the stale positional count. The correction was pushed and the new tests and exact-head CI passed as recorded above.

## 2026-12-12 reviewer follow-up

- Changed `eventLoopStallCountByWork`, `lastEventLoopStallWorkName`, and `eventLoopMaxStallWorkName` to direct synchronous attribution. A label is used only when the measured synchronous segment covers the sampled lateness; all other stalls count as `UNATTRIBUTED`.
- Added `eventLoopStallCountByActiveWork`, `lastEventLoopStallActiveWorkName`, and `eventLoopMaxStallActiveWorkName` for fixed-label overlap/correlation. The health sanitizer allowlists the work labels and `IDLE`; arbitrary strings and invalid counts are dropped. `GAP_FILL_RUN` therefore shows overlap without being presented as cause.
- Replaced previous-label restoration with tokenized active scopes. A non-LIFO completion removes only its own scope; added a synthetic regression for the A-finishes-before-B case.
- Added monitor and `/health` regressions for async `GAP_FILL_RUN` overlap, direct synchronous attribution, active/cause separation, unknown values, and max-label retention. Performance impact is not measured; there were no yield, scheduling, I/O, or trading changes.
- First reviewer-follow-up CI run `48922053073` found that one test still counted a second uncovered stall under the active manifest label. Corrected its expectation to count both uncovered stalls as `UNATTRIBUTED`.
- After correcting that expectation, exact-head CI at code head `3e8be9e47b7a6615d316e38818b3230be359feba` (run `48922332257`) passed validation, all core shards, UI E2E, aggregate coverage, test, Actual PAPER, Linux Host Control, Restricted LIVE, and read-only broker companion workflows.
