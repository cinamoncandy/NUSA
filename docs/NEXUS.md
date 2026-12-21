# NEXUS (NUSA Execution and Intelligence System)

One page. NEXUS is AIPOS plus the execution functions that used to live only in chat: checkpoint and resume, budgets, loop control, context, memory, measurement. It runs inside this repository, needs no server, and works the same for Claude and Codex. It grants no authority: PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY` are unchanged. Canonical TradePermission, Risk, protected branches, PR review, exact-head CI, independent Validator, Audit and Release remain the safety and integration controls. The separate PAPER writer lease is unchanged.

Entry point: `node scripts/nexus.js help` (each tool keeps its own arguments and exit codes).

**Daily use is two commands** (`node scripts/nexus.js flow ...`):

1. `start --run <id> --wo <WO-id> --steps a,b,c --tokens N --minutes N --retries N` creates the guarded run record, budget ledger, loop state, compiled context and the matching registry lessons.
2. `step --run <id> --step <s> -- <command...>` runs the command through every gate (resume gate, guard files, budget, loop), records the result, and charges a retry on failure. `report --run <id> [--append true]` shows the state and appends one measurement line to `.aipos/nexus/measurements.jsonl`.

A guarded run cannot be unguarded: deleting a ledger or loop file is refused (`GUARD_MISSING`) and removing the guards from the record breaks its seal. Commands run outside `step` are not guarded.

A `rebase` that moves the HEAD or the scope digest sends completed validation steps (a step id with a whole word `ci`, `verify`, `validate`, `test`, `check`, `audit`, `review` or `approval`, separated by `-` or `_`, for example `exact-head-ci` or `exact_head_ci`) back to PENDING and lists them in the rebase entry as `invalidatedSteps`: a check on the old code is not evidence about the new code, and a receiver of a handoff starts at that check again. Library callers may add nonstandard evidence step ids with `headBoundSteps`; this only extends automatic detection, never disables it. Steps that only did work (implement, merge, release) stay done.

| Tool | Layer | What it does | Doc or test |
|---|---|---|---|
| `flow` | EXECUTION | start and step: the two-command path that applies every gate and records measurements | `tests/nexus-flow.test.js` |
| `run` | RESILIENCE | sealed run record, resume gate (HEAD, branch, scope content, age), idempotent steps, handoff packet and `accept` | `docs/NEXUS_RUN_RECORD.md`, `tests/nexus-run.test.js` |
| `budget` | CONTROL | token, credit, minute, retry limits: ALLOW, WARN at 80%, STOP; `run begin` refuses on STOP | `tests/nexus-budget.test.js` |
| `loop` | CONTROL | STOP after the same attempt repeats 3 times or 12 iterations; advise a new approach when the same failure repeats on a changed workspace | `tests/nexus-loop.test.js` |
| `context` | INTELLIGENCE | work-order header plus scope files, smallest first, within a token budget; lists what was left out and why | `tests/nexus-context.test.js` |
| `registry` | MEMORY | verified lessons and skills with evidence files and a proof; searchable | `.aipos/nexus/registry.yaml`, `tests/nexus-registry.test.js` |
| `dream` | OPTIMIZER | recorded failures to UNVERIFIED candidates (registry entry, `test.todo` stub, note); never applied | `tests/nexus-dream.test.js` |
| `release-check` | ASSURANCE | did a host release run receive the intended SOURCE_SHA (read from the Build log) | `tests/nexus-release-check.test.js` |
| `release-need` | ASSURANCE | advisory: do the changes since the host SHA touch anything the host runs (conservative; unknown counts as required) | `tests/nexus-release-need.test.js` |
| `ship` | EXECUTION | waits for a PR to merge through the release path and prints the release SHA when ci.yml on main succeeded; `--ready` takes Ready once after one completed green CI run, never toggles draft while an audit exists for the head, never merges | `tests/nexus-ship.test.js`, measured in `docs/NEXUS_VALUE_2026-12-19.md` |
| `metrics` | ASSURANCE | lead time and CI failures per PR; baseline in `docs/NEXUS_BASELINE_2026-12-17.md` | `tests/nexus-metrics.test.js` |

The EXECUTION layer is `flow` on top of existing AIPOS work orders, Git branches and pull requests, and the protected release path. `scripts/lib/nexus-seal.js` is the single sealing code shared by run, budget and loop.

## Rules every tool follows

- Fail closed: a missing, corrupt, stale or unreadable input blocks; it never defaults to allow.
- Unknown is shown as unknown (UNMEASURED, null), never as zero.
- Limits and history are sealed; a hand edit is rejected, and a limit is not raised by re-creating the file.
- Dreaming output stays CANDIDATE; a model cannot promote its own output. Registry VERIFIED needs existing evidence and a proof.
- Independent validation is never claimed by the author. Only a fresh reviewer, the Audit job and the release path can.

## What is verified and what is not (2026-12-17)

Verified by tests in CI: every tool above, including a mock cross-checkout handoff (two real git clones, separate processes).

Not verified, still pending:

- A real Claude to Codex handoff and independent review (Codex credits exhausted; waits for Codex to return).
- Effect on productivity. Measurements started with the flow (`.aipos/nexus/measurements.jsonl`); real use began with this work, so there is no before and after yet.
- Token numbers are estimates; the Context Compiler has not been compared with real session token use.
- Before and after measurements beyond the 9-PR baseline: tokens, recovery time, repeated errors and conflicts have no data source yet.
