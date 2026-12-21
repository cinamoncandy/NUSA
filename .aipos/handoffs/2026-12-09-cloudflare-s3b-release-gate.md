# S3b release gate handoff — 2026-12-09

## Result

Before this review-policy amendment, Draft PR [#3504](https://github.com/cinamoncandy/NUSA/pull/3504) was at `33c6b1eaffb3a92401a11b9a761c5519fba02440` against base `5f6869a733331558b905dc0d4e58147153c552e4`. That exact head had 13 passed checks and two optional causal checks skipped. The first Actual PAPER runtime attempt failed closed on `PAPER_ORDERBOOK_UNRECONCILED`; the failed job's second attempt passed. This documentation-only amendment creates a successor head; its exact-head checks must complete after publication. The owner replaced the work-order non-author GitHub review criterion with a fresh independent AI review report on the final published HEAD plus explicit owner confirmation. Both remain pending. The App-only main update rule is also unapplied/unverified. The PR remains Draft.

## Behavior

- The audited Git release-control file is evaluated twice from the immutable audited base before merge. Each evaluation fetches its checker and gate helper from that same base, reads the control file twice, then compares `main` after the second file read. Any mismatch or read/parse doubt fails closed.
- The Cloudflare Worker is now a temporary, read-only reversed shadow. Only a validated explicit freeze/HOLD refusal can add a block. Worker clear, unavailable, malformed, unauthorized, or mismatched responses never grant authority.
- A dedicated status-only App token first writes and reads back a failure status on the exact head, invalidating any older same-head authorization. The successor candidate publishes success only after gates 1 and 2 and the final PR/head/base/label recheck. Cleanup is armed before the success POST and attempts to write/read back failure unless the exact audited-head merge is verified.
- Protected-path handling covers the new gate and Worker-shadow helpers. The existing S3a rule keeps this path owner-merged after exact-head CI and the current independent review evidence gate: a fresh AI report plus explicit owner confirmation.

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
2. The pre-amendment head `33c6b1eaffb3a92401a11b9a761c5519fba02440` had 13 passed checks and two optional causal checks skipped; the documentation successor's exact-head checks must complete after publication.
3. Obtain a fresh read-only AI review report on the exact final PR head from a session not used for implementation; record its SHA, scope, findings/evidence, tests, and limitations.
4. Owner reads and explicitly confirms the report. This is technical evidence, not an official GitHub review, and does not override any effective GitHub-required review.
5. Owner performs the protected-path hand merge as a time-bounded exception, verifies there is no stale success status or other merge in flight, and immediately restores the required branch protections and App-only rule.
6. Before normal Release use, owner reads back the App-only ruleset. Owner reviews the first normal post-switch audit run and confirms no Cloudflare deployment or promotion ran.

S4 remains separate: do not delete Cloudflare workflows, code, or secrets until the reversed-shadow period has at least 20 additional decisions and the owner confirms the Worker is no longer used.

## Read-only review follow-up (2026-12-09)

- The supplied review memo identified P1-1: success authorization appeared before the second Worker observation and gate. The successor candidate moves the dedicated token mint and success-status publication after gate 2, so a second-gate HOLD or failure cannot occur while the required context is green.
- P1-2 remains a merge blocker. GitHub commit statuses have no native expiration, and branch protection checks the context/state rather than binding it to the workflow run's `target_url`. The existing same-job cleanup is best-effort if GitHub rejects the failure-status write or the runner is forcibly terminated. Resolving this needs an owner-controlled merge restriction or a different authorization model; this work has not changed branch protection or broadened authority.
- The supplied memo did not result in an official PR review, and the reviewer identity was not verified as a non-author account. The exact-head non-author review gate therefore remains open.
- The successor still requires exact-head CI and independent review. No release dispatch, status write, Worker request, Ready transition, merge, deploy, or promotion was performed.

## Successor candidate validation

- Against predecessor HEAD `80130c6706b306d68ca76414409e95546c66fb3f`, the canonical Release workflow now mints the merge-capable App token and publishes success only after Worker observation 2, authoritative gate 2, and the final PR/head/base/label recheck. Focused contract tests assert this order.
- Local verification: the ten focused S3b suites passed 77/77; workflow action pin/input checks, authority-map validation (57 workflows), platform-independent test validation, repository portability, safety architecture/invariants, work-order provenance, cross-AI conformance, AIPOS drift, architecture-surface governance, PyYAML parsing, and `git diff --check` passed.
- `validate:full` remains unrun. Frozen-lockfile installation failed with `ERR_PNPM_ENOSPC` at 98% disk usage; the partial `node_modules` and temporary pnpm store were removed. No source-tree residue remains.
- P1-2 remains open: commit statuses have no native TTL and branch protection does not bind the required context to a workflow run. The existing cleanup cannot guarantee revocation after a rejected API write or forced runner termination. The GitHub App cannot read the branch-protection endpoint (403), and no settings were changed. Owner decision on merge-actor restriction or a different authorization model is needed before merge.
- Exact-head CI and an independently verified non-author review are pending for the successor. The supplied memo did not create an official review; the active account is the PR author.

## Current-run authorization follow-up

- Current PR #3504 HEAD before this follow-up was `9ef01a0130e37c01f1db17fa906e58b3b56992bc`, base `06432d3e2b900a6510adbd60be90456f9bc49571`; GitHub reported OPEN / Draft, mergeable, with six required workflows passing and no official PR reviews. The connected GitHub account is `cinamoncandy`, the PR author.
- The canonical Release workflow now exports the successful status id only after the exact-id readback succeeds. Its pre-merge recheck, bounded propagation wait, and each merge attempt require that same id to remain the latest `nusa/release-authorized` status, with the current run's target URL, exact status URL, success state, and `nusa-release-authority[bot]` creator.
- This is defense in depth for the canonical Release path. It cannot give commit statuses a TTL, stop a separate authorized manual merger from using a still-green context, or guarantee cleanup after API rejection/forced runner termination. The P1 merge-actor/authorization-model decision remains open.
- Read-only settings evidence: `/branches/main/protection` returned 403 through the connected GitHub credentials; `/rulesets` returned an empty list; the visible collaborator list contained only `cinamoncandy`. This does not prove the effective classic branch-protection settings or all installed-App permissions. No setting was changed.
- The PR remains Draft. No Ready transition, merge, deployment, Cloudflare action, workflow dispatch, or status mutation was performed. A fresh exact-head CI and a genuinely non-author review remain required after this follow-up is pushed; the official review cannot be submitted by the current author account.


## Owner-selected merge-actor direction (2026-12-10)

- The owner shortcut `ㅇ` authorized the recommended steady-state policy: only the installed `nusa-release-authority` GitHub App may update `main` through PR merges.
- Enforcement design: a separate `main` repository ruleset with `Restrict updates`; the only bypass actor is the App, configured `For pull requests only`. Keep the existing classic required-PR rule, `nusa/release-authorized` required status, and no-bypass protection separate and unchanged. The canonical workflow already uses the dedicated App token for the merge API; `tests/release-authority-single-engine.test.js` checks this.
- GitHub settings are not changed by the agent. `GET /branches/main/protection` returned 403 through the connected integration; `/rulesets` returned no visible rules. The setting remains unapplied/unverified, so P1 is still open until the owner reads back the effective rule.
- PR #3504 is itself excluded by the S3a protected-path rule. It remains a one-time owner-controlled bootstrap exception: after final exact-head CI and independent review, verify no stale successful `nusa/release-authorized` status on this exact head, ensure no other merge is in flight, record the narrow temporary settings window in the PR, merge only #3504, then immediately restore required PR/status/no-bypass protections and the App-only update rule. If enforcement cannot be configured or verified, do not use S3b; the owner must choose another authorization model.
- No settings change, Ready transition, review, merge, release dispatch, commit-status mutation, Worker request, Cloudflare action, or deploy was performed.
- Current verified GitHub state before this documentation follow-up: PR #3504 OPEN / Draft, head `66b3a5a9295e396c10a25e9d684eac241dda9ca3`, base `06432d3e2b900a6510adbd60be90456f9bc49571`. The PR body still describes owner hand-merge and must be synchronized after local validation.
- Before publication, latest `main` `5f6869a733331558b905dc0d4e58147153c552e4` was fetched. Its nine changed paths do not overlap the four local policy-record paths. The main commit was merged into the existing branch without conflicts as merge commit `2d9734e2943915156d3bdc5c76cac38e14aedb07`; focused regression and exact-head checks must be rerun on the published successor.

## Owner-approved independent AI review fallback (2026-12-10)

The owner approved this amendment after confirming that no separate eligible GitHub reviewer is available. A fresh read-only AI review session that did not implement the changes must review the exact final published PR HEAD. The report must identify the exact SHA, review scope, findings and supporting evidence, tests run or not run, and limitations. The owner must read the report and explicitly confirm it before the owner-controlled bootstrap merge.

This replaces the work order's internal non-author GitHub review criterion for PR #3504. It is not an official GitHub review and cannot override any effective branch-protection requirement. Earlier statements in this handoff that require a non-author official review are historical and are superseded by this section. The report, owner confirmation, exact-head checks for the documentation successor, and App-only ruleset readback are still pending. Re-read the published PR head and checks after pushing this amendment.
