# Claude temporary-main handoff for the returning Codex, 2026-12-18 (supersedes 2026-12-17-main-handoff.md)

Work order: `WO-OPS-20261218-CODEX-RETURN-HANDOFF`  
Base main at writing: `9c074cb47861` (read `git rev-parse origin/main`; CI green after every merge listed here)  
Host release running: `03c55c6310502c5148e3db95d68b8f9093737190` (owner release 2026-12-18 10:56 KST, `runMode=COLLECT_ONLY`)

Codex credits are back. Claude acted as temporary main; that does not change MAIN and SUB areas. **Nothing below was independently validated.** Every PR was written by Claude and merged through the normal Audit and Release path, which is not an independent code review. The real Claude to Codex handoff and the reverse are still to be done; only a mock (two real clones, separate processes) exists.

## What to do first

1. `git fetch origin main` and read `docs/NEXUS.md`.
2. Take over the run record: `node scripts/nexus.js run accept --packet .aipos/runs/codex-return-review.handoff.json`, then `node scripts/nexus.js flow rebase --run codex-return-review --reason "accepted handoff packet from claude"` (the packet commit moved HEAD past the recorded one; the rebase is recorded in the run). Check with `node scripts/nexus.js run status --run codex-return-review`.
3. Independently review the PRs below in the order of the five steps in the run (`review-runtime-health`, `review-storage-manifest`, `review-nexus-tooling`, `review-app-case`, `confirm-measurements`), then `reverse-handoff` (hand a packet back to Claude and let Claude accept it). Record each finding in the PR with file and line, as AGENTS.md requires. A finding that is a real defect becomes a fix plus a regression test and an exact-head re-validation.
4. A reviewed case is promoted only by editing its `cycle.independentVerification` to `PASSED` with `verifiedBy` and `verificationRef` in `.aipos/nexus/registry.yaml`, then `node scripts/export-improvement-cases.js`. The validator rejects PASSED without a named non-author verifier.

## What changed (all merged, with merge commit)

### Server runtime and storage code (review first: these change what the host runs)

