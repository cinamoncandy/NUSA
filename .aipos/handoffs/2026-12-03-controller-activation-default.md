# Oracle PAPER release activation path follow-up

Work order: `WO-OPS-20261203-CONTROLLER-ACTIVATION-DEFAULT`.
Work-order PR: #3430 (merged on 2026-12-03; merge commit `8d9c501beb6b6594cff7b67e80978e75ca121213`).
Implementation PR: #3433 (merged on 2026-12-03; final PR HEAD `9c6d704d7b6d2da4498a73d5c223ddcae175c635`; merge commit `9748400aae4e2449f297d22bcce28b13c6a70cf0`).
Implementation branch: `codex/controller-only-oracle-activation-20261203`.
Initial implementation base: `624a357515b9f2e6c4985780152491e1bd81242c`; base at merge: `4b0a6cfeb4bc79a78954e899ef5b5115bd7b8eed`.
Main at this status update: `9748400aae4e2449f297d22bcce28b13c6a70cf0`.

## Verified cause

Two normal release attempts on merged main `8b00cc983552fda814f8e24f8692812f413c31d1` failed in the direct helper activation step:

- Run `47050937369`: exact-main/source CI, helper proof, backup, stage, and preflight passed; `sudo nusa-release-step activate` failed with `sudo: a password is required`.
- Run `47053918821`: the same failure at the same step. Its log shows `currentRelease` remained `851690856754e4cf1f3272565296d3e8819f20d8`; the release verdict was `FAILED`.

Both runs completed backup successfully and proved the installed helper matched the release source. The failure is the runner's direct-helper sudo path, not the backup cap or helper hash.

## Existing successful route

Run `47056310716` on the same source selected `activation=controller`. The exact helper proof, backup, stage, preflight, controller release, read-only controller status, and final deployment verdict all passed. This matches the merged C4 workflow/controller design and sudo handover.

Run `47069626223` on later main `ca136ed91e899ee0ead1a6b7b46401f853055d30` was `stage_only`; it intentionally skipped backup and activation and does not prove a normal release.

## Implemented scope (merged PR #3433)

The workflow keeps the `activation` input for compatibility, defaults it to `controller`, and offers only that choice. A defensive guard rejects missing or unexpected values before backup. That guard also runs for `stage_only`, so stage-only dispatches require `activation=controller` (normally supplied by the default). The direct helper activation step is removed; every normal release uses the existing controller. The verdict receives literal `ACTIVATION=controller` and the verdict script rejects missing or unsupported activation rather than defaulting to helper. Existing helper stage, preflight, and backup uses remain unchanged.

The repository-local inventory inspected all 55 workflow YAML files and found no other workflow dispatch or verdict-script caller that needs migration. External UI/API callers remain unenumerable from the repository.

## Review follow-up

The review report on HEAD `c04fb1c3f2c9d005541a28618575cc125394f808` was ACCEPT WITH P2. P2 noted that removing the `activation` input could break existing callers. A tracked-repository search found no workflow or script that dispatches `oracle-paper-release.yml`; generic convergence dispatchers target other workflows. The runbook describes owner-triggered manual dispatch, and the 2026-11-17 handoff records a successful `activation=controller` run. External UI/API callers cannot be inventoried from this repository.

The P2 follow-up kept the `activation` input name with default and sole choice `controller`, while fixing the actual route to controller. The later P3 clarification below distinguishes out-of-choice values that GitHub rejects before a run from synthetic missing/unexpected values that the defensive pre-backup guard must reject if they reach a run. Removing the compatibility input later requires a separate decision. The review was read-only; no GitHub review was submitted.

