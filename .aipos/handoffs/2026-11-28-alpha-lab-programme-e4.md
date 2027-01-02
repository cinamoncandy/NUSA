# AIPOS handoff — Alpha Lab E4 programme ledger (2026-11-28)

## Current status (reconciled 2026-12-05)

- PR #3358 is CLOSED/MERGED: final head 0e6c4bee88e9846c30e0860894876a47906cc20a, merge commit 30bf63765c1140aa9b916916e77e507a9b884542, merged 2026-12-04T12:53:42Z.
- Exact-head checks passed 6/6 (CI 47335945448, Actual PAPER 47335945543, Broker 47335945595, Capability 47335945676, Activation 47335945714, Transport 47335945718). Merge-commit checks passed 5/5 (CI 47338509130, Actual PAPER 47338509219, Android Stable Release Trigger 47338509182, Event Bridge 47338509257, Sandbox Guard 47338509181).
- GitHub lists zero formal review submissions. The owner-supplied ACCEPT WITH P3 report is advisory; its reviewer identity is not established by GitHub metadata.
- E4 remains a read-only precheck, not registration admission. The production registry/checkpoint remains unopened and uninitialized; registration and comparison wait for a separate owner-authorized audited checkpoint procedure.

## Historical status (snapshot from 2026-12-04)

- At the 2026-12-04 historical snapshot, PR #3358 was OPEN / Draft and used base main ec1ead9762a9191730cfeda79c38f5ba92691455; it later merged as recorded in the current-status section above.
- E1's strict anchored `readRegistry(registryPath, checkpointPath)` is merged on main in PR #3447. E4 no longer performs `lstatSync()` before reading: it delegates registry and checkpoint opens, no-follow checks, chain replay, and digest/sequence/tail verification to that reader. The canonical registry binds to E1's default checkpoint; an explicit synthetic registry path uses its sibling `anchor.json`, unless an explicit checkpoint path is supplied.
- E4 now fails closed for a missing registry, missing checkpoint, and a registry/checkpoint digest mismatch. Three synthetic regressions cover missing checkpoint, digest mismatch, and replacing the registry path with a symlink at open. All fixtures are under temporary directories.
- In an isolated temporary copy containing only the merged E1 reader plus E4 code and synthetic fixtures, Node v24.22.3 passed `node --check scripts/alpha-lab/programme.js` and the E4 suite (15 tests: 14 pass, one unsupported-platform-only test skipped on Linux). A temporary compatibility simulation with `O_NOFOLLOW` unavailable passed the fail-closed/no-file-change case (2 pass, 13 platform-specific skips); this is a simulation, not a Windows runner. The first exact-head GitHub CI run exposed that the Windows shards attempted Linux-only strict-reader tests and failed with `REGISTRY_NOFOLLOW_UNAVAILABLE`; this patch now skips those operations where E1 explicitly cannot support them and tests fail-closed behavior there. The corrected code/test commit `e2b6f766262c9b08365b22973f9251c4aa105062` has exact-head GitHub CI 13/13 required checks successful, with the two optional causal checks skipped. This AIPOS refresh advances the branch again, so the resulting PR head still needs a fresh live exact-head check. Full-repository preflight was not run because this workspace has no NUSA checkout. No production registry/checkpoint contents or actual hypotheses, outcomes, market data, or order-book data were opened or used; no registry file was modified.
- The E4 report remains advisory and read-only; E1 registration is the atomic alpha admission boundary. The separate production checkpoint remains owner-authorized work and was not initialized or inspected. The note about stale #3447 status describes only the 2026-12-04 snapshot; the current registry-integrity state above records #3447 as merged.
- At the 2026-12-04 snapshot, no review or approval was submitted and the code PR was to remain Draft pending a non-author review of that head. This was superseded by the later merge; the current GitHub review count is recorded in the status section above.

**Historical next step at the 2026-12-04 snapshot:** verify exact-head CI and obtain non-author review. This was superseded by the merge recorded above. Never use a report as alpha admission or initialize/inspect the production checkpoint from this E4 PR.

## Historical implementation log

The entries below are dated snapshots from the original implementation and are not current GitHub status.

## Historical work snapshot

