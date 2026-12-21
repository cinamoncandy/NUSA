# Claude handoff: Gap Fill proof observability

## Scope

Owner-requested display-only increment on `WO-DATA-20261105-GAPFILL-PER-MARKET-HEALTH-20261209`, based on protected `main` SHA `445589444298fd37ae98998bc5e143d69966029d`.

The bounded `researchGapFill.lastByMarket` projection carries `confirmedAbsent` and `historyComplete` from the existing per-market summary. Attempted gap-fill scans now expose their already-computed accumulator values even when they are `confirmedAbsent: 0` and `historyComplete: false`; `NO_GAPS` early returns remain fieldless because no scan was performed. The orchestrator and `/health` sanitizer preserve zero/false; malformed optional values are omitted without dropping an otherwise-valid row. Older fieldless summaries remain compatible. The existing 20-market and market-key length bounds remain in place. `confirmedAbsent` is newly recorded absence count for that attempt, not the lifetime absence total. `historyComplete` means the cursor reached the oldest required candle; it does not claim every returned row was valid.

The change does not alter gap-fill/backfill algorithms, absence recording, cursor behavior, API calls, schedule or execution timing, risk, authority, or persistence. Issue #2815 remains open. No release, restart, deployment, or host diagnostic was performed. `health_only` observation remains for a separately approved Release.

## Local verification

- `node --test tests/research-candle-backfill.test.js tests/research-gap-fill-health.test.js tests/cloud-runtime-liveness-health.test.js tests/research-experiment-composition.test.js`: **109/109 passed**. Includes production `fillRecentGaps` results emitting zero/false for attempted scans, fieldless `NO_GAPS` short circuits, end-to-end synthetic orchestrator → runtime → HTTP `/health`, malformed values, fieldless compatibility, and existing bounds.
- Changed-scope TypeScript check for `researchCandleBackfill.ts`, `researchExperimentOrchestrator.ts`, `runtime.ts`, and `server.ts`: **passed**.
- `node scripts/validate-aipos-yaml.js`: **passed** (969 YAML files parse strictly; 853 work orders validated).
- `node scripts/validate-repository-portability.js`: **passed**.
- `node scripts/validate-platform-independent-tests.js`: **passed**.
- `git diff --check`: **passed**.

The first broad targeted run had one unrelated `ENOSPC` failure in a composition fixture. The test creates temporary SQLite directories under `/tmp/nusa-compose-*` without cleanup. Only those exact generated test-artifact directories were removed; the failed test then passed alone and the full targeted trio passed 89/89.

## Still pending

Full `preflight`, build, full typecheck, `validate:full`, security gate, and full repository tests were not run. The previous HEAD CI does not cover the producer-output follow-up. Exact-head CI and a fresh independent Research/Data review are pending on the updated HEAD. Production `/health` behavior and actual health-only host values are unverified. Review this exact Draft PR HEAD; do not treat this handoff as an approval or release authorization.
