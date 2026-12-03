# Alpha Lab E1 registry integrity handoff — 2026-12-04

## Why this order exists

The owner-supplied review of E4 PR #3358 found that the shared E1 reader can treat a missing canonical registry as an empty ledger. That can erase the observable annual alpha spend after file loss. It also found that E4's `lstatSync()` followed by `readRegistry()` can race with deletion because the reader maps `ENOENT` to an empty state.

The synthetic terminal/retired-alpha and row-digest/chain-link tests passed 11/11 on E4 code/test commit `52d6badc7d2509bf1339507a8fefb9ef0df1c44f`. Current PR #3358 head is `31c23ec30009e3988370cac04da6f58b1ee032bc`; its exact-head CI is 6/6 PASS (CI 15523, Actual PAPER 11163, Broker 9527, Capability 9527, Activation 9536, Transport 9530). Fresh independent review remains pending. These tests do not resolve the E1 missing-registry P1 or the E4 single-open P2.

## Proposed next step

`WO-RESEARCH-20261204-ALPHA-LAB-REGISTRY-INTEGRITY` proposes a strict reader and a Git-reviewed checkpoint for the full registry bytes, row count/sequence and tail row hash. The checkpoint is stored separately from the event chain, so a truncated or replaced registry cannot appear fresh. The reader must open once with `O_NOFOLLOW`, inspect and read the same descriptor, and reject `ENOENT`; no `lstat`-then-reopen sequence is allowed.

The owner accepted the work order on 2026-12-04 KST, authorizing Claude to implement the strict E1 reader in a separate Draft PR under ADR-OPS-20261128-WORK-SPLIT. This does not authorize production checkpoint initialization, registry changes on main, hypothesis registration, or experiments. A self-consistent local/unmerged pair remains advisory only; only the owner-reviewed merged pair may support authoritative registration or budget decisions. No implementation has started yet.

## Data and recovery boundary

The tracked path and byte/line counts for `research/alpha-lab/registry/events.jsonl` were inspected locally; its row contents were not printed or parsed, were not used as a fixture, and the file was not modified. No production anchor exists or was initialized. Implementation and review fixtures must use temporary synthetic files only. The first production checkpoint, if approved, requires a separate owner-authorized PR after an explicit audit of the actual registry. A mismatch must stop and preserve both files for owner review; never reset or recompute the anchor automatically.

A Git checkpoint detects divergence from its last owner-reviewed state. It cannot restore missing rows, prove a result producer, or prevent a fully coordinated owner-approved rewrite. The reader verifies consistency, not approval provenance; local or unmerged results are advisory only. Those limits must remain explicit.

## Blocks

- Keep PR #3358 Draft until its current exact-head CI and independent review complete, then update its E4 reader call to use the strict anchored API and re-review that new head.
- Claude may proceed with the E1 implementation in a separate Draft PR. Do not initialize the production anchor, register hypotheses, append results, or run comparison experiments until implementation and checkpoint gates pass.
- Do not register new hypotheses, append results, or run the algorithm-comparison experiment under WO `WO-RESEARCH-20261203-ALPHA-LAB-ALGORITHM-COMPARISON` until the E1 checkpoint work is accepted, implemented, independently verified, and the production checkpoint is separately established.
- PAPER_ONLY / `liveAuthority=NONE` / `productionMutationAllowed=false` / `aiAuthority=ZERO_AUTHORITY` remain unchanged.
