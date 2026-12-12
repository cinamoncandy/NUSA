# CP2 nonce fixture portability handoff

Date: 2026-12-08 (Asia/Seoul)

## Work

- Work order: `WO-TEST-20261208-CP2-NONCE-FIXTURE-PORTABILITY`
- Branch: `codex/wo-test-20261208-cp2-nonce-fixture-portability`
- Base: `60f7d93c72c41d05040a5a3f459d89cbca0c2501`
- Scope: test-only repair in `tests/commissioning-authority-grant-fixture.test.js`.

The CP1 controller creates `commissioning-nonce` with mode `0444`. The CP2 test then tried to overwrite that file directly. On the unprivileged Linux runner this failed with `EACCES` before the reader could check the deliberately wrong nonce. The test now gives its own temporary fixture owner-write permission immediately before replacing the bytes. The reader still receives the fake root-owned/read-only file facts, and the test still asserts `GRANT_INTEGRITY` for the mismatched nonce.

No production source, controller behavior, permission boundary, grant, order, host configuration or deployment path changed.

## Verification

- Before fix: the exact focused test reproduced `EACCES` on the `0444` temporary file.
- After fix: focused test passes, 1/1.
- CP2/commissioning/permit regression set: 175/175 across 10 synthetic test files; no market data or network access.
- `pnpm run preflight`: PASS (Node 24.22.3, repository portability, platform-independent test policy, Android release contract, strict AIPOS YAML; 923 YAML files).
- `pnpm run build`: PASS. The changed-test fast gate reports its expected skip outside the primary pull-request CI workflow; the suites above were executed directly.
- `pnpm run validate:full`: PASS, including architecture, research architecture, AIPOS drift/conformance, safety invariants and authority checks.
- A first offline install attempt lacked cached registry metadata; the configured repository pnpm cache/store then allowed the normal frozen-lockfile setup and all listed checks completed successfully. No lockfile change resulted.
- Implementation commit `8be11309412fd237084acd2d9157f3da6f17a5db` on Draft PR #3475: exact-head GitHub checks completed with 13 success, 2 skipped and 0 failed (run 47987354223 and associated required workflows).

## Gate

PR #3475 remains Draft. A fresh non-author review of its current head is required before Ready. This work does not authorize approval, merge, any grant/order, host action or deployment.
