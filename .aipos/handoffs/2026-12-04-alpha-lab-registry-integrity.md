# Alpha Lab E1 registry integrity handoff — 2026-12-04

## Why this order exists

The owner-supplied review of E4 PR #3358 found that the shared E1 reader can treat a missing canonical registry as an empty ledger. That can erase the observable annual alpha spend after file loss. It also found that E4's `lstatSync()` followed by `readRegistry()` can race with deletion because the reader maps `ENOENT` to an empty state.

The review's E4 terminal/retired-alpha and row-digest/chain-link test gaps were subsequently addressed with synthetic tests on E4 head `ca39be0e340742bdcef2ee07b276c79221e2d535`. That does not resolve the E1 missing-registry P1 or the E4 single-open P2. Fresh exact-head CI and review for that E4 follow-up remain pending.

## Proposed next step

`WO-RESEARCH-20261204-ALPHA-LAB-REGISTRY-INTEGRITY` proposes a strict reader and a Git-reviewed checkpoint for the full registry bytes, row count/sequence and tail row hash. The checkpoint is stored separately from the event chain, so a truncated or replaced registry cannot appear fresh. The reader must open once with `O_NOFOLLOW`, inspect and read the same descriptor, and reject `ENOENT`; no `lstat`-then-reopen sequence is allowed.

The proposed work order is `PROPOSED`, not owner-approved. Its implementation owner is Claude under ADR-OPS-20261128-WORK-SPLIT. No implementation, registration, verdict append, registry repair, or production checkpoint initialization has started.

## Data and recovery boundary

The actual `research/alpha-lab/registry/events.jsonl` and any future production `anchor.json` were not opened or changed. Implementation and review fixtures must use temporary synthetic files only. The first production checkpoint, if approved, requires a separate owner-authorized PR after an explicit audit of the actual registry. A mismatch must stop and preserve both files for owner review; never reset or recompute the anchor automatically.

A Git checkpoint detects divergence from its last owner-reviewed state. It cannot restore missing rows, prove a result producer, or prevent a fully coordinated owner-approved rewrite. Those limits must remain explicit.

## Blocks

- Keep PR #3358 Draft until its current exact-head CI and independent review complete, then update its E4 reader call to use the strict anchored API and re-review that new head.
- Do not register new hypotheses, append results, or run the algorithm-comparison experiment under WO `WO-RESEARCH-20261203-ALPHA-LAB-ALGORITHM-COMPARISON` until the E1 checkpoint work is accepted, implemented, independently verified, and the production checkpoint is separately established.
- PAPER_ONLY / `liveAuthority=NONE` / `productionMutationAllowed=false` / `aiAuthority=ZERO_AUTHORITY` remain unchanged.
