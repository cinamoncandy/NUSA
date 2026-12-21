# Alpha Gauntlet boundary gap handoff

Work order `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`, branch `codex/wo-research-20261130-alpha-lab-p1-p3`, base `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`.

Partial local P1 work adds an optional fixed number of excluded candles at each training/validation/test boundary in the existing walk-forward runner. The independent verifier rebuilds the same requested boundaries and checks the recorded gap. Omitting the option preserves the previous zero-gap behavior. This is chronological separation, not label-aware purging or a verified embargo. It does not reserve a final holdout, implement realistic fills, or complete the common evaluator.

Draft PR #3456: https://github.com/cinamoncandy/NUSA/pull/3456. It was opened at `1fcc147bd1659f1f6ae254d2f9b3398cec8970c1`; exact-head checks were still pending when this handoff update was prepared. Recheck CI against the current PR head after any follow-up commit, and obtain independent review before reliance.

TypeScript compilation and 50 synthetic windowing, fixture, verifier, request, aggregate and selection tests pass, including a complete gap-enabled run and a test that changes excluded candle prices without changing that window's result. Scoped ESLint and all 19 Alpha Lab screen tests pass. Full pnpm preflight passes with 911 tracked YAML files and 819 work-order statuses. Preflight and screen tests required sandbox escalation after child-process EPERM. The strict YAML validator was separately invoked on the tracked-file list plus the untracked state entry and passed 912 files. No market or sealed data was accessed.

Continue P1 using the existing evaluator, validate label information intervals and holdout access explicitly, and implement the remaining cost, fill, correction, ledger and baseline requirements under this work order. Independent non-author review is pending. PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, liveAuthority NONE and productionMutationAllowed false remain in force.
