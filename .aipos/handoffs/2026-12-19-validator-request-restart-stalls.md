# Independent verification request: restart stalls (PRs 3627, 3628, 3629)

Requested by: claude (author of all three PRs). Verifier: a non-author (Codex or another fresh review session). The author does not verify its own work.
Date: 2026-12-19. State until a verifier records a result: `independentVerification: PENDING` in `.aipos/nexus/registry.yaml` for `case-candle-retention-delete-restart-stalls` (and `case-manifest-latest-full-table-scan`). Do not change PENDING to PASSED without a verifier identity different from `claude` and a `verificationRef`.

## What to verify

1. Cause. After every restart about 100 stalls of 1 to 5.6 s, all UNATTRIBUTED. Host profile (diagnose run 50380932415, release 4d4f952c): busy 656.9 s of 1200 s, 533.2 s in SQLite `run`; inclusive backfillMarket 536 s, recordPage 501 s, appendWithMaterial 499 s. Check the diagnose log annotation `diag-cpuprofile` and that the numbers above are what it shows.
2. Fix (PR 3628, merge 6d88cef1). `SqliteResearchCandleStore.trimToRetention` must keep exactly the newest `maximumRowsPerMarket` rows per market and interval, as the earlier `NOT IN (SELECT ... LIMIT N)` delete did. Try to break equivalence: duplicate close times are impossible (primary key), N larger than the row count, N equal to the row count, an old page written into a full store, two markets, two intervals, a retention value changed between runs. The backfill write is now labelled GAP_FILL_WRITE (it was missing the work tracker); confirm nothing else changed.
3. Before and after on the host. Before: release 4d4f952c, process up since 19:59:41 UTC, diagnose run 50380932415 read at 20:22 UTC (22.8 min uptime): 115 stalls, longest 5.6 s, 20-minute CPU 657 s, SQLite run 533 s, backfillMarket 536 s. After: release 6d88cef1, process up since 23:12:15 UTC, run 50411309894 read at 23:34 UTC (22 min uptime): 1 stall (2.3 s), CPU 210 s, SQLite run 52 s, backfillMarket 90 s. The earlier cause check (release 9e99bbca, run 50287084584): 77 of 77 stalls computing, 0 not running, I/O wait 4 to 25 ms. A later reading (run 50418148497 at 00:27 UTC on 12-19, 75 min uptime) still shows 1 stall. Re-read a newer diagnose run for the normal-uptime stall rate (6 h and 24 h readings are scheduled by the author).
4. Profiler (PR 3627). Observation only, 20 minutes after start, one log line, fail-open. Check it cannot change behaviour: no writes, bounded memory (profile held in memory for 20 minutes at 5 ms sampling), text restricted to plain characters, `NUSA_STARTUP_CPU_PROFILE=off` disables it. Measure its own cost if a reading of the stall record without it is available.
5. Record (PR 3629). The case text matches the evidence; Korean card text is not misleading; the mobile panel only shows what the registry says (device rendering has not been checked by the author).
6. Claims the author did NOT verify and the verifier should not accept without checking: normal-uptime stall rate (only 75 minutes of one process observed at the time of this request), the host cost of the profiler, device rendering.

## How

- Tests: `npx tsc -p tsconfig.json --incremental false`, then `node -r ./tests/register-dist.cjs --test tests/research-candle-retention.test.js tests/cloud-startup-cpu-profiler.test.js tests/research-candle-store.test.js tests/research-candle-backfill.test.js`.
- Red on old code: check out the parent of 6d88cef1 for `packages/storage/src/researchCandleStore.ts` only and run the retention test; the timing test must fail.
- Host evidence: read-only `paper-host-diagnose.yml` runs listed above (`health_only=true`). Never restart or release the host.
- Registry: `node scripts/nexus.js registry validate`; to record a result add `independentVerification: PASSED` (or FAILED), `verifiedBy`, `verificationRef` to the case, run `node scripts/export-improvement-cases.js`, and open a PR with a work order.

## Safety

PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY. Nothing here merges, approves or releases anything.

## Author assessment of the remaining items (2026-12-19), for the verifier to challenge

- Release backup stalls (76 of 2026-12-18). Cause by timing and measurement: all 76 lie inside the backup job (22:57:25 to 23:11:43 UTC, run 50405957756); 71 of 77 measured stalls were I/O waits (the stall time mostly equals the kernel I/O wait) with 160 to 313 ms of process CPU; longest 3.2 s, far below the 30 s PAPER writer lease. The backup already runs capped (systemd IOReadBandwidthMax and IOWriteBandwidthMax of 16 MiB/s on the single backing disk), at nice 19, with the controller maintenance window. Outside release windows the new process had 1 stall in 75 minutes. Option NOT applied: lower the cap (for example 8 MiB/s, range 1 to 64 allowed), which would roughly double the backup (about 14 to about 29 minutes, inside the 60-minute maintenance window and the 180-minute step timeout) but changes the root-owned helper, so the owner must install the reviewed helper before the next release or the release is refused. The effect on stall size is not measured; it needs one release as an experiment. Owner decision.
- Backfill read and verification load after restart (CPU 26 to 38 s per minute around minutes 6 to 8, no stall over 1 s). No measured effect on trading accuracy or responsiveness (runMode COLLECT_ONLY, no order path, 1 stall in 75 minutes), so it is not optimised now. Revisit if the PAPER order path is switched on or the stall count rises. The mechanism is known: a restart re-walks the 45-day window page by page because stored candles written by the live collector have no source receipt until the backfill re-records them.
- Data integrity WARN is deliberate (a test pins that any missing minute warns, with the split into explained and unexplained shown only as numbers); it is not changed here. Today 858 of 858 missing minutes have an exchange absence record and 0 do not.
- The mobile app has no path that reads these runtime fields, so showing data quality in the app needs new client plumbing and is a separate design decision.
