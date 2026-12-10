# Gap-fill absence and maximum stall health evidence

## Request and safety boundary

Implement display/evidence-only fields in the existing research gap-fill and `/health` paths. Do not change the gap-fill algorithm, cursor, absence recording, exchange API calls, schedule, event-loop sampling interval, stall threshold, trading authority, Risk, orders, or PAPER/LIVE behavior. No host diagnosis, release, restart, deployment, Ready transition, merge, sealed data access, or closure of #2815 was performed.

## Implementation

- `researchCandleBackfill.ts` optionally reads the existing bounded absence records for the evaluated window. It emits `absentConfirmedInWindow` and `fillableMissing` only when this read is valid. The latter uses the owner-confirmed formula `max(0, missing - recorded - absentConfirmedInWindow)`, because `missing` is captured before this attempt and `recorded` counts this attempt's writes. A failed/malformed display read omits both fields and leaves the underlying result untouched. `NO_GAPS` remains unassessed and fieldless.
- The orchestrator and `/health` independently retain only non-negative safe integers. Existing 20-market and market-key bounds, fixed status/error codes, and old-payload compatibility remain.
- `eventLoopStallMonitor.ts` records a fixed work label with the largest sampled stall and threshold-crossing counts for `RESEARCH_MANIFEST_BUILD` and `UNATTRIBUTED`. A later smaller stall cannot overwrite the max label. Existing sampling and threshold are unchanged. Runtime wiring already spreads the monitor snapshot and carries the typed research summary; integration tests cover the path through HTTP `/health`.
- No evidence currently identifies which production task held the loop at the historical 4–5 second maxima. This change adds the missing attribution for a separately authorized future health observation; it does not claim a yielding culprit or change yield behavior.

## Validation

- Focused synthetic backfill, orchestrator-to-HTTP, event-loop monitor, and runtime liveness suites: 85/85 pass on Node 24.22.3.
- AIPOS YAML, portability, platform-independent tests, preflight constituent validators, Android release contract, WO provenance, AIPOS drift and cross-AI conformance, safety architecture/invariants, zero-authority guard, architecture validation/surfaces, research architecture, and `git diff --check`: pass.
- Root `tsc -p tsconfig.json --noEmit --incremental false`: no diagnostics in changed Cloud files; exits 2 on existing mobile missing dependencies (`react`, `@react-native-async-storage/async-storage`) and resulting implicit-any diagnostics.
- `pnpm run preflight` did not reach its script: pnpm attempted automatic workspace dependency installation and could not create its default store directory. No install completed or was retried because disk headroom was low; every command in the preflight script passed individually.
- Local repository-truth validation is limited by a shallow checkout. GitHub compare confirms `a1b17042` is 8088 commits ahead of and descends from `f875980e`, the AIPOS base.
- No production/health-only/host evidence was read. CI and independent non-author review remain pending until a Draft PR exists.

## Next

Publish the isolated branch as a Draft PR after local gates; obtain fresh exact-head CI and an independent non-author review. Keep #2815 open. A later health-only observation requires separate Release approval.
