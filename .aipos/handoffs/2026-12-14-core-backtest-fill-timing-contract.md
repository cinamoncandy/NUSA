# Core backtest fill timing contract handoff

## Scope

Work order: `WO-CORE-20261214-BACKTEST-FILL-TIMING-CONTRACT`  
Branch: `codex/wo-core-20261214-backtest-fill-timing-contract`  
Base: `main` at `3a40caae9a23c5c0272bf16a30510c5a192ed20d`

Draft PR: https://github.com/cinamoncandy/NUSA/pull/3566

Initial reviewed head: `4df0c5a36cf393d19ec2c44d25be663f0b2733e8`

## Implemented

- Core DSL report schema v2 identifies `NEXT_OBSERVATION_CLOSE_V1` in report and optimizer run IDs.
- Close-derived entry and exit decisions fill at the next supplied observation close with configured slippage and fees. Stop, target, and timeout triggers are observed from completed candle data and scheduled for the next close.
- A position opened at an observation close cannot be stopped or targeted from that same candle's earlier OHLC. A position closed at a close does not reopen on the same observation.
- Terminal entry/exit signals remain `UNFILLED/NO_NEXT_OBSERVATION`; there is no fabricated terminal liquidation.
- Serialized reports reject legacy or inconsistent timing metadata. PAPER-only, zero-authority, Risk and promotion boundaries remain unchanged.

## Validation

- Focused Core, optimizer, Cloud evaluator, and report tests: 28 passed using a temporary TypeScript source loader, including same-close re-entry prevention.
- Extended changed-contract regression set: 82 tests passed. It includes AI evaluation, Cloud research experiment/orchestrator, mobile progress, and gap-fill health tests.
- `pnpm run preflight`: passed.
- Architecture and safety checks: passed.
- TypeScript compiler API no-emit check: passed for 1496 files.
- `git diff --check`: passed.
- Exact-head CI at `1c2a45a9cdbfd6a02fd73cd66612b4c624140e71` exposed two fixture/assertion assumptions: AI evaluation windows were too short to yield delayed fills and exits, and the orchestrator test counted pre-recovery inconclusive observations as completed durable failures. Both were reproduced and corrected locally; the extended affected test set passed afterward.
- Corrections are on PR head `7c109b8494249a646aa9fb54c201dfb3c5575a48`; its exact-head GitHub checks were queued at handoff.
- The standard `tsc` CLI tried writing the repository-wide `dist` tree and hit workspace disk exhaustion. Generated `dist` output was removed; the compiler API check was used to validate types without writes.

## Authorized test-only follow-up

On 2026-12-14, the repository owner explicitly authorized a narrow test-only remediation in PR #3546, recorded in the active Core work order scope_amendment. Only tests/research-experiment-composition.test.js and tests/research-experiment-orchestrator.test.js may change, to provide valid next-observation positive fixtures and correct bookkeeping expectations. Evaluator refusal guards and production evaluator/coordinator code remain untouched. This authorization does not permit either PR to merge without required checks and independent review.

## Merge hold

PR #3546 (`fix(research): fail closed on non-executable backtest metrics`) remains Draft, behind `main`, with required CI failures. Keep this work Draft and blocked from merge until the Cloud evaluator's fail-closed guards are merged or independently verified on `main`. Do not grant candidate-ranking authority based on this Core change alone. Request a fresh independent review and exact-head CI after opening the Draft PR.

No deployment, order activation, production mutation, live authority, or protected-main merge was performed.
