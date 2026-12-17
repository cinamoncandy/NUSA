# NEXUS (NUSA Execution and Intelligence System)

One page. NEXUS is AIPOS plus the execution functions that used to live only in chat: checkpoint and resume, budgets, loop control, context, memory, measurement. It runs inside this repository, needs no server, and works the same for Claude and Codex. It grants no authority: PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY` are unchanged, and Canonical TradePermission, Risk, WIP/Lease and the independent Validator, Audit and Release path are not touched.

Entry point: `node scripts/nexus.js help` (each tool keeps its own arguments and exit codes).

| Tool | Layer | What it does | Doc or test |
|---|---|---|---|
| `run` | RESILIENCE | sealed run record, resume gate (HEAD, branch, scope content, age, lease view), idempotent steps, handoff packet and `accept` | `docs/NEXUS_RUN_RECORD.md`, `tests/nexus-run.test.js` |
| `budget` | CONTROL | token, credit, minute, retry limits: ALLOW, WARN at 80%, STOP; `run begin` refuses on STOP | `tests/nexus-budget.test.js` |
| `loop` | CONTROL | STOP after the same attempt repeats 3 times or 12 iterations; advise a new approach when the same failure repeats on a changed workspace | `tests/nexus-loop.test.js` |
| `context` | INTELLIGENCE | work-order header plus scope files, smallest first, within a token budget; lists what was left out and why | `tests/nexus-context.test.js` |
| `registry` | MEMORY | verified lessons and skills with evidence files and a proof; searchable | `.aipos/nexus/registry.yaml`, `tests/nexus-registry.test.js` |
| `dream` | OPTIMIZER | recorded failures to UNVERIFIED candidates (registry entry, `test.todo` stub, note); never applied | `tests/nexus-dream.test.js` |
| `release-check` | ASSURANCE | did a host release run receive the intended SOURCE_SHA (read from the Build log) | `tests/nexus-release-check.test.js` |
| `metrics` | ASSURANCE | lead time and CI failures per PR; baseline in `docs/NEXUS_BASELINE_2026-12-17.md` | `tests/nexus-metrics.test.js` |

The EXECUTION layer is not a separate tool: it is the existing AIPOS work orders, WIP/Lease and the release path. `scripts/lib/nexus-seal.js` is the single sealing code shared by run, budget and loop.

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
- Use on a real release or work run end to end. The budget and loop guards read files that no real run has written yet.
- Token numbers are estimates; the Context Compiler has not been compared with real session token use.
- Before and after measurements beyond the 9-PR baseline: tokens, recovery time, repeated errors and conflicts have no data source yet.
