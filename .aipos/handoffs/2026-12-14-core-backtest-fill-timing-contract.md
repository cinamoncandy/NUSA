# Core backtest fill timing contract handoff

## Scope

Work order: `WO-CORE-20261214-BACKTEST-FILL-TIMING-CONTRACT`  
Branch: `codex/wo-core-20261214-backtest-fill-timing-contract`  
Base: `main` at `db61e52761e24d3cf1d4f061328a0cec86c71fbf`

Draft PR: https://github.com/cinamoncandy/NUSA/pull/3566

Previous synchronized head: `0047d9afb44f7f3086e3658aea1509ae6e61c1a1` (included main merge parent `4a4d170e52b472768f74a2f05f4d30c290168201`). Main advanced to `db61e52761e24d3cf1d4f061328a0cec86c71fbf` with six non-overlapping mobile changes and a mobile work order; the latest-main merge completed without conflicts. The new branch head requires fresh exact-head CI and review.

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

PR #3546 (`fix(research): fail closed on non-executable backtest metrics`) merged into `main` at `4a4d170e52b472768f74a2f05f4d30c290168201`, satisfying the dependency. The first main sync had one merge conflict in `tests/research-experiment-orchestrator.test.js`; resolution retained main's fail-closed evaluator refusal path and the Core branch's completed-outcome assertion. One terminal-signal expectation was aligned to main's `NO_FILLS` result. The root TypeScript no-emit check passed and focused Core/optimizer/Cloud tests passed 31/31 at prior head `0047d9...`. Latest main `db61e527...` merged cleanly; CI run `49331133205` had been in progress at the prior head. Obtain fresh exact-head CI and independent review before marking #3566 ready.

No deployment, order activation, production mutation, live authority, or protected-main merge was performed.