- Parent work order: `WO-RESEARCH-20261128-CODEX-ALPHA-LAB-ENGINE`, subtask E4.
- Branch: `codex/alpha-lab-programme-ledger-20261128`.
- Base branch: E1 `codex/alpha-lab-registry-20261128` at `4b6588a7041c9afa0fc4bc7ca856e3d58475db57` (included through a merge commit).
- Draft pull request: [#3358](https://github.com/cinamoncandy/NUSA/pull/3358), current implementation commit `605b512924b4dadab83920dd55ce736e0c865d2c` before this AIPOS update.
- The PR targets the E1 branch because E4 imports the E1 reader. The repository pull-request CI trigger is main-base-only, so full CI is dispatched manually for this stack. Dispatch `46138946104` passed on exact head `b4f6ecdc0825bd08eb1b4d4984f1147a3205cff3`: validation, test, aggregate coverage, all four core shards, and UI/E2E passed; optional causal jobs skipped. The final live PR checks must be matched to the final PR head; this handoff does not duplicate mutable check state.

## Implementation

- `scripts/alpha-lab/programme.js` imports E1's `readRegistry()` so every report/check validates the canonical event chain and state transitions.
- `research/alpha-lab/programme.json` sets the documented assumed `annualAlpha` to `0.05`; the owner can change the config value without editing code.
- `report` groups registered hypotheses by registration calendar year and reports test count, alpha spent, remaining alpha, open look IDs/dates, config hash, and registry head hash. Alpha arithmetic is accumulated and compared as exact canonical decimal values; exact text fields preserve that arithmetic for audit.
- `check <hypothesis.json>` derives the current UTC registration year, validates the candidate against the E1 schema, and returns a distinct nonzero exit code when its alpha contribution would exceed that year's budget. It never writes registry rows.
- Six tests use only temporary synthetic hypotheses and registries. The precheck year is derived from an injected UTC clock in the test; a caller-provided `registrationYear` has no effect. They verify yearly accounting, open-look reporting, exact-budget pass, ordinary and floating-point-boundary over-budget refusal, no registry mutation, and fail-closed invalid registry/config behavior. Focused tests and `node --check` pass locally.
- `XDG_DATA_HOME=/workspace/.local/share pnpm run preflight` passes after the arithmetic fix; AIPOS YAML (842 files), work-order index, AIPOS drift, and `git diff --check` pass. `pnpm run aipos:truth` generated local untracked `.aipos/CURRENT_TRUTH.md` as required; it is not included in the PR.
- The review follow-up commit `6aa8414799a98f819dccd662b5b8d1989a419291` removes the caller-selected registration year. Focused tests (6/6), scoped lint, repository preflight, AIPOS validation, and diff checks pass locally; exact-head CI for this updated branch is pending.

## Limits

The work order requires the E4 ledger to be read-only. Therefore `check` is a precheck, not an enforced registry gate: E1 `register` remains directly callable, and check-then-register is not an atomic reservation. This must be integrated at the E1 admission boundary before annual enforcement is claimed; that change is outside E4's allowed paths and needs design-owner approval. `annualAlpha` is a global current policy value, so editing it re-evaluates all years; the config hash identifies the policy used but no per-year policy history is stored. No real hypothesis was registered.

## Next action

Keep Draft and disclose the remaining design boundary. The current PR head needs exact-head CI; annual budget enforcement requires an approved E1 admission-boundary change. No merge or release action.

## E1 duplicate-check compatibility — 2026-11-29

E1 Draft PR #3355 head `3e16c5d8e1e5dcc18fe51c251eaaf48a71d2fe02` rejects registrations with identical signal, universe and hold. A temporary synthetic merge of that E1 head into E4 reproduced two failing budget-ledger tests because their supposedly separate hypotheses used the same signal. Their synthetic fixtures now declare distinct momentum lookbacks. Ledger code, budget, and assertions are unchanged. The focused six tests pass both against E4's existing registry reader and against the synthetic merged tree; no real registry or market data was read. E1 remains under independent review, and its branch was not merged into this branch.

Local syntax, scoped ESLint, AIPOS YAML/index validation, and `git diff --check` pass. `pnpm run preflight` could not start because its dependency check refuses E4's pre-existing node_modules symlink pointing into the E1 worktree (`ERR_PNPM_UNSAFE_MODULES_DIR`). `npm run preflight` ran the identical package.json script and all its checks passed. Exact-head GitHub CI and non-author review remain pending. Budget admission is still a read-only precheck and not an atomic registration gate.

## K-count reporting follow-up — 2026-11-29

- A synthetic registry with two hypotheses contributing K=4 and K=3 reproduced an undercount: `testsRegistered` previously reported 2 rather than 7. Both the annual report and budget precheck now sum the registered `kContribution` values as `testsRegistered` and expose the separate number of registry entries as `hypothesesRegistered`. Counts outside JavaScript's safe integer range fail closed. This changes report JSON and its hash; it does not change alpha spending, budget decisions or registry contents.
- Eight focused tests pass with both the branch's reader and the latest E1 reader `bc822cdee7bfb385fe3b77084160ead133f1b51f` in an isolated synthetic compatibility run. Syntax, scoped ESLint, the `npm run preflight` equivalent, work-order index and diff checks pass. No real registry or market data was accessed. New exact-head CI and non-author review are still required; registration remains a non-atomic precheck.
