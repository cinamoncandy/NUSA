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
- `pnpm run preflight`: not completed; pnpm attempted workspace dependency installation and failed with `ENOENT` while creating its default user store directory. No dependencies were installed.
- Exact-head GitHub CI and independent non-author review are pending. No real schedule, review ledger, publisher, hosted artifact restore, server, phone, host, or market-price inputs were exercised.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`. No merge, approval, Ready transition, deployment, or research-market request was performed.
