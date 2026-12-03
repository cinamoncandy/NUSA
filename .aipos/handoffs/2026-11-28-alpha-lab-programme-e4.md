# AIPOS handoff — Alpha Lab E4 programme ledger (2026-11-28)

## Current status (updated 2026-12-03)

- PR #3358 remains OPEN / Draft. Its branch has been synchronized with current `main` (`ae2c18172c99e3566abca32b0796a02dd911b47e`); the latest E4 implementation commit is `7f3b0e60d804ba66cc570a70783c964117184283`.
- E1 is merged. Current `scripts/alpha-lab/registry.js` enforces the annual alpha ceiling during the registry append lock. E4 is still a read-only reporting and precheck tool; it does not provide the authoritative admission decision.
- An explicit missing registry path now fails closed as `REGISTRY_FILE_MISSING`; an empty, existing JSONL file represents an empty ledger. The shared E1 contract still treats a missing canonical default registry as empty, so this E4 change does not prove whether that default is a first initialization or lost history.
- Verification on the implementation commit: `node --check` PASS; focused E4 tests 9/9 PASS; `npm run preflight` PASS (same package script). `pnpm run preflight` could not start because the managed container cannot create its default store directory; no dependency install was attempted. No real registry, hypothesis, market data, or order-book data was read or changed.
- The final PR head must receive fresh exact-head CI after the AIPOS update is pushed. Independent non-author review is pending. Keep Draft; do not merge or release.

## Independent review follow-up (2026-12-04 KST)

The owner supplied a read-only independent review of PR #3358 head
`7ac57e4e006745e3285e6c789b2ebd0bff5c4b79`: ACCEPT WITH P2 for the E4 change
scope, while identifying an existing E1 P1 limitation.

- **P2 test gap addressed in code/test commit**
  `52d6badc7d2509bf1339507a8fefb9ef0df1c44f`. Added synthetic coverage proving
  terminal VERDICT and RETIRED hypotheses close their open looks without
  refunding annual alpha, and a well-formed registry rejects both a changed
  row digest and a broken previous-row link.
- Focused E4 tests: **11/11 PASS** on the test-follow-up commit.
- **P2 read race remains open.** E4 currently performs `lstatSync()` and then
  calls E1 `readRegistry()`; deletion between those operations can become an
  empty-ledger read. Fixing it requires a strict-existing, single-open E1
  reader API and an E4 regression test. E1 paths are outside this E4 subtask;
  do not bypass the work-order boundary.
- **Existing E1 P1 remains open.** If the canonical registry is lost, E1
  currently reads ENOENT as an empty registry and can forget prior annual
  alpha spend. No registry, real hypothesis, or market data was accessed.
  An anchored-registry E1 work order must define a durable initialization and
  chain-tip checkpoint before programme-budget integrity can be claimed.
- The E4 follow-up has not yet been pushed or checked by exact-head CI; this
  note records the test commit, not a completed PR verification. Keep #3358
  Draft and do not use E4 reports as an atomic admission decision.

**Next:** define and independently review the E1 anchored-registry/strict-read
work order; then update E4 through its existing PR after the E1 API is
available. Require exact-head CI and a fresh non-author review before Ready.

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
