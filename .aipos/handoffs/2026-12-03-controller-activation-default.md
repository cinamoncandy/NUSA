# Oracle PAPER release activation path follow-up

Work order: `WO-OPS-20261203-CONTROLLER-ACTIVATION-DEFAULT`.
Work-order PR: #3430 (Ready for review; owner decision pending).
Implementation PR: not started.
Planning branch: `WO-OPS-20261203-CONTROLLER-ACTIVATION-DEFAULT`.
Planning base: `ca136ed91e899ee0ead1a6b7b46401f853055d30`.

## Verified cause

Two normal release attempts on merged main `8b00cc983552fda814f8e24f8692812f413c31d1` failed in the direct helper activation step:

- Run `47050937369`: exact-main/source CI, helper proof, backup, stage, and preflight passed; `sudo nusa-release-step activate` failed with `sudo: a password is required`.
- Run `47053918821`: the same failure at the same step. Its log shows `currentRelease` remained `851690856754e4cf1f3272565296d3e8819f20d8`; the release verdict was `FAILED`.

Both runs completed backup successfully and proved the installed helper matched the release source. The failure is the runner's direct-helper sudo path, not the backup cap or helper hash.

## Existing successful route

Run `47056310716` on the same source selected `activation=controller`. The exact helper proof, backup, stage, preflight, controller release, read-only controller status, and final deployment verdict all passed. This matches the merged C4 workflow/controller design and sudo handover.

Run `47069626223` on later main `ca136ed91e899ee0ead1a6b7b46401f853055d30` was `stage_only`; it intentionally skipped backup and activation and does not prove a normal release.

## Proposed next step

The work order proposes making the already-proven controller route the only path for a normal release. The helper remains used for its existing stage/preflight/backup verbs and from inside the controller. No host, sudoers, helper, controller, secret, or release action is part of that work order.

## Review follow-up

The review report on HEAD `c04fb1c3f2c9d005541a28618575cc125394f808` was ACCEPT WITH P2. P2 noted that removing the `activation` input could break existing callers. A tracked-repository search found no workflow or script that dispatches `oracle-paper-release.yml`; generic convergence dispatchers target other workflows. The runbook describes owner-triggered manual dispatch, and the 2026-11-17 handoff records a successful `activation=controller` run. External UI/API callers cannot be inventoried from this repository.

The work order now keeps the `activation` input name with default and sole choice `controller`, while fixing the actual route to controller and requiring invalid/helper values to fail closed before backup or activation. Removing this compatibility input later requires a separate decision. The review was read-only; no GitHub review was submitted.

The implementation must stay in a separate Draft PR, pass exact-head CI, and receive a fresh non-author review before the owner considers Ready. Until that work is approved and merged, a normal manual release must explicitly select `activation=controller`; the current default helper path can fail because the runner cannot answer an interactive sudo prompt.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY`. No host action or release was run while preparing this proposal.

## Local validation

- `pnpm --config.verify-deps-before-run=never run preflight`: PASS.
- Strict AIPOS YAML, work-order status/index, provenance, drift and cross-AI conformance: PASS.
- Repository portability, platform-independent test validation, Android release contract, architecture truth/checks, safety architecture/invariants/inputs, and AI zero-authority guard: PASS.
- No test suite was run for this documentation-only work-order PR. A package restore attempt stopped with `ENOSPC`; no lockfile change was made.
- Original PR HEAD `c04fb1c3` exact-head CI and five companion checks: 6/6 PASS (historical evidence).
- Updated work-order HEAD `321f7b4e7d35bf843e404f39923d8364ff5c81fb`: exact-head CI and five companion workflows PASS 6/6 on 2026-12-03 (runs `47078170853`, `47078169762`, `47078169828`, `47078169750`, `47078169829`, `47078169863`). These results belong to that HEAD; the status-record update that follows has its own CI runs.
