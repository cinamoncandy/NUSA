# Alpha Lab status v2 exporter handoff

Work order: `WO-RESEARCH-20261201-CODEX-ALPHA-LAB-STATUS-V2-EXPORT`
PR: [#3377](https://github.com/cinamoncandy/NUSA/pull/3377), branch `codex/alpha-lab-status-v2-20261201`. Keep Draft; implementation author must not approve it or mark it Ready.

## Current implementation

- The pure v2 builder now requires exactly the 11 design inputs, including an already-parsed registry state and pinned cohort-universe bytes. It performs no file reads/writes or network calls. The CLI owns path reads and injects the inputs.
- The cohort-universe file bytes are checked against the SHA pinned in `cohort1.js`; the derived 56-market set must match every registered cohort entry exactly.
- Missing, malformed, hash-mismatched, or unproven schedule evidence produces the exact date-free `{status:"WITHHELD", reasonCode:"SCHEDULE_UNVERIFIED", points:[]}` union. The exporter does not invent point dates.
- Review ledger chaining hashes canonical JSON of the complete row, including `prevRowSha256`, followed by LF.
- The v1 helper refactor keeps v1 serialization unchanged; its regression tests pass.

## E1 compatibility (resolved on current main)

On the PR's former merge base (`30fda89d`), the E1 market pattern rejected one-character `KRW-A`. This was fixed by the owner-merged #3382 change, now present on main `358fa133`; the current pattern is `^KRW-[A-Z0-9]{1,12}$`. The stale negative test was replaced by a synthetic temp-directory round-trip through the actual E1 writer and reader using the pinned 56-market universe, including `KRW-A`. This proves schema, writer, and reader compatibility only; no real registration or market candles were read.

## Original implementation validation (before current-main sync)

- `node --test tests/alpha-lab-status-export-v2.test.js tests/alpha-lab-status-export.test.js tests/alpha-lab-registry.test.js tests/alpha-lab-cohort1.test.js tests/alpha-lab-cohort1-lookahead.test.js tests/alpha-lab-cohort1-rebalance.test.js`: 71/71 PASS (synthetic data; static market identifiers only).
- `node --check scripts/alpha-lab/status-export-v2.js` and `status-export.js`; scoped ESLint on both scripts and the v2 test: PASS (0 errors, 0 warnings).
- `git diff --check`: PASS.
- Direct preflight component checks (`check-runtime`, repository portability, platform-independent tests, Android release contract, AIPOS YAML, AIPOS drift and cross-AI conformance): PASS.
- Initial `pnpm run preflight` attempt: not completed; pnpm failed with `ENOENT` while creating its default user store directory before installing dependencies. A later retry and its outcome are recorded below.
- At the time of this original handoff, exact-head GitHub CI and independent non-author review were pending. These results were recorded before the current-main sync; the post-sync evidence appears below. No real schedule, review ledger, publisher, hosted artifact restore, server, phone, host, or market-price inputs were used by the local exporter tests.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`. No merge, approval, Ready transition, deployment, or research-market request was performed.

## 2026-12-01 CI follow-up

The failed exact-head CI run `46625865740` was caused by the Windows checkout converting the pinned JSON file's LF line endings to CRLF. The previous test hashed those checkout bytes directly (`b8d27c…`) against the canonical LF hash (`8c145f…`), and the parser then failed closed. This CI failure was not caused by the separate E1 `KRW-A` registry incompatibility.

The v2 parser now accepts either canonical LF bytes or a uniform CRLF checkout by normalizing CRLF to LF before hashing the already-pinned canonical bytes. Mixed line endings, bare carriage returns, invalid UTF-8, and any content change remain rejected. The synthetic test now covers uniform CRLF acceptance and the rejection cases. Focused tests, syntax, scoped lint and `git diff --check` pass locally. Exact-head CI run `46635919571` passed for implementation commit `8a950db52b90e641ad1d5a1311c631f890c33554`, including the Windows UI/E2E shard, all core coverage shards, coverage floor and validation.

At the time of that exact-head CI run, its merge base had not received #3382, so the KRW-A compatibility issue remained in the tree used by that run. Current main now contains the fix, and the local sync below validates the exporter against the updated registry. The five preflight components listed above passed with `NODE_PATH` set for AIPOS YAML validation. No protected prices, Upbit data, host, or server were used.

The later `pnpm run preflight` retry was **not successful**. Setting a temporary store path allowed pnpm to start its workspace dependency installation; it contacted the npm registry, fetched part of the dependency set, then failed with `ENOSPC` while creating a package directory. The generated `/tmp/nusa-pnpm-store` and `/tmp/nusa-status-v2/node_modules/.pnpm` trees were removed to free space. This was an unintended network access outside the work order's no-network test boundary. It fetched package dependencies only; no market/research data or external price endpoint was accessed. Do not retry pnpm in this workspace. The direct preflight components and focused tests listed above passed.

At the time of this note, PR #3361 had merged but #3382 had not; therefore the note above still described the then-current main accurately. #3382 subsequently merged as `3ea89f9a0ea0f5b999f1946e69773a2c5853191b`, and current main `358fa133a340f1ab5b56375d3024f72b4ab28cf0` includes it.

## 2026-12-01 current-main sync and regression follow-up

- The owner clarified that the work-order no-network rule covers exporter code and tests; the repository's standard `wo-0059` public-ticker workflow on PR pushes is authorized. CI artifacts must not be opened or inspected.
- Fetched main `358fa133a340f1ab5b56375d3024f72b4ab28cf0` and merged it locally without conflicts. The old merge base was `30fda89d40f1e8ba950381ba0a741348f0fd6820`.
- Replaced the obsolete test that expected `KRW-A` rejection with a synthetic registration/read-back test for the full pinned 56-market set. The registry and cohort code remain unchanged.
- The work-order A12 test already existed; it is now named explicitly and proves that 20 rows can be publicly PUBLISHED while the e-process still reports zero evaluated days, then that the e-process advances independently after its burn-in.
- Post-sync focused tests: 71/71 passed for the exporter, v1 export, registry, and cohort suites. `node --check` for both exporter scripts and `git diff --check` passed.
- `pnpm run preflight` was not retried, per the prior work-order instruction after its ENOSPC/npm-registry failure; direct AIPOS and repository check results are listed below.
- Direct checks passed: AIPOS YAML (864 files), work-order provenance, architecture/AIPOS drift, cross-AI conformance, generated-current-truth tests (6/6), workflow authority map (54 workflows), zero-authority guard, runtime, repository portability, platform-independent tests, and Android release contract.
- Before requesting non-author review, verify exact-head GitHub check metadata for the latest PR head; do not inspect artifacts. Keep PR #3377 Draft until that review is complete.

## 2026-12-01 owner-requested guard-test follow-up

- The first negative-test batch covered registration digest mismatch (not the per-file JSONL digest), incorrect `lastObservationDay`, schedule hash/canonical bytes, due/stale boundaries, published `toDay`, return placement, stale interruption, return bounds, pinned-universe byte tampering, and `runEvent.reasonCode`.
- The earlier `13/13` mutation result applies only to those 13 probes; it did not establish coverage for the per-file JSONL digest comparison, rebuilding a changed row chain, canonical `row.day`, published `fromDay`/`okDays`, or same-length registry-universe substitution.
- Added four requested regression tests: a wrong per-file JSONL hash with `expected === actual` yields `CHAIN_UNVERIFIED`; internally rehashed file edits are rejected when the row chain is stale or when a re-chained row has a noncanonical day; published `fromDay` and `okDays` must match; and a same-length registry universe with one market replaced is refused.
- Ran six isolated guard-removal mutations for the per-file digest, rebuilt row-chain comparison, canonical `row.day`, published `fromDay`, published `okDays`, and same-length registry-universe comparison. All six were killed by their associated test, with the exporter source restored after each probe. The two separately recorded batches total 19/19 targeted mutations; this is a bounded list, not a claim that every guard has been mutation-tested.
- Work-order focused command passes 86/86 tests. The v2 test and exporter syntax checks, `git diff --check`, AIPOS provenance, architecture/AIPOS drift, cross-AI conformance, and CURRENT_TRUTH tests (6/6) pass. `node scripts/validate-aipos-yaml.js` and `tests/aipos-yaml-integrity.test.js` could not run because `js-yaml` is not installed in this checkout; PyYAML syntax-parsed all 864 `.aipos` YAML files. No dependency install was attempted.
- `main` has since advanced from the last synced base `358fa133a340f1ab5b56375d3024f72b4ab28cf0` to `9d9d201f81fd4c62ac884ac85e9bf60a802a42b0`; its delta is limited to `apps/mobile/src/latticeSphere.tsx` and `tests/mobile-lattice-ambient-v9.test.js`. A local merge-tree check is clean, so this unrelated delta was not merged into the PR branch.
- Tests use only synthetic input; no market data, network, schedule, registry file, CI artifact, server, or host was accessed. `pnpm run preflight` remains intentionally not retried after the earlier ENOSPC/npm-registry failure.
- Earlier test commit `c8076250b2f7330bc45a4c42123705d180b96d3c` and expanded test commit `436eb6b72d103a5eaadcdb981d40e9efc768ce41` are on the existing Draft PR, followed by the AIPOS evidence update. The latest evidence push starts a fresh check set; verify the exact current PR HEAD and check metadata only (no artifacts), then obtain a fresh non-author review. Do not mark Ready or merge.
