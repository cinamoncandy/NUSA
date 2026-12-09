# PAPER trade and position data contract — 2026-12-08

## Scope

Work order `WO-OPS-20261208-PAPER-TRADE-POSITION-DATA` adds optional, bounded fields to the existing authenticated GET-only `/api/paper-operations` contract. It does not add a route or any write action.

## Source-backed fields

- `positions[]` is projected from the canonical PAPER account's positive-quantity positions. It includes symbol, quantity, average entry price, mark price, and unrealized P&L. `openedAt` is omitted because the persisted position model has no open timestamp.
- `riskSummary.consecutiveLosses` is projected from the canonical Risk gateway's latest loss-limit observation and includes that observation's `evaluatedAt`. Other requested Risk values are omitted because the read path does not expose them as an authoritative summary.
- `closedTrades` is an empty array only when the account has no orders, fills, realized P&L, or open positions. Once execution evidence exists, it is omitted because no complete canonical trade-unit record is available.
- `strategyStats` is omitted. No server-owned closed-trade attribution source was found in the current read path.

The schema accepts optional fields for complete closed-trade and strategy-stat records so a future source-backed implementation can use the same contract. The current server does not synthesize those values from fills.

## Safety and validation

All fields remain display-only. No portfolio control, order endpoint, Risk policy, threshold, capital, permission, host action, or deployment changed. Contract tests use synthetic values only. The response limit is 512 KiB UTF-8. It was set to retain the existing 1,000 compact order/fill rows, which exceed 256 KiB in a synthetic sample; the new arrays are individually bounded.

## Current status

