# Release backup I/O cap for Datascale host

Work order: `WO-OPS-20261203-BACKUP-IO-CAP-DATASCALE` (docs-only PR #3425).
Implementation PR: #3426, Draft.
Implementation branch: `WO-OPS-20261203-BACKUP-IO-CAP-DATASCALE`.
Base SHA at implementation start: `03a167367941ce2b5148a09682fcd7cb6563e071`.
Implementation, runbook, and CRLF regression-test head: `7d6969d8cc719e9bf2a928b07aae572ade7c3eb9`.
Reviewed helper SHA-256: `998375f897adfc82ab7a1420203203639cbafb6fa1db320b940e698329fd18fb`.

## Implementation

The backup helper now names its symmetric read/write I/O bandwidth cap and defaults it to 16 MiB/s (16,777,216 bytes/s). The helper enforces a hard supported range of 1 MiB/s through 64 MiB/s before backup work starts. Invalid or out-of-range values fail closed; there is no uncapped fallback. The root-owned helper's exact SHA-256 is recorded above and in the PR for later installation verification.

The existing disk topology checks, backup source and destination, backup verification, transient systemd scope, activation, rollback, and timeout behavior are unchanged. The runbook describes how an owner can verify the reviewed helper SHA and install it root-owned before a future release. No host action has been performed.

## Independent-review corrections and validation

- The runbook now preserves the installed helper and its SHA as root-owned rollback material before replacement, and documents restoring it with the same verified `install`, SHA-256 check, and `cmp` sequence.
- Installation now requires `RELEASE_SOURCE_SHA` to equal the current `origin/main` tip. If main advances between merge and install, stop and repeat with the new tip, re-extract the helper, and recompute its SHA. A byte or SHA mismatch requires fresh review.
- Focused tests: **46/46** across `tests/oracle-backup-device.test.js`, `tests/oracle-backup-helper-proof.test.js`, and `tests/oracle-paper-release-workflow.test.js`.
- Expanded tests: **58/58** across those three files plus `tests/release-verdict.test.js`. The 46 and 58 counts are different test scopes; the expanded count includes the focused suite.

## Local validation

- Focused Node tests: 46/46 passed across the backup-device, helper-proof, and release-workflow suites. The backup-device test normalizes helper text from CRLF checkouts and has a CRLF-specific topology-guard mutation regression.
- `bash -n deploy/oracle/nusa-release-step.sh`, `node --check` for changed test files, and `git diff --check`: passed.
- Direct validators: repository portability, platform-independent tests, workflow authority map (55 workflows), action pins, AIPOS strict YAML, drift, cross-AI conformance, work-order provenance, runtime, Android release contract, repository truth, safety architecture, AI zero authority, research architecture, architecture surfaces, safety invariants, and safety input literals: passed.
- Architecture validator passed with the repository's pinned TypeScript module supplied through `NODE_PATH`.
- The package-manager `preflight` wrapper was not used because its configured store is outside the writable workspace. Its relevant direct component validators were run instead.
- `actionlint` is not installed; repository-pinned `js-yaml` is used for YAML validation where applicable.

The earlier exact-head CI run exposed that the topology-guard mutation fixture assumed LF line endings on Windows. The fixture now normalizes CRLF helper text before parsing and mutation. That earlier failure belongs to its original SHA and is not evidence for the corrected head.

Exact-head GitHub CI for `7d6969d8cc719e9bf2a928b07aae572ade7c3eb9`: **PASS**. Main CI run `47046892800` passed validation, test, all four core coverage shards, UI/E2E coverage, and aggregate coverage. Companion checks also passed: Actual PAPER runtime `47046892845`, Linux host control `47046892723`, restricted LIVE guard `47046892824`, readiness `47046892804`, activation rehearsal `47046892793`, and read-only broker verification `47046892818`. The two causal-regression jobs were skipped by their configured conditions. This exact-head CI result applies to the implementation/runbook/test head above. The later AIPOS receipt commit is documentation-only and does not change that validated code; its own GitHub checks must still be read at the final PR HEAD.

## Operational and release boundary

No backup, release dispatch, host helper installation, activation, service restart, or host mutation was run. PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain in force.

Fresh non-author review remains pending. Keep this PR Draft; the owner decides whether it may become Ready. Do not merge or perform host operations without the prescribed release authorization.
