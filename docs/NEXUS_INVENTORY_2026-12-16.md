# NEXUS inventory of the existing AIPOS (2026-12-16)

Scope: step 1 of the NEXUS master instruction (existing implementation survey and classification). Read-only facts from main `30f189eb`. No behaviour change. Safety is unchanged: PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, Canonical TradePermission, WIP/Lease, independent Validator/Audit/Release. Independent validation is not claimed by this document.

## 1. What exists (counted from the repository)

| Area | Where | Size now |
|---|---|---|
| Work orders (task contracts) | `.aipos/work-orders/WO-*.yaml` | 863 files (UI 171, OPS 171, RESEARCH 107, LEARNING 88, PAPER 48, ISSUE 45, AUTOPILOT 39) |
| State (execution records) | `.aipos/state.yaml`, `.aipos/state.d/*.yaml` | 112 per-entry files |
| Handoffs | `.aipos/handoffs/*.md`, contract `.aipos/AI_HANDOFF_CONTRACT.md` (113 lines) | 109 files |
| Evidence | `.aipos/evidence/` | completion JSON per work order and run records |
| Maps | `.aipos/{architecture,module-map,runtime-map,release-map,dependency-graph,...}` | generated or hand-kept |
| Current truth | `scripts/generate-aipos-current-truth.js` (`pnpm run aipos:truth`) | generated on read, not committed |
| Ownership lease | `scripts/github-wip-lease*.js`, `scripts/lib/github-wip-lease.js` (534 lines) | encrypted compare-and-swap state on a GitHub ref; request/receipt, epoch, key-loss migration |
| Validators | `scripts/validate-aipos-{yaml,drift,evidence,work-order-provenance,cross-ai-conformance}.js` | run in `validate:full` and CI |
| State tooling | `scripts/aipos-state-{insert,reconcile}.js`, `aipos-work-order-{index,paths,status}.js`, `aipos-archive-work-orders.js` | |
| Release control | `scripts/release-control-*.js`, `release-*.js`, `.github/workflows/autopilot-deterministic-audit-release.yml` | audit then release job, bot merge |
| Role model | `AGENTS.md`, `docs/CLAUDE_CENTERED_OPERATING_MODEL.md`, `docs/NUSA_CORE_MASTER_INSTRUCTIONS.md` | |

Finding: no separate development "Harness" system exists in the repository. The files named `*-harness.js` (paper runtime evidence, restricted-live readiness, venue conformance) are trading and research verification tools, and the CI step "Operational evidence harness" is a test. The master instruction says AIPOS and Harness must be merged; what "Harness" refers to must be fixed by the owner before step 3 (see section 5).

## 2. Mapping to the seven NEXUS layers (reuse first)

| Layer | Already in AIPOS | Missing |
|---|---|---|
| CONTROL | `aipos.yaml`, work orders, lease, `AGENTS.md` policy, safety invariants | none structural |
| INTELLIGENCE | recovery steps, `context.md`, `context-cache.md`, role split | task decomposition and minimal-context compiler are manual |
| EXECUTION | plain CLI scripts, CI | no run loop; every step is typed by hand |
| RESILIENCE | handoff files, state.d entries, lease epoch, key-loss recovery | no step checkpoint, no resume, no replay record, no idempotency key for repeated steps |
| MEMORY | handoffs, decisions, evidence, `known-limitations.yaml` | no retrievable failure memory or skill list |
| OPTIMIZER | none | cost, token and time are not measured per task |
| ASSURANCE | validators, audit/release workflows | stays as is; NEXUS only links to it |

## 3. Classification

Keep as is (reuse): work orders, lease and its key-loss migration, validators, audit and release control, current-truth generator, handoff contract, evidence directory.

Integrate (one record instead of two): state entries (`state.d`) and handoff files hold overlapping facts (branch, SHA, next action). A single run record that both are generated from removes duplicate state management.

Improve: recovery reading order is long (AGENTS, CURRENT_TRUTH, state.d, work order, handoff, GitHub). A context compiler that prints only what a given work order needs would cut the first-hour cost of every session.

Add (new, small): step checkpoint with an idempotency key; resume from the last completed step; a failure memory file with a regression-test link; a per-task cost record.

Remove or park (needs evidence before removal): the 39 `AUTOPILOT` work orders and their workflows belong to the retired Autopilot (the master instruction forbids reviving it). Archive them with `aipos:archive` once nothing references them. Not done here.

Do not touch: Canonical TradePermission, Risk, WIP/Lease semantics, Validator/Audit/Release authority.

## 4. P0 order proposed (each item one draft PR, smallest useful slice first)

1. Step checkpoint and resume for repeated operations (idempotency key per step; atomic write; refuses to continue if the lease epoch changed). First user: the merge-wait, release-SHA check and post-release measurement sequence this repository runs by hand today.
2. Handoff packet generated from the run record (replaces hand-written next-action text).
3. Fault tests: kill mid-step and resume; duplicate step execution; lease loss; corrupted checkpoint; retry budget exceeded.
4. Lease fencing check inside the runner (read-only use of the existing lease; the lease implementation is not changed, and its state-recovery PRs are Codex-owned).

Measured baseline to compare against (from this repository's own history, to be recorded before step 1 ships): time from merge to release start, number of manual re-entries of the same step, number of failed releases caused by a mistyped input (7 on 2026-12-16).

## 5. Questions for the owner

1. What does "Harness" mean in the master instruction? Candidates: the Claude Code agent runtime (tools, permissions, hooks), `docs/CLAUDE_CENTERED_OPERATING_MODEL.md`, or something outside this repository.
2. Confirm the first slice (section 4, item 1) so the build can start on 2026-12-19 without a design round.
