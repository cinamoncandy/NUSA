# Alpha Lab E1 registry integrity handoff — 2026-12-04

## Why this order exists

The owner-supplied review of E4 PR #3358 found that the shared E1 reader can treat a missing canonical registry as an empty ledger. That can erase the observable annual alpha spend after file loss. It also found that E4's `lstatSync()` followed by `readRegistry()` can race with deletion because the reader maps `ENOENT` to an empty state.

The synthetic terminal/retired-alpha and row-digest/chain-link tests passed 11/11 on E4 code/test commit `52d6badc7d2509bf1339507a8fefb9ef0df1c44f`. Current PR #3358 head is `31c23ec30009e3988370cac04da6f58b1ee032bc`; its exact-head CI is 6/6 PASS (CI 15523, Actual PAPER 11163, Broker 9527, Capability 9527, Activation 9536, Transport 9530). Fresh independent review remains pending. These tests do not resolve the E1 missing-registry P1 or the E4 single-open P2.

## Proposed next step

`WO-RESEARCH-20261204-ALPHA-LAB-REGISTRY-INTEGRITY` proposes a strict reader and a Git-reviewed checkpoint for the full registry bytes, row count/sequence and tail row hash. The checkpoint is stored separately from the event chain, so a truncated or replaced registry cannot appear fresh. The reader must open once with `O_NOFOLLOW`, inspect and read the same descriptor, and reject `ENOENT`; no `lstat`-then-reopen sequence is allowed.

The owner accepted the work order on 2026-12-04 KST and then explicitly directed Codex to implement the strict E1 reader in a separate Draft PR. The implementation scope also includes the E3 reader, the E5 publisher's paired-checkpoint input, synthetic fixtures, and tests that previously read the canonical registry. This does not authorize production checkpoint initialization, registry changes on main, hypothesis registration, or experiments. A self-consistent local/unmerged pair remains advisory only; only the owner-reviewed merged pair may support authoritative registration or budget decisions.

Implementation branch `codex/alpha-lab-registry-integrity-20261204` was claimed from the accepted work-order head `8a50cbc96db5995c8abd3898130bbbda4c895f08` (main at start: `f88470ea68e68b36d9932fd7f40b9aad168882b8`). The E3 extension is required because `cross-section.js` passes temporary registry paths to E1 and its fixtures have no checkpoint; the E5 publisher also passes temporary registry paths to the v2 exporter and now must pass the paired checkpoint explicitly. The strict contract cannot retain an unanchored compatibility path. The CI test extension replaces direct canonical-registry reads with synthetic fixtures. All checkpoint pairs in this implementation and tests are synthetic temporary files.

## Data and recovery boundary

The tracked path and byte/line counts for `research/alpha-lab/registry/events.jsonl` were inspected in the earlier specification task; its row contents were not printed or parsed, were not used as a fixture, and the file was not modified. In this implementation session the sparse checkout excludes `research/`, and no production registry or anchor content has been accessed. No production anchor has been initialized. Implementation and review fixtures must use temporary synthetic files only. The first production checkpoint, if approved, requires a separate owner-authorized PR after an explicit audit of the actual registry. A mismatch must stop and preserve both files for owner review; never reset or recompute the anchor automatically.

A Git checkpoint detects divergence from its last owner-reviewed state. It cannot restore missing rows, prove a result producer, or prevent a fully coordinated owner-approved rewrite. The reader verifies consistency, not approval provenance; local or unmerged results are advisory only. Those limits must remain explicit.

## Blocks

- Keep PR #3358 Draft until its current exact-head CI and independent review complete, then update its E4 reader call to use the strict anchored API and re-review that new head.
- Implementation PR [#3447](https://github.com/cinamoncandy/NUSA/pull/3447) is OPEN and Draft, base `f88470ea68e68b36d9932fd7f40b9aad168882b8`. Code commit is `9d810b05d4d6ea8c0ae89290e05b222c8297e37c`; first PR-reference sync is `4d95fc5c58aaf0ba5635cf4f8251145af8ca4b1c`. GitHub reported the PR mergeable after its initial computation. CI was running on the 4d95fc5c head when checked. This AIPOS update will advance the head again, so query GitHub for the new head and its exact-head CI after pushing. Independent review remains pending. Do not initialize the production anchor, register hypotheses, append results, or run comparison experiments until implementation and checkpoint gates pass.
- Do not register new hypotheses, append results, or run the algorithm-comparison experiment under WO `WO-RESEARCH-20261203-ALPHA-LAB-ALGORITHM-COMPARISON` until the E1 checkpoint work is accepted, implemented, independently verified, and the production checkpoint is separately established.
- PAPER_ONLY / `liveAuthority=NONE` / `productionMutationAllowed=false` / `aiAuthority=ZERO_AUTHORITY` remain unchanged.

## Implementation verification — 2026-12-04

- E1/E3/E5 v1 focused synthetic tests: 89/89 pass (`alpha-lab-registry`, `alpha-lab-cross-section`, `alpha-lab-status-export`, `alpha-lab-cohort1-registration`). These include missing files, checkpoint mismatch, symlink/non-regular/oversized/UTF-8 refusal, one-descriptor behavior, fault injection, and three guard-removal mutations.
- Synthetic v2 contract tests: 10/10 pass after a targeted TypeScript compile. A synthetic v2 CLI check confirms a missing paired checkpoint returns `REGISTRY_CHECKPOINT_FILE_MISSING` before reading the universe path. E5 checkpoint forwarding test: 1/1 pass. Modified JavaScript syntax checks pass.
- Runtime, repository-portability, platform-independent-test, Android-contract, AIPOS YAML, work-order provenance, AIPOS drift, and Git diff checks pass. `pnpm run preflight` attempted to install the 911-package workspace and stopped with `ENOSPC` before the script ran. The exact preflight script sequence passed through `npm run preflight` with `NODE_PATH` pointed at the temporary validation dependency directory, and each component had also passed individually.
- The full `alpha-lab-status-export-v2` and `alpha-lab-status-publisher` suites were not run because their existing fixture setup reads pinned cohort/universe and hypothesis files. Exact-head CI and independent review are not yet available. No production registry/checkpoint or market price/feed data was opened or changed.