The source was previously recorded at code commit `0a515f185775fd543e311879d0526cc55f665691` on local branch `codex/wo-ops-20261208-paper-trade-position-data`, based on main `e393bd50504b9e8eaddac03c4ec301581e967363` (PR #3500 was merged into this main). In this task environment the original commit object and prior temporary worktree were unavailable. The exported patch with SHA-256 `e0943bf9f704dc8e371177123ed881ef96014e4d11547f20257417750116a1dc` applied cleanly to base `e393bd50`; its code snapshot was reconstructed as local commit `8095f2be8f0d1c3ea86fd5d4b7888d43de987150`. This is a new commit identity for the restored source tree, not a continuation of the missing local commit chain. The patch has no remote PR.

The prior environment recorded that original implementation commit `c92e8543ac0ea49d180ac6761b8c963c1c20f953` passed `node_modules/.bin/tsc -p tsconfig.json`, focused tests 21/21, preflight validators, `validate:full` constituent validators, and `git diff --check`.

A separate advisory review of the original implementation found that opt-in anonymous observation requests could receive the new account-level position and Risk fields. Follow-up commit `372f0f5a` keeps the established anonymous operations projection but removes `closedTrades`, `positions`, `riskSummary`, and `strategyStats` from that response. Authenticated `dashboard:read` responses still receive the new fields. The new tests verify both paths and keep malformed/wrong credentials rejected. A second advisory pass spotted that the field-set type was narrower than `Object.entries()` keys; commit `0a515f18` widens it to `ReadonlySet<string>`.

At prior source commit `0a515f18`, the four focused files passed 25/25 on Node 24.22.3. The test command used `NODE_PATH` to resolve `ws@8.23.0` from another local clone because that isolated worktree had no complete dependency installation. A strict TypeScript 5.9.3 check of the changed helper's generic and set types passed; `server.ts` transpilation diagnostics were 0; and `git diff --check` passed. The restored source commit `8095f2be` has not rerun those tests or type checks in this task environment.

A read-only advisory follow-up on the prior source commit `0a515f18` confirmed the anonymous redaction and `ReadonlySet<string>` typing fixes. The reviewer did not run tests or typecheck and did not submit an official GitHub review. Because this local workspace reconstructed the source patch under a new SHA, exact-head review of `8095f2be` remains pending.

A full TypeScript check after the privacy fix is still unverified. A frozen workspace install with its cache directed to a temporary directory passed the supply-chain lockfile check but failed with `ENOSPC`; the partial installation did not provide Node and workspace package typings, so the subsequent full `tsc` exited 2 with dependency-resolution errors. The partial generated `node_modules` was removed. An earlier `pnpm run build` stopped before compilation because the environment's pnpm user-data directory could not be created. `pnpm run validate:full` was not invoked as a wrapper; the constituents passed at the original implementation commit, not at the follow-up commit.

The app-specific `node_modules/.bin/tsc -p apps/mobile/tsconfig.json --noEmit` check was also attempted and is blocked because the available linked `node_modules` does not contain `@react-native-community/blur@4.4.1`. Both `apps/mobile/package.json` and `pnpm-lock.yaml` already declare/pin it under Claude-owned `WO-UI-20261208-SHELL-NAV-ICON`; no mobile source or dependency files were changed here, and its Android build proof belongs to that work order.

The validator check was done in the isolated clone. Its shared object store initially lacked several historical commit objects; GitHub compare confirmed the recorded AIPOS base commit is an ancestor of current main, and a commit-only filtered history cache completed the local ancestry check without changing the user's `/workspace/NUSA` checkout.

No production account, live host, or real order was accessed; no device UI verification was performed. The current remediation is open Draft PR #3501, based on `e393bd50504b9e8eaddac03c4ec301581e967363`, with implementation commit `949aa0f6ad0449c8b6db708a18f606028725da31`. Exact-head GitHub CI run `48215482305` passed, the focused PAPER operations suite passed 36/36, and the scheduler source-contract test passed 3/3. A read-only non-author reviewer returned `PASS_WITH_NOTES` with no new findings; no official GitHub review was posted. Full TypeScript compilation exits 2 only for existing missing React/AsyncStorage declarations and downstream mobile diagnostics; changed Cloud/contracts files had no diagnostics. The Actual PAPER workflow status passed, but its artifact and account data were not opened. PR remains Draft; no Ready transition, merge, or deployment occurred. Keep the app-side parser/screens under its separate work order and preserve PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED.

## Codex review remediation — 2026-12-09

The attached patch was fetched and checked against its declared base `e393bd50504b9e8eaddac03c4ec301581e967363`; `git apply --check` passed and the patch was applied in an exact-base worktree. GitHub `main` currently points to this same SHA. Read-only searches found no matching remote branch or PR. The attached file SHA-256 is `5b0a37cfe0476a87443524ab5ff378ceb221481f5e2dbdba3d29637fac08ac72`; the embedded `source_patch_sha256` above is historical metadata from the prior source export and differs from the attachment digest.

The two advisory P2 findings were fixed: `generatedAt` now derives only from source timestamps (dashboard, heartbeat, canonical Risk evaluation), and an oversized response first omits optional new projections, then trims only the oldest orders to fit the 512 KiB limit. The P3 position-overflow case now omits that optional projection instead of failing the endpoint; a test also covers the runtime Risk-summary mapping. Server-side order history is capped to the newest 1,000 rows.

Validation on exact base plus the attached patch and remediation: contract tests 20/20, runtime/HTTP tests 6/6, anonymous-wiring tests 2/2, anonymous-credential tests 2/2 (30/30 total); `git diff --check` passed; work-order provenance passed. Full TypeScript emit exited 2 only for existing missing `react` and AsyncStorage types/implicit-any diagnostics under `apps/mobile`; no diagnostics were reported in changed cloud or contract sources. The strict AIPOS YAML validator reached its `git ls-files` subprocess but sandbox policy returned `EPERM`, so strict YAML validation remains unverified here.

Historical checkpoint, written before PR publication: the exact-base candidate code was committed locally as `601742c60362cff2852ab0e6de08161b2a44dfa6` on branch `codex/wo-ops-20261209-paper-trade-position-data-p2-remediation` and was unpublished at that checkpoint. This was superseded when the candidate was published as PR #3501. The current PR state and later review/remediation are recorded below.

## Latest review and remediation — 2026-12-09

The owner supplied an independent read-only review of PR #3501 at HEAD `7c7154cd404e83b63f6b310303ec3858b44b775d`, base `e393bd50504b9e8eaddac03c4ec301581e967363`. It returned `REQUEST_CHANGES`: P2 freshness masking by the 2-second process heartbeat; P3 tied-timestamp order recency and stale AIPOS provenance; P4 anonymous denylist future-field exposure and unreproducible test totals. The earlier `PASS_WITH_NOTES` applies only to its earlier reviewed HEAD and is superseded for current review status. The supplied review is advisory, not a GitHub review, Audit, or Release approval.

Implementation commit `d3d07d072` fixes the freshness source, keeps newest source orders through timestamp ties and payload trimming, and changes anonymous operations output to an explicit public-field allowlist. Regression coverage includes a stalled runtime projection while the heartbeat advances, tied order timestamps, payload trimming, and an unknown future field. The operations/privacy test set plus scheduler source-contract suite passes **36/36** with command `NODE_PATH=/workspace/NUSA/node_modules node --test tests/personal-paper-operations.test.js tests/p8-open-representative-position.test.js tests/anonymous-paper-observation-wiring.test.js tests/cloud-anonymous-observation-no-credential-downgrade.test.js tests/paper-auto-runtime-contract.test.js`.

Pre-publication checkpoint: PR #3501 was OPEN/DRAFT at `7c7154cd`; implementation successor `d3d07d072` was local and had no exact-head CI or fresh review. The 36-test result was local at the implementation contents; it did not replace exact-head CI. TypeScript emit exits 2 only for existing missing React/AsyncStorage mobile declarations and dependent implicit-any diagnostics; no diagnostics were reported for changed Cloud/contracts files. `pnpm run build` could not start because the package manager attempted dependency setup and failed to open its store database; direct preflight validators, AIPOS provenance/drift and safety architecture validators passed. No production account, host, market feed, PAPER artifact, order, deployment, or live authority was used.

## Publication checkpoint — 2026-12-09

The implementation and AIPOS review reconciliation were published non-force to the existing PR #3501 branch. Publication commit `033c1cc7337e9e039cf816da6178ce5f2a8c747e` contained the implementation `d3d07d072` and review evidence. GitHub confirmed PR #3501 remained OPEN/DRAFT, mergeable, and based on main `e393bd50504b9e8eaddac03c4ec301581e967363`. Exact-head CI runs on `033c1cc7` then started: CI `48232670537` and Actual PAPER, broker, LIVE guard, and Linux host-control companions were in progress; two auxiliary rehearsal/transport checks had succeeded. These runs are historical for the subsequent state-only reconciliation commit. The previous exact-head CI run `48217932355` applies only to old HEAD `7c7154cd`. No fresh independent review exists for the successor. No Ready transition, merge, deployment, artifact access, or production action occurred.
