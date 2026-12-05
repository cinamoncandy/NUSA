# Handoff — coarse dataset exchange-absence consumer correction

## Scope and review source

- Work order: `WO-RESEARCH-20261111-COARSE-DATASET-ABSENCE`.
- Existing PR: [#3081](https://github.com/cinamoncandy/NUSA/pull/3081), branch `wo-research-absence-proof-main-20261111`, OPEN/Draft at the verified starting head `3cde3944a7e8a1601747bbfdbf57baa98a4e1d1d`.
- Base: `main` at `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`.
- The owner supplied an OpenCode review using DeepSeek and selected it for this PR in chat on 2026-12-06. This is an advisory external review under the repository's owner-designated reviewer rule; it is not an official GitHub review, approval, or release authorization.

## Finding checked and correction

The supplied review identified a consumer mismatch: the dataset materializer can create 15m/60m `ALLOW` manifests from exchange-proven 1m absences, while `runResearchExperiment()` only accepted a missing-close proof for a 1m target and queried the absence store at the target interval. A valid coarse manifest therefore could not reach evaluation.

CORE checked the producer and consumer paths in the repository and corrected the runner. For an `ALLOW` manifest, it now:

1. accepts only the already supported 1m, 15m, and 60m intervals;
2. verifies the set and count of missing target closes against the persisted manifest content;
3. maps every missing 15m/60m target bar to its underlying 1m source-close range, rejects malformed or duplicate source rows, and requires at least one source absence for each missing target bar;
4. re-reads the 1m absence records, binds their ranges and evidence fingerprints to the manifest's existing transformation hash, and requires every missing source close to be covered; and
5. excludes only the target bars whose source-minute absence was verified from walk-forward missing-ratio accounting.

Unknown source gaps still fail closed. The walk-forward 20% confirmed-absence cap, `maxMissingRatio`, window sizes, holdout rules, candidate policy, risk, execution, and authority are unchanged.

The new synthetic regression creates genuine 1m absence evidence, materializes 15m and 60m `ALLOW` manifests, and proves each can reach the evaluation stub with zero tolerated unproven gaps. It also checks the runner requests the exact missing 1m evidence range.

## Local validation

- `pnpm run build`: PASS; TypeScript compilation passed. The repository's changed-test fast gate skipped because this is not the primary pull-request CI workflow.
- `node --test tests/research-candle-material.test.js tests/research-experiment-pipeline.test.js tests/research-experiment-composition.test.js`: 51/51 PASS.
- `pnpm run preflight`: PASS on Node 24.22.3; repository portability, platform-independent tests, Android release contract, 819 work orders, and strict YAML parsing of 911 files passed.
- `git diff --check`: PASS.

These tests use synthetic local data only. No protected research/market data, production registration, host, external market endpoint, workflow artifact, or real evaluation result was accessed. The evaluator in the new regression is a stub and the test does not establish any strategy performance or live/production readiness.

## State and next gate

The validated source/test change is commit `9925280d6cabd62f888a9b17b6f144ae868d0483`. Code and the first AIPOS checkpoint were published to existing Draft PR #3081 at `cd03853cbbb5783cbcbcd2d18209ad05864a1029`; the status checkpoint in this successor is the only remaining publication step. Re-read the PR branch before pushing, then require fresh exact-head CI and a fresh review of the resulting head. Do not mark Ready, approve, merge, rebuild operational manifests, deploy, or inspect protected/production data in this task.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
