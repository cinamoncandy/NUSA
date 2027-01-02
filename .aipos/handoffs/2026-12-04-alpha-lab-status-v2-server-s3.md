# Alpha Lab status v2 server route (S3)

## Current status as of 2026-12-05

- PR #3449 is CLOSED/MERGED: final head 4f08de6752404c6aab35763fd924ae7431487222, merge commit f427a1196432ddbc48201ec5a4d26c359d620964, merged 2026-12-04T10:09:46Z.
- Final PR-head workflows passed 6/6: CI 47264465416, Actual PAPER 47264465451, Broker 47264465383, Capability 47264465697, Activation 47264465393, Transport 47264465384. Merge-commit checks passed 5/5: CI 47313297660, Actual PAPER 47313297406, Android Stable Release Trigger 47313297652, Event Bridge 47313297560, Sandbox Guard 47313297414.
- GitHub lists zero formal review submissions. The owner-supplied ACCEPT report is advisory; reviewer identity is not established by GitHub metadata.
- NUSA_ALPHA_LAB_STATUS_V2_SOURCE_ENABLED remains unset. No host deployment, raw-source request, or allow-list change is authorized by this merge. The owner must confirm the exact production host/allow-list and use a separate reviewed release procedure. Physical phone acceptance remains pending.

The sections below preserve implementation history; references to the follow-up PR as OPEN/Draft are historical.

