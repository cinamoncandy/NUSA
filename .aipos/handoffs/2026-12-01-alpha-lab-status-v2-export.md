# Alpha Lab status v2 exporter handoff

Work order: `WO-RESEARCH-20261201-CODEX-ALPHA-LAB-STATUS-V2-EXPORT`
PR: [#3377](https://github.com/cinamoncandy/NUSA/pull/3377), branch `codex/alpha-lab-status-v2-20261201`. Keep Draft; implementation author must not approve it or mark it Ready.

## Current implementation

- The pure v2 builder now requires exactly the 11 design inputs, including an already-parsed registry state and pinned cohort-universe bytes. It performs no file reads/writes or network calls. The CLI owns path reads and injects the inputs.
- The cohort-universe file bytes are checked against the SHA pinned in `cohort1.js`; the derived 56-market set must match every registered cohort entry exactly.
- Missing, malformed, hash-mismatched, or unproven schedule evidence produces the exact date-free `{status:"WITHHELD", reasonCode:"SCHEDULE_UNVERIFIED", points:[]}` union. The exporter does not invent point dates.
- Review ledger chaining hashes canonical JSON of the complete row, including `prevRowSha256`, followed by LF.
- The v1 helper refactor keeps v1 serialization unchanged; its regression tests pass.

## Integration blocker

The pinned universe contains `KRW-A`, while the current E1 registry validator uses `^KRW-[A-Z0-9]{2,12}$` and rejects it. The work order forbids editing `registry.js`; this branch intentionally does not alter the registry or drop/substitute a market. A regression test records the conflict. Positive v2 builder fixtures are structural injected `readRegistry`-shape states and do not establish that the current E1 writer/reader can persist the 56-market cohort. Resolve this separately before any cohort registration or non-empty production export. No actual registry or research candles were read.

## Validation

- `node --test tests/alpha-lab-status-export-v2.test.js tests/alpha-lab-status-export.test.js tests/alpha-lab-registry.test.js tests/alpha-lab-cohort1.test.js tests/alpha-lab-cohort1-lookahead.test.js tests/alpha-lab-cohort1-rebalance.test.js`: 71/71 PASS (synthetic data; static market identifiers only).
- `node --check scripts/alpha-lab/status-export-v2.js` and `status-export.js`; scoped ESLint on both scripts and the v2 test: PASS (0 errors, 0 warnings).
- `git diff --check`: PASS.
- Direct preflight component checks (`check-runtime`, repository portability, platform-independent tests, Android release contract, AIPOS YAML, AIPOS drift and cross-AI conformance): PASS.
- Initial `pnpm run preflight` attempt: not completed; pnpm failed with `ENOENT` while creating its default user store directory before installing dependencies. A later retry and its outcome are recorded below.
- Exact-head GitHub CI and independent non-author review are pending. No real schedule, review ledger, publisher, hosted artifact restore, server, phone, host, or market-price inputs were exercised.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`. No merge, approval, Ready transition, deployment, or research-market request was performed.

## 2026-12-01 CI follow-up

The failed exact-head CI run `46625865740` was caused by the Windows checkout converting the pinned JSON file's LF line endings to CRLF. The previous test hashed those checkout bytes directly (`b8d27c…`) against the canonical LF hash (`8c145f…`), and the parser then failed closed. This CI failure was not caused by the separate E1 `KRW-A` registry incompatibility.

The v2 parser now accepts either canonical LF bytes or a uniform CRLF checkout by normalizing CRLF to LF before hashing the already-pinned canonical bytes. Mixed line endings, bare carriage returns, invalid UTF-8, and any content change remain rejected. The synthetic test now covers uniform CRLF acceptance and the rejection cases. Focused tests, syntax, scoped lint and `git diff --check` pass locally. Exact-head CI run `46635919571` passed for implementation commit `8a950db52b90e641ad1d5a1311c631f890c33554`, including the Windows UI/E2E shard, all core coverage shards, coverage floor and validation.

The E1 integration blocker remains unchanged: the pinned cohort includes `KRW-A`, which the current E1 registry schema rejects. This work order forbids changing that schema, so no real registration or non-empty E1-backed export is claimed. The five preflight components pass when run directly, with `NODE_PATH` set for AIPOS YAML validation. No protected prices, Upbit data, host, or server were used.

The later `pnpm run preflight` retry was **not successful**. Setting a temporary store path allowed pnpm to start its workspace dependency installation; it contacted the npm registry, fetched part of the dependency set, then failed with `ENOSPC` while creating a package directory. The generated `/tmp/nusa-pnpm-store` and `/tmp/nusa-status-v2/node_modules/.pnpm` trees were removed to free space. This was an unintended network access outside the work order's no-network test boundary. It fetched package dependencies only; no market/research data or external price endpoint was accessed. Do not retry pnpm in this workspace. The direct preflight components and focused tests listed above passed.

The owner merged PR #3361 on head `142fc6e1da2e5739b454ec0d13d8584af4f23d90` through the canonical `app/nusa-release-authority` path after its release check passed. That merge does not resolve the E1 `KRW-A` validator incompatibility documented above. PR #3377 is still Draft and now reports `behind` relative to main; do not infer integration readiness from the green CI.
