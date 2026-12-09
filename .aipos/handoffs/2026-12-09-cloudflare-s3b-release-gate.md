# S3b release gate handoff — 2026-12-09

## Result

The S3b implementation is on `codex/wo-ops-20261209-cloudflare-s3b-release-gate`, based on `main` `ac8e78e05a53e2e68689840126015e4edfef955b`. Draft PR [#3504](https://github.com/cinamoncandy/NUSA/pull/3504) is at `76cd7d77cd7546453a17377199d9ece56913efd4`; test portability and contract-fix commits `ef53d496702c294111c5bf1c152738d285ec287e`, `73f5c65e37b7059e66ced7f7f0302ad0d6e3b352`, and `7f95a00e25b97c909639f7a2be10d003c876fb3a` are included. Exact-head CI passed; independent non-author review remains required. The PR remains Draft.

## Behavior

- The audited Git release-control file is evaluated twice from the immutable audited base before merge. Each evaluation fetches its checker and gate helper from that same base, reads the control file twice, then compares `main` after the second file read. Any mismatch or read/parse doubt fails closed.
- The Cloudflare Worker is now a temporary, read-only reversed shadow. Only a validated explicit freeze/HOLD refusal can add a block. Worker clear, unavailable, malformed, unauthorized, or mismatched responses never grant authority.
- A dedicated status-only App token first writes and reads back a failure status on the exact head, invalidating any older same-head authorization. Success is published only after gate 1. Cleanup is armed before the success POST and always writes/read-backs failure unless the exact audited-head merge is verified.
- Protected-path handling covers the new gate and Worker-shadow helpers. The existing S3a rule keeps this path owner-merged after exact-head CI and independent review.

## Local evidence

- Focused synthetic/workflow contract suite: 77/77 passed.
- Workflow action input and pin validation: passed.
- Workflow authority map: passed (57 workflows).
- Embedded Bash syntax: passed (17 steps); workflow YAML and `git diff --check` passed.
- AIPOS YAML, work-order provenance, drift, and cross-AI conformance: passed.
- Safety architecture, safety invariant coherence, architecture graph, surface governance, research architecture, repository portability, and platform-independent test validators: passed.
- The dispatch-only rehearsal evidence remains the earlier GitHub run `46138334043`, `PASS cases=32`; it did not exercise canonical workflow glue or status writes.
- A full dependency install and `validate:full` were not run in this environment. No actual release workflow, GitHub status mutation, Worker request, Cloudflare deployment/promotion, host action, or artifact access was performed.

## Windows CI portability fix

- Before the fix, exact PR head `191ed7343a77818c41591a0c72d7960efd8df897` had 7 failed checks (`test`, four `coverage-core` shards, `coverage-ui-e2e`, and `validation`). The common failure was `tests/canonical-release-authorization-contract.test.js`: its workflow-block regex assumed LF, while Windows CI read the YAML with CRLF. The workflow itself still contains explicit release-job permissions; no permissions or production workflow code were changed.
- `tests/canonical-release-authorization-contract.test.js` now normalizes CRLF to LF before applying its existing contract assertions.
- The focused suite passed 62/62 on Node 24.22.3. A separate synthetic CRLF-workflow fixture passed the contract test 3/3.
- Workflow authority map, action inputs, action pins, AIPOS provenance, AIPOS drift, cross-AI conformance, repository portability, platform-independent test checks, and `git diff --check` passed. AIPOS YAML validation could not start because `js-yaml` is absent; no dependencies were installed because the work environment had only about 226 MB free. Exact-head CI after the fix is pending.
- The current main SHA was `5fa9df410425da9d46b28b1bdc35c625befa6660`; this branch's merge base remains `ac8e78e05a53e2e68689840126015e4edfef955b`. The test-only fix does not alter the release workflow or its protected behavior.

### Follow-up Windows CI result

- Exact PR head `c2b49402a1fe6cedfc56f199395311f24b941d64`, CI run `48304428161`: Preflight passed (including Node 24 and AIPOS YAML validation over 954 files), as did Typecheck. `coverage-core-0..3` and `coverage-ui-e2e` failed in `Build` because `tests/release-control-authority-workflow.test.js` also assumed LF delimiters when extracting workflow steps. The dependent `validation` and aggregate `test` jobs consequently failed. No artifacts were opened.
- The second test-only fix normalizes CRLF in that workflow fixture before extracting run blocks. The full focused suite passed 62/62; a synthetic CRLF fixture passed both workflow contract tests 8/8. The final-head CI result is pending.

### Full coverage regression follow-up

- Exact PR head `835e3c7bcc473f1af303eae87aa8fe0699e00385`, CI run `48305636759`: validation passed; `coverage-core-0/1` and `coverage-ui-e2e` passed; exact-head Actual PAPER Public-Market Runtime Evidence run `48305636724` passed. `coverage-core-2/3` found stale tests after S3b changed the canonical Release workflow contract.
- `tests/audit-authorization-reread-retry.test.js` sliced its expected step through a removed legacy step name, then scanned unrelated merge-step `|| true` commands. It now ends the slice at the next workflow step.
- `tests/release-authority-single-engine.test.js` treated the dedicated App token's `permission-contents: write` as job-level `GITHUB_TOKEN` authority and expected legacy authorization step names. It now checks the job-level permissions block and current invalidation, authorization, and revocation sequence. The release workflow and authority code were not changed.
- Reproduction before fix: the two files yielded 4 failures / 15 tests on Node 24. After the fix, the focused ten-file suite passed 77/77 and a synthetic CRLF fixture passed the four affected contract files 23/23. Final exact-head CI is pending; no artifacts were opened.

### Final exact-head CI

- Exact PR head `76cd7d77cd7546453a17377199d9ece56913efd4`: all six workflows completed successfully — CI `48307965866`, Actual PAPER Public-Market Runtime Evidence `48307965789`, Activation `48307965916`, Transport `48307965891`, Capability `48307965854`, and Broker `48307965872`.
- CI validation, UI/E2E, all four core coverage shards, aggregate coverage, and final test passed. The optional causal regression contract and attestation jobs were skipped.
- The exact-head Actual PAPER workflow passed. Its artifacts and logs were not opened.
- Independent non-author review remains pending. No workflow was manually re-run; no status mutation, Worker request, deployment, promotion, host action, or artifact access occurred.

## Remaining gates

1. Open and keep the PR Draft.
2. Exact-head GitHub checks passed at `76cd7d77cd7546453a17377199d9ece56913efd4`; this documentation update creates a successor head, whose automatically triggered checks must also complete.
3. Obtain independent non-author review of the exact final PR head.
4. Owner performs the protected-path hand merge and restores the previous branch protection settings.
5. Owner reviews the first normal post-switch audit run and confirms no Cloudflare deployment or promotion ran.

S4 remains separate: do not delete Cloudflare workflows, code, or secrets until the reversed-shadow period has at least 20 additional decisions and the owner confirms the Worker is no longer used.