Latest read-only review, supplied for PR #3430 HEAD `5ac1cede220830ca56a19aba134519ea547c9f5d`, was ACCEPT WITH P3: no P0/P1/P2. The report says this HEAD had 13 successful checks, 2 skipped, and no failures. Its P3 findings are recorded in the work order:
- The `activation` workflow input must parse as a choice with default and sole option `controller`. Tests must not expect GitHub to start a run for the disallowed `helper` choice; they should test the parsed choice list and exercise a defensive pre-backup guard with synthetic missing/unexpected values. Explicit helper callers must migrate to controller; external callers remain unknown.
- The verdict workflow step must pass literal `ACTIVATION=controller`, not the input. Since `scripts/release-verdict.js` currently defaults a missing activation to helper, the work order now permits only a narrow change to reject missing/unknown activation while retaining explicit helper behavior only if an inventoried legacy caller needs it. Add tests for both the fixed workflow binding and the fail-closed verdict behavior.
- The stale phrase “This draft proposes” in `owner_request` was corrected to describe the Ready work order.

The preceding statements describe the document-only PR #3430 follow-up, which has since merged. The separate implementation is tracked in #3433. No host change or release action was performed during implementation.

PR #3433 merged at `2026-12-03T13:19:19Z`. The current main workflow defaults to and permits only `activation=controller`, and all normal activations go through the controller. This merge changed the release workflow and verdict only; no host release, restart, or production mutation was performed. The stage-only guard also requires the controller input, normally supplied by the default.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY`. No host action or release was run while preparing this proposal.

The post-merge read-only review supplied for PR HEAD `9c6d704d7b6d2da4498a73d5c223ddcae175c635` and merge commit `9748400aae4e2449f297d22bcce28b13c6a70cf0` was ACCEPT WITH P2, with no P0/P1. Its P2 was stale AIPOS and PR-description state, not a release-code defect; this status-sync draft updates the records. P3 noted a redundant verdict condition and did not require a code change. The report did not submit a GitHub review; reviewer account independence was not verified.

## Local validation

- `pnpm --config.verify-deps-before-run=never run preflight`: PASS.
- Strict AIPOS YAML, work-order status/index, provenance, drift and cross-AI conformance: PASS.
- Repository portability, platform-independent test validation, Android release contract, architecture truth/checks, safety architecture/invariants/inputs, and AI zero-authority guard: PASS.
- No test suite was run for this documentation-only work-order PR. A package restore attempt stopped with `ENOSPC`; no lockfile change was made.
- Original PR HEAD `c04fb1c3` exact-head CI and five companion checks: 6/6 PASS (historical evidence).
- Updated work-order HEAD `321f7b4e7d35bf843e404f39923d8364ff5c81fb`: exact-head CI and five companion workflows PASS 6/6 on 2026-12-03 (runs `47078170853`, `47078169762`, `47078169828`, `47078169750`, `47078169829`, `47078169863`). These results belong to that HEAD; the status-record update that follows has its own CI runs.


## Implementation validation

PR #3433 merged on 2026-12-03. The PR HEAD and the merge commit are recorded separately because their checks are separate evidence.

PR HEAD `9c6d704d7b6d2da4498a73d5c223ddcae175c635`: exact-head checks 6/6 PASS:
- CI: 47112741940
- Actual PAPER Public-Market Runtime Evidence: 47112742080
- Read-only Broker Credential Integration: 47112741932
- Restricted LIVE Capability Surface Guard: 47112742025
- Restricted LIVE Activation Rehearsal: 47112741928
- Restricted LIVE Transport Credential Readiness: 47112741930

Merge commit `9748400aae4e2449f297d22bcce28b13c6a70cf0`: post-merge push checks 5/5 PASS:
- CI: 47114473401
- Actual PAPER Public-Market Runtime Evidence: 47114473387
- Android Stable Release Trigger: 47114473364
- Autopilot GitHub Event Bridge: 47114473267
- Autopilot Sandbox New-File Guard: 47114473268

The Android Stable Release Trigger workflow passed. This is not a claim that an Android build was installed or verified on a physical device. No artifact was opened. CI and Actual PAPER ran through their configured GitHub workflows. No host release, service operation, or production mutation was performed.

The earlier independent review reported 54/54 focused workflow/verdict tests on HEAD `49f85ce110a627f8a8072d1bdc6f1884d748e194`. The post-merge reviewer did not independently rerun those tests or mutation experiments. The local command sandbox previously failed to start due to ENOSPC.

Safety remains PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, and aiAuthority=ZERO_AUTHORITY.
