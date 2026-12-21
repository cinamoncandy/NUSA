# Handoff — Alpha Lab AI judgment time-boundary follow-up

## Scope

- Work order: `WO-RESEARCH-20261130-CODEX-MARKET-STATE-AND-DATA-AUDIT`, M3.
- Existing PR #3464 is open and Draft at head `88c806df7095e2198cae21f9a4f4180ea0e53765`.
- Local implementation commit: `47935cf0a9ee5c38eb11224b158e6012847df745`; evidence commit: `02e33eb0e6579ae01588092ddb1bd22416ee7e48` on `codex/wo-research-20261130-market-state-m3`.
- This is a local candidate only; it was not pushed and the PR head has not changed.

## Corrections

The registry now replaces the caller's `observedAt` with its recorded timestamp and refuses to append a judgment on or after the registered `firstEvaluableDate`. Replay applies the same date boundary. Judgment identity excludes the registry timestamp and binds hypothesis, model/version, prompt version, and input hash; the content digest also excludes the registry timestamp. An identical retry at another registry time remains a duplicate, while changed judgment content remains an identity conflict.

## Validation

- Baseline reproduction: archived the pre-fix `origin/codex/wo-research-20261130-market-state-m3` source at `88c806df7095e2198cae21f9a4f4180ea0e53765` into a disposable `/dev/shm` directory and ran the updated synthetic regression file against that source. Four regressions failed as expected: timestamp-sensitive duplicate retry, caller timestamp not replaced by registry time, append allowed on/after `firstEvaluableDate`, and replay accepted a hash-consistent post-start AI judgment. No repository files were changed by the reproduction.
- `node tests/alpha-lab-ai-research-record.test.js`: 10/10 passed.
- `node tests/alpha-lab-ai-research-record-boundary.test.js`: 1/1 passed.
- `node tests/alpha-lab-registry.test.js`: 39/39 passed.
- Re-run on 2026-12-21: the three focused suites again passed 50/50.
- `git diff --check`: passed.
- AIPOS state insertion succeeded using the already-installed repository-pinned `js-yaml` via `NODE_PATH`; no dependency was installed. Strict AIPOS YAML validation also passed with that same `NODE_PATH`.
- Synthetic fixtures only. No market data, blind-window data, model call, network call, production registry/checkpoint, or remote ref was accessed or changed.

## Blockers and next action

- Central WIP/Lease transition remains `PENDING_AUDIT_RELEASE`; no remote branch update is authorized yet. The local AIPOS state record has now been inserted; the earlier missing-module issue is resolved without installing anything.
- After official transition and AIPOS state recording, continue through the existing PR #3464 path, run exact-head CI, and obtain fresh non-author review. Keep Draft until those gates pass.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY / FAIL_CLOSED`.
