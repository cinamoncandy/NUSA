# Claude temporary-main handoff for Codex return, 2026-12-17

Work order: `WO-OPS-20261217-HANDOFF-CODEX-RETURN`  
Base main: `bc0d1ff1f395484b8827bc9d8baaf9be2fe7693a` (CI green after merge)  
Host release running: `30f189eb437a0af20e7857d57aaf00bf45435093` (owner release 2026-12-16 23:18 KST)

Claude acted as temporary main while Codex credits were exhausted. This does not change MAIN and SUB areas. Nothing below was independently validated: every PR was authored by Claude and merged through the normal Audit and Release path, which is not an independent code review.

## What changed (merged, with the reason)

| PR | Change |
|---|---|
| 3585, 3587, 3590, 3591 | Event-loop work: receipt proof every 20 pages; work labels for gap-fill window read, absence list, edge and page reads; microstructure trim every 100 writes (OBSERVATION_WRITE about 22 times lower). Host release 30f189eb carries these. |
| 3593, 3596, 3598 | NEXUS run record: sealed checkpoint, resume gate (HEAD, branch, scope content, age, lease view), idempotent steps, handoff packet that embeds the record, `accept` that never overwrites a newer or diverged copy, mock cross-checkout handoff test. |
| 3599, 3600, 3601, 3602, 3603 | NEXUS Budget Controller, Context Compiler, Adaptive Loop guard, Memory and Skill Registry (`.aipos/nexus/registry.yaml`), Dreaming (unverified candidates only). |
| 3604, 3605, 3606 | NEXUS entry point and shared sealing; `flow start/step/report` with guards sealed into the record (deleting a guard file is refused); advisory `release-need`. |
| 3592, 3595, 3597 | NEXUS inventory, release SOURCE_SHA check, 9-PR delivery baseline. |
| 3594 | vite 7.3.7 to 7.3.8 (advisory 1253287, dev tool only). |

Map and rules: `docs/NEXUS.md`. Measurements so far: `.aipos/nexus/measurements.jsonl` (2 lines, both small; not yet evidence of productivity gain).

## Verification state

- Tests and CI: green on every merged head; NEXUS tests 76 pass locally.
- **Not done, waiting for Codex:** independent review of all PRs above; a real Claude to Codex handoff and the reverse (only a mock with two real clones and separate processes exists); exact-head re-validation after any finding.
- Token numbers in NEXUS are estimates (characters / 4). The context reduction (about 47 to 55 percent) is an estimate, not a measured token saving.

## Do not redo (already settled)

- Android and Windows release failures on 2026-12-17 were transient (NDK download archive error, stale main); latest runs succeed.
- `listAbsence` is not a bottleneck (`RESEARCH_ABSENCE_LIST` max 30 ms); PR 3545 was closed because main already has the five-kind slot contract (`classifyCandleSlots`).
- NEAR gap fill shows PARTIAL mostly because 730 of 745 missing minutes are exchange-confirmed no-trade; only 15 are fillable. Not a defect.
- Remaining event-loop stalls (about 50 per hour, max 15 s) are not a slow query (average read about 2.5 ms); labels cannot narrow them further. Re-check after a long uptime only.
- `closedLearningLoop` is still absent in the learning readout; the read-only projection fix has a Codex work order and was not done here.

## Blockers that are not Claude's to clear

- **Alpha Lab recorders fail every scheduled run since 2026-12-08 (owner decision 2026-12-17: leave as is until Codex returns).** First failure, run 48047537208: `COHORT1_FAILED ENOENT ... docs/research-ledger/s2-s4-holdout-release.json`. The file is required by `scripts/alpha-lab/cohort1.js`, is not in the repository, and no commit ever added it. Since then the continuity check ("previous scheduled run is missing or failed") blocks each run by design. Not known: whether the file existed before 12-08 and was removed, or the code started requiring it. It is a protected-holdout release record: do not create it, relax the continuity check or change the code to skip it without the research owner. Last success was 2026-12-07; recordings after that are likely missing. The cross-section recorder (`research-cross-section.yml`) fails on the same continuity check.

- WIP/Lease state is unreadable (`ENCRYPTED_PAYLOAD_INVALID`); recovery (PRs 3565 and 3580) is Codex's and the owner applies it.
- Deployment Convergence Receipt fails on every main merge until the owner runs a host release of the exact main SHA, and Cloudflare retirement conditions need the owner. `node scripts/nexus.js release-need --host 30f189eb437a0af20e7857d57aaf00bf45435093` says whether a release changes behaviour: since 30f189eb the answer is DEPENDENCY_REVIEW (only the vite dev pin and non-host files), so a release now would only move the SHA.
- Real research data collection (3574, 3564) needs a separate owner approval.

## Next safe actions for the returning agent

1. Read `docs/NEXUS.md`, then review the NEXUS PRs as the non-author, starting with 3593 and 3598 (resume gate and accept), then 3605 (guards).
2. Run one real handoff: Claude `node scripts/nexus.js run handoff ...`, commit the packet, Codex `accept` then `verify`; then the reverse. Record the result in the registry as VERIFIED only with that evidence.
3. Re-run `node scripts/nexus.js metrics --prs ...` on later PRs and compare with `docs/NEXUS_BASELINE_2026-12-17.md` (n = 9, a starting point only).

Safety is unchanged: PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY. No self-approval was claimed.
