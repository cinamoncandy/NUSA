# Handoff: P2 root TypeScript check deduplication

## Evidence checkpoint at b11 before this correction

- Work order `WO-OPS-20261219-ROOT-TSC-DEDUPE` is in progress pending correction and independent review of this evidence record. Draft PR [#3639](https://github.com/cinamoncandy/NUSA/pull/3639) remains open; no approval or merge was made.
- Code head `a8e3c4aff176b7b670ef58a6a79592177d9c63d2` passed the original fresh non-author code review and exact-head CI. The later evidence-only commit `b11d3b06b60bf8896901d8be3ecbaf7ba8c1372e` leaves the package, CI workflow and regression-test code unchanged.
- CI run [50480453468](https://github.com/cinamoncandy/NUSA/actions/runs/50480453468) passed on evidence head b11. Validation, test gate, all four core coverage shards, aggregate coverage, and UI/E2E coverage passed; optional causal jobs were skipped by workflow conditions. Actual PAPER runtime evidence run `50480453442` passed.
- Latest main is `a74e49529402d7c30c1e66d296747295af7b0806`. The PR is marked behind; the intervening five paths are the non-overlapping ship-release-freeze change.
- Issue #2118 remains OPEN/HOLD. Owner authorization covers only this scoped P2 CI deduplication work.

## Change

- `typecheck:mobile` runs the existing mobile no-emit check.
- Full `typecheck` retains both root and mobile checks for direct callers.
- CI and `release:check` avoid a second root no-emit compile; the existing Build remains the root emitted compile and keeps its changed-test gate.
- `tests/ci-efficiency.test.js` requires mobile typecheck in CI validation and rejects reintroduction of the standalone root `pnpm run typecheck` step.
- Focused regression suite: 4/4 PASS. Static AIPOS YAML and drift validation passed. The code diff passed `git diff --check`.

## Review finding and NEXUS state

- The first non-author review of code head `a8e3c4aff176b7b670ef58a6a79592177d9c63d2` returned PASS for the code change.
- A follow-up review of evidence head b11 found a P2 record mismatch: the earlier handoff, work order, and state said all NEXUS steps were currently DONE, but rebasing the ignored local run to b11 had reset the exact-head CI and independent-review steps. The CI run has since passed; the run then records `independent-review: FAILED` with `REVIEW_FINDING_P2`.
- At checkpoint `26587f146adda23dfd1b3f69b10c3ac34a51a85d`, the corrected NEXUS run had all six steps DONE and `verify` passed; exact-head CI and Actual PAPER evidence also passed. A fresh independent review returned `PASS_WITH_NOTE`, with a P3 about stale next-step wording. The wording was updated at `1ca282bcebeb61776545fbc87d519c756c1d2cae`, whose NEXUS run, exact-head CI (`50485528609`), and Actual PAPER evidence (`50485528600`) all passed; the fresh reviewer still found the same P3 because the handoff described rebase as pending rather than as a future-commit rule.

## Measurements and limits

- Baseline exact-main run `50452126718`: validation 165s; Preflight 2s; root+mobile Typecheck 23s; Build 22s.
- Latest exact-code-head run `50478539286`: validation 162s; Preflight 2s; Mobile typecheck 8s; Build 20s. Typecheck+Build total 28s versus 45s in the baseline; total validation was 162s versus 165s.
- Earlier after sample `50468490788` measured 107s for validation, so timings vary. These are individual samples, not a p50/p95 or a population trend.
- A local root TypeScript emit could not complete because the workspace ran out of disk space (ENOSPC). Direct `node --test` against co-located TypeScript tests does not support the repository's extensionless TypeScript imports. Canonical exact-head CI passed. Generated ignored `dist` and partial cache files were removed.

## Safety and next step

- No lease state, key, runtime, order path, Risk rule, authority, or production service was changed. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.
- At checkpoint `26587f146adda23dfd1b3f69b10c3ac34a51a85d`, exact-head CI run `50481699324` and Actual PAPER Public-Market Runtime Evidence run `50481699326` both passed. The NEXUS run `root-tsc-dedupe-review-fix-20261219` had all six steps DONE and `run verify` returned `{ok:true,reasons:[]}`. Independent review returned `PASS_WITH_NOTE`; its sole P3 note was that these records still asked for rebase and verification after the run was already complete.
- This evidence-only correction changes the rebase instruction to a rule for future commits. Its resulting SHA still requires exact-head CI and independent review. The NEXUS run is rebased to the current commit; do not rebase again unless another commit is created. If the current checks pass, leave PR #3639 Draft for owner review; do not approve or merge. WIP/Lease recovery and research-owned #3574 remain under their existing owner controls.
- At `7eff58c98a2376e63c6e5d3b2c78de9c5b5c53ee`, CI `50486687776`, Actual PAPER evidence `50486687712`, and all required companions passed. Fresh independent review confirmed the rebase wording was fixed and found one P3: the work-order main snapshot was stale because main had advanced to `52386ad7152060974a1095d47dbbc466445ab0af`; the PR description also still referenced head `1d28b13`. This follow-up records the verified latest main and non-overlap. After its exact-head checks, refresh the PR description without changing the branch head. For any later branch commit, rebase the NEXUS run and rerun affected checks.