Work order: `WO-OPS-20261202-ALPHA-LAB-STATUS-V2-SERVE-AND-PHONE`.
Original S3 PR #3448 merged at `2b6a304b9186d29c53c001510019c7eac4e756ff` before fresh-review repairs were applied.
Follow-up branch: `fix/alpha-lab-status-v2-review-findings`.
Follow-up base: `2b6a304b9186d29c53c001510019c7eac4e756ff`.
Follow-up PR: [#3449](https://github.com/cinamoncandy/NUSA/pull/3449), OPEN/Draft.
Remote PR head before the previous push: `4628f366b9a93c2ad153a8fb6901609b351486d3`.
Code/test commit `02292ec5b7b35bfb1de43951aa8768af663660531` and AIPOS commit `cc21749a7f7f6f9abad59bbf68df499b09a4d001` were pushed to the existing Draft branch. The exact PR head at the last GitHub check was `cc21749a7f7f6f9abad59bbf68df499b09a4d001`; this further AIPOS-only update creates a successor, so re-read the live PR before the next action.
Prior reviewed PR head: `07f9d084ccd9a448af95fe36750047f23bfe5bb4` (ACCEPT WITH P2; its CI is historical for the new changes).
Latest source/test commit: `02292ec5b7b35bfb1de43951aa8768af663660531` (adds monotonic refresh timing, distinct-snapshot generation-race coverage, and the backward-wall-clock regression).

## Change

`GET /api/alpha-lab/status` continues to return v1 when `schema` is absent. Exactly one `schema=2` selects the separate v2 contract; unsupported or repeated `schema` parameters return 400 after the same GET/authentication checks. The v2 body is validated by `validateAlphaLabStatusSnapshotV2`; source or validation failures return only `503 {"error":"ALPHA_LAB_STATUS_UNAVAILABLE"}`.

The read-only source cache is pinned to the public `alpha-lab-status` branch and requests only its two publisher files. It checks canonical JSON, the publication schema, exact snapshot SHA-256, and published time; each response is bounded and times out. A refresh can begin at most once per five-minute interval, including direct and timer calls and failed cold starts; interval timing uses a monotonic clock, while publication age and dates use UTC wall time. Disabling the source closes the timer, aborts outstanding requests, and invalidates their generation so a late response cannot be returned or cached after a disable/re-enable cycle. An older refresh cannot clear the in-flight handle for a newer refresh. A snapshot older than 36 hours is transformed to `recording.status=UNKNOWN`, published returns become `WITHHELD/RECORDING_STALE`, and review is removed. The host's outbound read remains disabled unless `NUSA_ALPHA_LAB_STATUS_V2_SOURCE_ENABLED=true`; no host setting or network allow-list was changed.

No market source, prices, registry, schedule, review ledger, recorder, publisher, workflow, deployment, host, phone, order path, permission, limit, capital, or authority setting was changed. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

## Latest review findings and repair

The read-only review of PR head `07f9d084` found three P2s and one AIPOS P3. The local code/test commit `44fa08a9` addresses them. A subsequent read-only review of `c18fd596` found no P0/P1/P2 and called out two P3s: a non-distinguishable cache-race test and wall-clock refresh timing. That review also noted that AIPOS still said exact-head CI was pending after the c18 head had passed. The current source/test commit and state reconciliation address those follow-ups:

- Retry throttling now lives inside `refresh()`, so callers cannot bypass it by entering through the timer or calling refresh directly.
- Runtime disable closes the production singleton before refusal. `close()` clears the interval, aborts tracked requests, and increments a generation; `load()` checks that generation after awaiting. Late responses cannot be returned or committed, even if the source is re-enabled first.
- The timer test toggles the predicate and advances the interval without calling `load()` while disabled. It also verifies a later enabled `load()` can start a new timer.
- AIPOS records now identify the actual follow-up branch and the four changed files.
- The prior cache-race test used identical data for both generations. The new regression gives each generation a different synthetic return and verifies that a late old response cannot overwrite the newer cache.
- The refresh interval now uses `performance.now()` through an injectable monotonic clock. Publication timestamps and stale-age checks continue to use the wall clock.
- A separate backward wall-clock jump test now proves the five-minute refresh gate still opens exactly at the monotonic interval boundary. A temporary mutation that replaced monotonic reads with wall-clock reads failed this regression test; the source was restored.

## Latest review report

The owner supplied a fresh read-only non-author review of exact PR head `4628f366b9a93c2ad153a8fb6901609b351486d3`. It reported **ACCEPT WITH P3** (0 P0, 0 P1, 0 P2): the refresh lifecycle, generation invalidation, distinct-snapshot race coverage, and existing validation guards were accepted. The report directly confirmed exact-head CI 6/6. It did not independently execute tests, mutations, or typecheck.

- P3 AIPOS freshness: this handoff/state reconciliation records the reviewed head, its CI runs, review result, and the separate local test candidate.
- P3 backward wall-clock case: addressed in code/test commit `02292ec5`; the focused regression test passed, and a wall-clock timing mutant was detected.
- The PR remains Draft. The backward-clock test and first AIPOS reconciliation were pushed; exact-head checks for `cc21749a` passed 6/6. This further AIPOS-only update changes the branch head, so verify the resulting exact head/checks and obtain a fresh review of that head.

## Validation

- Node 24 focused server/source tests: 28/28 pass using `--experimental-strip-types` and the existing temporary extension resolver. This includes both forward and backward wall-clock-jump cases.
- Mutation checks: all five expected regressions were detected when locally removing the retry gate, timer close, load-generation guard, in-flight identity guard, and production-entry close. Mutations were restored; the worktree has no mutation residue.
- Two additional temporary-copy mutations were detected: using wall time for the interval failed the forward-clock-jump test; removing the generation cache guard failed the distinct-snapshot race test. No repository file was mutated for these checks.
- The backward-clock test's wall-time mutation was also detected locally (the expected exact-boundary refresh returned false); the source was restored.
- Focused TypeScript check of the changed source, tests, handler, and v2 contract: pass with the existing temporary TypeScript 5.9.3 and Node 24 types under `/tmp/nusa-ts-tools`.
- Repository `pnpm run typecheck`: pass for cloud/server and mobile projects.
- With task-local `XDG_DATA_HOME=/tmp/nusa-pnpm-data`, `pnpm run preflight` passed: runtime, repository portability, platform-independent tests, Android release contract, and strict AIPOS YAML (895 files). Dependencies came from the existing lockfile; no lockfile change was made.
- `git diff --check`: pass.
- PR HEAD `cc21749a7f7f6f9abad59bbf68df499b09a4d001` had exact-head GitHub checks 6/6 pass: CI `47263010236`, Actual PAPER `47263010426`, Broker `47263010354`, Capability `47263010285`, Activation `47263010626`, Transport `47263010284`. This SHA includes code/test commit `02292ec5` plus the first AIPOS reconciliation commit. The further AIPOS-only update in this commit creates a successor head that must be checked live.
- Previous reviewed PR HEAD `4628f366b9a93c2ad153a8fb6901609b351486d3` had 6/6 checks and the owner-supplied ACCEPT WITH P3 report; that review is not acceptance of a successor head.
- The earlier code HEAD `c18fd59659a33b3196b437f1c6ddfc8fc161cd52` also had 6/6, but that evidence is historical and does not validate later commits.
- No real outbound source request, host test, workflow dispatch, CI artifact read, or deployment was performed.

## Current gate and remaining

The v2 source flag remains unset; no raw-host request is made by default. The last verified remote PR head was `cc21749a`, with 6/6 exact-head checks. This handoff/state update adds only AIPOS metadata and therefore creates a successor head; read the live GitHub head and checks before further action. A fresh non-author review must cover that exact head before any Ready transition. Merge remains through the established bot path only. Host allow-list confirmation, production deployment, and the separate S4 phone rollout remain outside this task.