| PR | Merge | Title |
|---|---|---|
| 3585 | `eceb2ae5` | perf(cloud): candle backfill receipt proof every 20 pages (about 600 s per boot) |
| 3587 | `a593930d` | ops(cloud): label gap-fill window read and absence list (measurement only) |
| 3590 | `b9ab119b` | perf(storage): microstructure row cap every 100 writes (OBSERVATION_WRITE about |
| 3591 | `30f189eb` | ops(cloud): split remaining store reads by call site (measurement only) |
| 3610 | `9a234979` | Event loop: label the manifest derive step, receipt list and receipt verify |
| 3611 | `58e42b77` | Event loop: label the manifest base slice read and the bar read apart from the g |
| 3612 | `01c3322a` | Observation: GC pauses and heap size in /health (to explain the 89 percent UNATT |
| 3614 | `641be049` | Event loop: label the remaining manifest build read sites (validate read, series |
| 3615 | `d40a3890` | Event loop: find the latest dataset manifest without loading and hashing every s |
| 3619 | `03c55c63` | Health: say why the closedLearningLoop section is absent (closedLearningLoopStat |

### Read-only host diagnosis workflow

| PR | Merge | Title |
|---|---|---|
| 3616 | `2c3c5c7a` | Diagnose: summarise the event-loop stall events of the last 90 minutes (read-onl |

### App (mobile) code

| PR | Merge | Title |
|---|---|---|
| 3617 | `800b90da` | Learning: improvement CASE kind in the registry and a 개선 사례 panel on the 학습 scre |

### NEXUS tooling (scripts, tests, no host effect)

| PR | Merge | Title |
|---|---|---|
| 3593 | `5c15bd63` | feat(nexus): P0 step checkpoint and safe resume (model independent run record) |
| 3596 | `3c595b1b` | NEXUS P0: handoff packet carries the sealed record; safe accept for the receiver |
| 3598 | `d35df7a0` | NEXUS P0: harden resume gate; mock cross-checkout handoff test (mock only) |
| 3599 | `fe41ab43` | NEXUS P1: Budget Controller (tokens, credits, minutes, retries) |
| 3600 | `5bd10963` | NEXUS P1: Context Compiler (minimal context per work order) |
| 3601 | `188f2be1` | NEXUS P1: Adaptive Execution Loop guard (block no-progress repeats) |
| 3603 | `3e38e204` | NEXUS P2: Dreaming (failure records to unverified candidates) |
| 3604 | `6bb2d1f2` | NEXUS: single entry point, shared sealing module, overview page |
| 3605 | `ded45d51` | NEXUS P0: guarded flow (start, step, report) connecting checkpoint, budget, loop |
| 3606 | `bc0d1ff1` | NEXUS: advisory check - does a host release change what the server runs |
| 3609 | `d7fb9bcc` | NEXUS: recorded rebase for a run whose holder edited its own scope (defect found |
| 3595 | `64231c88` | NEXUS P0: read-only check that a host release run received the intended SOURCE_S |
| 3597 | `2064e3ba` | NEXUS: read-only delivery metrics and the first baseline |

### Records, registry and documents

| PR | Merge | Title |
|---|---|---|
| 3592 | `74e3c052` | docs(aipos): NEXUS step 1 inventory of the existing AIPOS |
| 3594 | `14ca3302` | Pin vite to 7.3.8 (advisory 1253287) so the Security gate passes |
| 3602 | `9bc5b358` | NEXUS P1: Memory and Skill Registry (verified experience, searchable) |
| 3607 | `81281827` | docs(aipos): Claude temporary-main handoff for the returning Codex |
| 3608 | `3a031f6e` | docs(aipos): handoff - why the Alpha Lab recorders fail since 12-08 |
| 3613 | `2d9d0e33` | Registry: record the Ready-event race that stalled PR 3612 and how it was recove |
| 3618 | `4f1f613f` | Case: record the 8.2 hour long-uptime result of the manifest lookup fix |
| 3620 | `9c074cb4` | Registry: absence needs a reason code (closedLearningLoop resolved) |

## Measured results (read-only host diagnose, `/health`)

- **Event-loop stalls** (release d40a3890, 8.2 h, no restart): 106 stalls, 104 within the first 15 minutes after the restart, 2 in the next 7.9 h (about 0.3 per hour; before the fix about 41 per hour on release 30f189eb, 504 stalls in 10.2 h); none in the last 90 minutes; max stall 5.18 s (restart window; before 14.96 s). `RESEARCH_MANIFEST_META_READ` 1.9 s in 8 h, max 15 ms (before: 167.8 s in 25 min, max 18.7 s, 18 reads over 1 s). GC major max pause 63 ms (before 259 ms), heap 31 MB.
- **Cause** (PR 3615): `SqliteResearchDatasetManifestStore.latest()` loaded every stored manifest with `.all()` and hashed rows newest first. Local reproduction at 35 KB per manifest: 84 ms (2,006 rows) and 305 ms (6,006 rows) before, 1 ms after. Behaviour difference to check: a corrupt row of another market or interval no longer fails the lookup (reading it by id still does).
- **closedLearningLoop** absent since 2026-12-12: `closedLearningLoopState` (PR 3619) shows `NOT_STARTED` on the host with `runMode=COLLECT_ONLY`; `closedLearningProductionRuntime.ts` schedules the closed-learning tick only when the order path is on. Intended, not a defect. Turning the PAPER order path on is the owner's decision.
- Data: `data_integrity` WARN with 805 missing candle minutes in 7 days, all 805 with an exchange absence record, 0 without. Order-book coverage 192 of 192 hours.
- Delivery baseline (`docs/NEXUS_BASELINE_2026-12-17.md`, n = 9, a starting point only) and `.aipos/nexus/measurements.jsonl` (10 lines; tokens and credits are `null` because nothing reported them).

## Independent verification still owed (do not mark done on Claude's word)

- All PRs in the tables above. Highest risk first: 3615 (manifest lookup, a read path used by the research build), 3612 and 3619 (health sanitizer fields), 3610 to 3614 (work labels), then the NEXUS resume gate and `accept` (3593, 3596, 3598) and the guards (3599, 3601, 3605).
- The improvement case `case-manifest-latest-full-table-scan` is `independentVerification: PENDING`.
- The mobile 개선 사례 panel (PR 3617) was type-checked and linted only; **device rendering was not verified**.
- Token numbers in NEXUS are estimates (characters / 4).

## Do not redo (settled)

- Android and Windows release failures of 2026-12-17 were transient (NDK archive error, stale main).
- `listAbsence`, the base slice read, the bar read, derive, receipt list and receipt verify were each measured short; only the manifest lookup was slow.
- Local-only test failures on Node 22 (evidence-cli-contract x2, paper-startup-lease-budget-2770 x2) are the Node 22 SQLite experimental warning and API differences; CI on Node 24 passes.
- PR 3545 was closed: main already has the five-kind slot contract (`classifyCandleSlots`).
- Remaining stalls are in the first 15 minutes after a restart (about 100, max 5.2 s, no work label, not GC). Re-check after the next restart before changing anything.
- Two GitHub release-path races were recovered without an empty commit: a Ready event sent before GitHub listed the completed CI run (draft toggle, then Ready), and one release job that failed re-verifying its authorization status (one failed-job rerun). Both are in the registry (`ready-only-after-current-head-ci`).

## Blockers that are not Claude's to clear

- **Alpha Lab recorders** fail every scheduled run since 2026-12-08: `scripts/alpha-lab/cohort1.js` requires `docs/research-ledger/s2-s4-holdout-release.json`, which is not in the repository and never was committed. Owner decision 2026-12-17: leave as is until Codex returns. Do not create the file or relax the continuity check without the research owner. First failure: run 48047537208. The cross-section recorder fails on the same continuity check.
- WIP/Lease state is unreadable (`ENCRYPTED_PAYLOAD_INVALID`); recovery (PRs 3565 and 3580) is Codex's and the owner applies it.
- Deployment Convergence Receipt needs a host release of the exact main SHA each time main moves; `node scripts/nexus.js release-need --host 03c55c6310502c5148e3db95d68b8f9093737190 --to origin/main` says whether a release would change behaviour.
- Owner decisions open: the 17 finance theories list (not in the repository; needed to build the capability map on the existing research memory contracts, no new store), turning the PAPER order path on, real research data collection (3574, 3564).

## Open capability work (no new store, reuse)

The existing structures already cover the typed memory (`researchMemorySemantics.ts`, 7 classes, 4 validity states, 9 attributions, relations), the experiment ledger (`docs/research-ledger/experiments.json`, 14 experiments, 20 families) and the NEXUS registry (CASE kind). The real gap is the map theory to module to test to evidence and a research-result to defect-fix path; it needs the list of 17.

Safety is unchanged: PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY. No self-approval was claimed.
