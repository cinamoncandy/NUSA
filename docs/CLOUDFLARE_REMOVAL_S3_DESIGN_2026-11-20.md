# Cloudflare removal S3: design of the switch from the Worker's release check to the file in git (2026-11-20)

Status: DESIGN plus the S3b Draft implementation record below. This document does not authorize Ready, merge, deploy, or promotion. Follows `docs/CLOUDFLARE_REMOVAL_S2_DESIGN_2026-11-19.md` (S2 shadow merged as #3204). Phase S3 of `docs/PROPOSAL_SIMPLIFICATION_2026-11-14.md`.
Safety unchanged: PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`, Release=HOLD, orders OFF.

## 1. Where S2 stands (read 2026-11-20)

- Evidence count: 14 identical CLEAR decisions (`docs/FINDINGS_2026-11-20.md` section 1: 14 runs, 28 shadow lines) at the time of #3220, then 7 more read from the job logs on 2026-11-20 (#3221, #3222, #3223, #3225, #3224, #3226, #3227), all `match=true` on both checks, no HOLD, no mismatch, no `match=na`. These 7 are recorded only in this document. The lines of #3228 and #3229 were not read. Total at least 21, the bar is 20. One audit run failed (#3223, a transient failure, no shadow line) and does not count; the same PR passed on its re-run, which does.
- The bar also asks for at least 3 PRs that touch workflows or release paths. The docs define no path list; on 2026-11-20 the owner agreed ("그래") to read it as "changes `.github/workflows/**`". Four PRs qualify (#3217, #3223, #3226, #3228, all `oracle-host-diagnose.yml`); this list was made from the PR file lists on 2026-11-20 and is not in the repository elsewhere. Counting launcher or deploy files would add two more but is not used.
- What the count does not show: every decision was CLEAR. No HOLD and no freeze was ever present, so the replacement has never been seen refusing anything. The rehearsal of section 3 is therefore required, not optional, before the switch.

## 2. What S3 changes

Two things, in this order, each its own PR:

1. **S3a, the gate files are protected (no change of authority).** The audit workflow refuses to auto-merge a PR that touches `config/release-control.json`, `scripts/release-control-check.js`, `scripts/release-control-path-rule.js`, the audit workflow file or `CODEOWNERS` (a tested, fail-closed path step, S2 section 3.1; PR #3232). The Worker stays authoritative. Until S3a is on main, a PR that edits `config/release-control.json` could still be auto-merged under the Worker, so nothing else may touch those files before S3a is merged and its first real audit run has been read. S3a itself merges through the old audit (the rule is not live before it is on main); everything after it that touches a protected file is merged by the owner by hand (section 6).
2. **S3b, the switch.** The replacement becomes the authoritative check; the Worker call stays for a while as the non-gating shadow (the roles reversed), so a disagreement is still printed and counted. This PR changes the merge path itself, so it is merged by the owner by hand after exact-head CI, the rehearsal, and the independent review evidence required by the current work-order decision. Nothing else (Worker, Durable Object, the five Cloudflare workflows, `apps/autopilot`) is touched; they are removed in S4, never in S3.

## 3. Rehearsal before S3b (each case must fail the merge, never pass it)

Run on a throwaway branch or a dispatch-only copy of the workflow, never on a real merge, with the replacement as the authority:

| # | Case | Expected |
| --- | --- | --- |
| 1 | the file cannot be read from the audited base (404, API error) | refuse |
| 2 | invalid JSON, an unknown or missing field, a wrong type, a duplicate key, a BOM or odd whitespace, a directory or symlink at the path | refuse (the S2 checker keeps the last of two equal keys, as JSON.parse does; the S3b gate refuses any repeated key instead, `FILE_DUPLICATE_KEY`, so an earlier HOLD cannot be hidden) |
| 3 | `globalReleaseFreeze` true | refuse |
| 4 | `holdState` active | refuse |
| 5 | a safety fact missing or changed (`liveAuthority`, `productionMutationAllowed`, `aiAuthority`) | refuse |
| 6 | HOLD set between the first and the second read | refuse at the second read |
| 7 | the PR head holds a CLEAR file while the audited base holds HOLD (a PR must not clear itself) | refuse |
| 8 | the answer for another PR number, head or base | refuse |
| 9 | stale base: the PR base lags main and a HOLD or freeze was merged to main after it | refuse (the audit requires the audited base to equal the current head of main: `current_base == current_main` in the audit job and the re-check in the release job, `autopilot-deterministic-audit-release.yml`) |
| 10 | HOLD cleared between the two reads | the first blocked read stops the gate and a re-run reads fresh; a clear after the first read cannot pass without the second read (`scripts/release-control-gate.js`, case 10 test) |
| 11 | two audits of the same PR at once, or a re-run after a new HOLD | each run reads on its own; an old `nusa/release-authorized` status is revoked or expires and cannot carry over (read the revoke steps in the workflow and check them) |
| 12 | after the switch: the Worker unreachable, or the Worker says HOLD while the replacement says CLEAR | the replacement decides; the disagreement is printed. During the reversed-shadow period a Worker HOLD also refuses (the stricter option), so a disagreement can only block, never release. Decided here so it is not left open |

The dispatch-only rehearsal output (the printed lines, no secrets) is recorded in `docs/RELEASE_CONTROL_REHEARSAL_EVIDENCE_2026-11-28.md` before S3b is merged. A refusal case that passes is a bug in the replacement and stops S3b. This rehearsal does not exercise the canonical workflow glue or status writes; those require local workflow-contract checks before S3b and observation of the first normal post-switch audit run.

## 4. Why it is safe to try, and what can go wrong

- The file is read from the **audited base**, so a PR cannot clear its own gate; with the path rule, it cannot edit the gate and merge itself either.
- Fail closed everywhere: any doubt means the merge stops. The cost of a wrong refusal is a blocked merge that the owner can see and fix; the cost of a wrong clearance would be an unchecked release, so the design accepts false refusals and no false clearances.
- Residual risk: the Worker's freeze lives in its deployed configuration, which a main merge can currently redeploy, so today's freeze is not owner-only either. The file plus the path rule is stricter, but only as strong as branch protection and merge permissions. The owner and the agents act as the same GitHub account, so a label or comment cannot prove that the owner did something; the control is the path rule plus the owner's own merge under a relaxed protection.
- The release bot `nusa-release-authority` must keep merging normal PRs. The owner reads the first normal post-switch PR that goes through the new check (a docs-only PR is sufficient) and verifies the exact-head decision and absence of any Cloudflare deployment or promotion. That hosted run is post-merge evidence; it is not a prerequisite that can be embedded into the S3b PR before S3b itself is merged.

## 5. Freeze, rollback and who sets the freeze

- **Setting the freeze or a HOLD:** the owner edits `config/release-control.json` in a PR and merges it by hand (a protected path). The audit sees it only after that PR is on main. A freeze or HOLD merge needs no rehearsal and is allowed inside the release freeze window 2026-11-24T06:00Z..2026-11-28T06:00Z; it is the one S3 merge that is.
- **No other S3 merge or switch inside that window**; the owner merges S3b only when awake.
- **Rollback of S3b:** revert the one PR. A revert is itself a protected-path PR, so it also needs the owner's temporary relaxation of the protection and must not be done during the freeze. It is safe only while the Worker call stays in the workflow, which it does until S4. No data or host change is involved.
- **Each relaxation of the branch protection** is not recorded in git, so the owner (or the agent at the owner's word) writes the start and end time of every relaxation into the PR it was used for; the window should be as short as the merge itself.
- S4 (removal of the Worker and the five Cloudflare workflows) starts only after 20 further decisions with the roles reversed show no disagreement, and needs its own design and approval.

## 6. Owner decisions (2026-11-20: "권장대로 다 해" and "a로해")

1. Home of the HOLD and the freeze: the file `config/release-control.json`. ACCEPTED.
2. The path rule: a PR touching the protected paths is not auto-merged. ACCEPTED.
3. S3b is merged by the owner by hand after the rehearsal evidence, not by the bot. ACCEPTED.
4. Date: after the branch-protection record exists and outside the freeze window of section 5. ACCEPTED as the rule; no date is set.
5. The branch-protection consequence: the required status `nusa/release-authorized` applies to administrators too (`docs/CLAUDE_CENTERED_OPERATING_MODEL.md` line 62; the live setting is not readable by the agent), and a PR skipped by the rule gets no such status. A PR touching a protected file (including a revert of S3a, a fix to the rule, any change of the audit workflow, and S3b) is therefore merged only after the owner temporarily relaxes the branch protection for `main` in Settings and restores it afterwards. ACCEPTED by decision "a"; the protected list keeps the audit workflow file. No bypass of the required status is assumed.

## 6b. Rehearsal status (2026-11-20)

The decisions of the gate itself (cases 1-10 and 12, including the repeated key and the stale base) are implemented as a pure function `scripts/release-control-gate.js`. The dispatch-only rehearsal ran from main as GitHub run `46138334043` on 2026-11-28 and printed `RELEASE_CONTROL_REHEARSAL_RESULT PASS cases=32`; its output is recorded in `docs/RELEASE_CONTROL_REHEARSAL_EVIDENCE_2026-11-28.md`. It made no status write or merge.

## 6c. S3b Draft implementation status (2026-12-09)

Owner start word received: `S3b 시작`. Draft work is tracked by `WO-OPS-20261209-CLOUDFLARE-S3B-RELEASE-GATE` on branch `codex/wo-ops-20261209-cloudflare-s3b-release-gate`, based on main `ac8e78e05a53e2e68689840126015e4edfef955b`.

The candidate wires the Git file as the authoritative gate twice per release attempt. Each evaluation reads `config/release-control.json` twice from the immutable audited base, then compares the current main head. The gate and Worker-shadow helper are fetched from that same audited base. The existing Worker request remains read-only and can only add a validated explicit freeze/HOLD refusal; Worker clearance or unavailability cannot grant authority. A status-only App token writes and reads back a failure on the exact head before gate evaluation; success is published only after both gates and the final PR/head/base/label recheck pass. The always-run failure-status cleanup attempts to invalidate an unmerged authorization, but GitHub commit statuses have no native expiration; see the S3b handoff's P1-2 merge blocker.

The PR also protects `scripts/release-control-gate.js` and `scripts/release-control-worker-shadow.js` under the S3a owner-only path rule. The PR changes protected release paths, so it is intended for a Draft review and owner hand-merge after exact-head CI and the current independent review gate. No PR Ready transition, merge, Cloudflare deploy, Worker update, Cloudflare promotion, or S4 deletion has been performed by this implementation.

Local synthetic tests and static workflow checks cover the new wiring, including same-head authorization invalidation and failure cleanup. At exact PR head `76cd7d77cd7546453a17377199d9ece56913efd4`, all six required workflows passed: CI `48307965866`, Actual PAPER Public-Market Runtime Evidence `48307965789`, Activation `48307965916`, Transport `48307965891`, Capability `48307965854`, and Broker `48307965872`. CI validation, UI/E2E, four core coverage shards, coverage aggregation, and the final test passed; two optional causal checks were skipped. No artifact or workflow log was opened. The later AIPOS evidence-only successor must also pass exact-head CI.

These checks do not replace the first hosted release workflow run. After the owner hand-merges and restores branch protection, read that first real run and verify that the S3b workflow reached the Git gate and did not trigger Cloudflare deployment or promotion. S4 remains separate and blocked until the owner confirms the Worker is no longer used and the reversed-shadow period meets the 20-decision bar.

## 6d. Release merge actor decision (2026-12-10)

The owner instruction `ㅇ` authorized the recommended App-only steady-state main update policy for S3b. This supplements the 2026-11-20 hand-merge direction: the S3a path rule still routes protected-path PRs to a separately owner-controlled exception, while the App-only ruleset governs the normal steady-state main update path.

Before any normal post-S3b Release run, the owner must create/read back a repository ruleset targeting `main` with **Restrict updates** and the installed `nusa-release-authority` GitHub App as the only bypass actor, with **For pull requests only**. Keep the existing classic required-pull-request rule, required `nusa/release-authorized` status, and no-bypass rule separate and unchanged. The canonical Release workflow already performs its merge API call with the dedicated App token, and `tests/release-authority-single-engine.test.js` pins that wiring. The App-only ruleset must not be treated as proof that GitHub has applied it.

PR #3504 is itself protected by the S3a path rule, so it requires a one-time owner-controlled bootstrap exception rather than an ordinary Release merge. After exact-head CI, the current independent AI review report, and the owner's explicit confirmation, the owner must verify that this exact head has no stale successful `nusa/release-authorized` status, ensure no other merge is in flight, record the narrowly bounded settings-change start/end in the PR, merge only #3504, and immediately restore required PR/status/no-bypass protection plus the App-only update rule. Any future PR actually caught by S3a remains a separately owner-approved narrow exception; this decision grants no blanket manual-merge route. If GitHub cannot enforce or the owner cannot read back these settings, keep S3b blocked and choose a different authorization model. The implementation agent does not change GitHub settings or merge.

The connected GitHub integration returned HTTP 403 for `GET /branches/main/protection`; `/rulesets` returned no visible rules. Thus the App-only rule is selected as the design direction but remains unapplied and unverified. The P1 stale-status exposure is not resolved until the owner confirms the effective settings. No release dispatch, status mutation, Worker request, merge, Cloudflare deploy, or promotion is authorized by this decision.

## 6e. Independent review evidence fallback (2026-12-10)

The owner accepted a review-gate fallback because the repository currently has no separate eligible GitHub reviewer. For PR #3504, the work order now requires a fresh, read-only AI review session that did not participate in implementation and reviews the exact final published HEAD. The review report must state that SHA, scope, findings with evidence, tests run or not run, and limitations. The owner must read the report and explicitly confirm it before the one-time bootstrap merge.

This substitutes for the work-order's non-author GitHub review requirement only. It is not an official GitHub review and does not override any effective GitHub branch-protection requirement. Keep the PR Draft until exact-head checks pass, the report is recorded, and owner confirmation is recorded. No branch-protection setting, release status, Ready state, merge, or deployment is changed by this policy amendment.

## 7. Not done

At pre-amendment PR head `33c6b1eaffb3a92401a11b9a761c5519fba02440`, all 13 completed checks passed and two optional causal checks were skipped. The Actual PAPER workflow's first attempt failed closed on `PAPER_ORDERBOOK_UNRECONCILED`; a rerun of only that job passed on attempt 2. This review-policy documentation successor requires its own exact-head CI. The App-only main update ruleset has not been applied or read back. A fresh independent AI review report on the exact final PR head and the owner's explicit confirmation are still required by the amended work order; the owner-controlled #3504 bootstrap merge and first hosted S3b run remain pending. No settings change is claimed. All S4 retirement actions remain separate. Do not treat the existing 32-case dispatch-only rehearsal as proof that GitHub status mutation or workflow glue has run.
