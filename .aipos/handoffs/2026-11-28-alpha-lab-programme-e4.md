# AIPOS handoff — Alpha Lab E4 programme ledger (2026-11-28)

## Current status (updated 2026-12-04 KST)

- PR #3358 remains OPEN / Draft. At the time of this reconciliation, its head was `ca39be0e340742bdcef2ee07b276c79221e2d535`, based on main `ae2c18172c99e3566abca32b0796a02dd911b47e`. This AIPOS status update will create a new head; read the live PR for the current SHA.
- E1 is merged. Its `readRegistry()` still maps a missing canonical registry to an empty state. The owner-supplied review classified this as an existing E1 P1 because loss can reset observable annual alpha spend.
- The E4 follow-up adds 11 synthetic tests. `node --check scripts/alpha-lab/programme.js` and `node --test tests/alpha-lab-programme.test.js` passed; the 11 tests include terminal/retired alpha retention and valid-shaped digest/chain-link tampering.
- Exact-head GitHub CI on `ca39be0e340742bdcef2ee07b276c79221e2d535` passed 6/6 (run IDs 47150402136, 47150402355, 47150402488, 47150402490, 47150402386, 47150402208). The upcoming AIPOS-only status change requires fresh exact-head CI. Independent non-author review of the follow-up head remains pending.
- The current E4 implementation still does `lstatSync()` before E1 `readRegistry()`. The deletion race is not fixed. The E1 missing-registry P1 and E4 single-open P2 remain open.
- During the later status reconciliation, only the tracked registry path metadata and its byte/line counts were inspected. Row content was not printed or parsed, used as a fixture, or modified. No hypotheses, results, market data, or order-book values were accessed.
- The separate E1 integrity work order is in Draft PR #3444, status `READY_FOR_REVIEW`, and is not owner-approved. It requires a strict single-descriptor reader, a Git-reviewed checkpoint and a separately owner-authorized production initialization. Keep #3358 Draft; no registry admission, merge, or release is authorized by this status update.

**Next:** after the E1 order is accepted and its reader is implemented, Codex updates the E4 caller to remove `lstat` prechecking. Then obtain new exact-head CI and a fresh non-author review before any Ready decision. Do not treat E4's report as atomic admission or start new registration while the production checkpoint is absent or unverified.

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
