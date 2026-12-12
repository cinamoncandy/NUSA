# Oracle and Cloudflare inventory (stage O1, read-only, 2026-12-03)

Read-only list made with `git grep` on main (`origin/main` at the time of writing). It reads names only: no secret value, no host, no log. It is the input for the staged plan `WO-OPS-20261203-ORACLE-CLOUDFLARE-STAGED-RETIREMENT` (PR #3419). Nothing here changes code, a workflow, a secret or the host. PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

Method and limits: matches are case-insensitive words in tracked files, excluding `.aipos/evidence` and `docs/research-ledger`. A match shows a mention, not a dependency; the class column is a first reading to be checked in the stage that touches the file.

## 1. Counts by place

| Place | Oracle | Cloudflare |
| --- | ---: | ---: |
| `.aipos/work-orders` (history) | 122 | 57 |
| `.aipos/handoffs` (history) | 27 | 7 |
| `.github/workflows` | 7 | 11 |
| `apps/autopilot` | 2 | 20 |
| `apps/cloud` | 5 (comments only) | 0 |
| `docs/operations`, `docs/audits` | 3 | 12 |
| tests | about 8 | about 7 |
| `deploy/` | `deploy/oracle/nusa-release-step.sh` (the host release helper) | 0 |
| `package.json`, `tsconfig.base.json` | 0 | 2 |

History files (work orders, handoffs) record what happened and are not edited by a retirement.

## 2. Oracle

| Item | What it is | Class | Note for the stage |
| --- | --- | --- | --- |
| `oracle-paper-release.yml` | The PAPER host release workflow ("Oracle PAPER Release"); runs on the self-hosted runner `nusa-paper-host` (the Datascale host); no repository secrets | LIVE under a legacy name | Found BY NAME by `deployment-convergence-receipt.yml`; rename only in O2 with a rehearsal |
| `oracle-host-diagnose.yml`, `oracle-host-forward-records.yml` | Read-only host diagnose and record export on the same runner; no secrets | LIVE under a legacy name | Same O2 rename |
| `deploy/oracle/nusa-release-step.sh` | The root-owned release helper installed at `/opt/nusa/bin/nusa-release-step`; its SHA is proven by the release workflow (`HELPER_SHA`) | LIVE | The folder name `deploy/oracle` and the helper proof are tied together: a rename needs the reviewed helper reinstalled on the host by the owner |
| `deployment-convergence-receipt.yml`, `paper-run-mode.yml`, `history-discover-freeze.yml`, `linux-host-control-tests.yml` | Mention the Oracle workflow or host by name | LIVE references | Update together with the rename |
| Old Oracle diagnostic workflows (OCI credential, SSH no-auth, connectivity, Cloudflare tunnel) | No file on main; GitHub still lists them as registered workflows with old runs | DEAD (file gone) | O3: remove the stale registrations in the GitHub UI if wanted |
| `apps/cloud/src/*` (5 files) | Comments such as "The Oracle PAPER host has 1 GB of RAM" and "three Oracle activations rolled back" | LEGACY wording, but see section 4 | Wording only; the resource facts in them may no longer hold on the new host |
| `docs/operations/oracle-health-guard.md`, `oracle-p1-008-runbook.md` | Host runbooks (already carry the naming note of 2026-11-23) | LEGACY name | Rename or merge in O3 |
| Tests (`oracle-paper-release-workflow`, `oracle-host-diagnose-workflow`, `oracle-backup-helper-proof`, `release-path-ci-lookups`, `release-superseded-nonterminal`, `paper-run-mode-workflow`, others) | Look the workflow up by name | LIVE references | Move with the rename |

## 3. Cloudflare

| Item | What it is | Class | Note for the stage |
| --- | --- | --- | --- |
| `autopilot-cloudflare-deploy.yml`, `autopilot-cloudflare-credential-preflight.yml`, `cloudflare-deployment-readiness.yml` | Worker deploy and readiness; use `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` | LIVE or retiring | Repository secret NAMES: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (each used 7 times in workflows); the owner deletes them only after the last user is gone (C2) |
| `autopilot-cloudflare-promote.yml`, `autopilot-cloudflare-runtime-proof.yml` | Promotion and runtime proof of the Worker | LIVE or retiring | C1 and C2 |
| `autopilot-deterministic-audit-release.yml`, `deployment-convergence-receipt.yml`, `deployment-convergence-watchdog.yml`, `health-watch.yml`, `release-control-rehearsal.yml`, `android-stable-release.yml` | Mention Cloudflare (release check through the Worker, health, convergence) | LIVE references | These carry the release check that the S3 design moves from the Worker to a file in git; do not edit them outside C1 |
| `apps/autopilot/**` (20 files: `worker.ts`, `cloudflareSandboxBackend.ts`, `Dockerfile`, probe notes, tests) | The Autopilot Worker and its Cloudflare sandbox backend | LIVE code | Large; its own stage after C1 |
| `package.json`, `tsconfig.base.json` | Cloudflare toolchain entries | LIVE config | With the code removal |
| `docs/audits` (10), `docs/operations` (2), `.aipos/state.d` (2) | Records | LEGACY | Records stay or are archived |

## 4. Findings to carry into the stages

1. **Oracle is mostly a name.** Three workflows, one helper folder and about a dozen tests and references carry it; nothing in them reaches Oracle Cloud (no OCI secret or SSH use is left on main).
2. **Cloudflare is real code and real secrets.** Five workflows, the Autopilot Worker and two secrets. Removal must follow the S3 switch (release check moved off the Worker) or the release path loses its check.
3. **Wording that may now be wrong.** The comments in `apps/cloud` describe the old host (1 GB RAM, startup phase timing). The Datascale host has other limits; nobody has re-measured them in the records read here. The backup step of the PAPER release has just run 3 hours and timed out with `disk I/O error` on the new host; that is a host question, not a naming one.
4. **Helper proof ties `deploy/oracle` to the host.** Renaming the folder or script changes the SHA the release workflow proves, so it needs the reviewed helper reinstalled on the host by the owner.
5. **Not listed here:** GitHub repository secret values (never read), the Cloudflare account itself, Datascale host settings.

## 5. Suggested order (matches the plan)

O2 rename the three workflows and their lookups in one rehearsed PR, O3 clean up registrations and docs, C1 the S3 switch, C2 delete the Cloudflare workflows and Autopilot Worker code, then the owner removes the two secrets.

## 6. O2 status (2026-12-12; GitHub checked)

The O1 table above remains the inventory snapshot from 2026-12-03. O2 PR [#3525](https://github.com/cinamoncandy/NUSA/pull/3525) merged at 2026-12-12T11:50:58Z as `cda8d0520f9f1b7e0f20c9718d0c3e0d33fe5dfb`. The three Oracle-named workflows now have provider-neutral PAPER Host names on main; the runner and helper path remain unchanged.

- Proposed workflow names/files: `PAPER Host Release` (`paper-host-release.yml`), `PAPER Host Diagnose` (`paper-host-diagnose.yml`) and `PAPER Host Forward Records Export` (`paper-host-forward-records.yml`). The runner label `nusa-paper-host` is unchanged.
- `deployment-convergence-receipt.yml` now looks up a completed successful `PAPER Host Release` run at the exact requested SHA. Its schema-v2 `oracle_paper_release` component key remains for compatibility.
- `paper-run-mode.yml` shares the renamed release concurrency group and points users to `PAPER Host Diagnose`. The watchdog does not dispatch a host release; a regression test preserves that boundary.
- The workflow authority baseline records the renamed jobs with their existing read-only, secret-free authority. Release safety guards and host helper paths remain unchanged.
- No workflow was dispatched; no host, secret, Cloudflare code, or deployment setting was accessed or changed. Exact-head CI and any later review/merge decision remain separate gates.

## 7. O3 status (2026-12-12; current GitHub readback)

The owner started O3 by replying "다음". The documentation changes rename the two runbooks to paper-host-operations-runbook.md and paper-host-health-guard.md and update their test references. PR #3527 remains Open / Draft and targets main; O2 PR #3525 is merged as cda8d0520f9f1b7e0f20c9718d0c3e0d33fe5dfb.

Current main at this readback is 97f70a819ab355542e42c7e2ed7203590143ac98. Before recording this UI readback, PR #3527 head was f8f345212387c11d3d79252c271335f6976402a5; its base snapshot predates current main. No exact-head checks are claimed for the updated status record. Keep the PR Draft pending current-main/exact-head readiness and the OWNER merge decision.

### Owner UI cleanup readback

The GitHub Actions sidebar now shows the provider-neutral PAPER Host workflow names and no Oracle-named workflow registrations. Exact run-history filters each returned 0 results:

- Oracle SSH Noauth Diagnostic
- Oracle Connectivity Diagnostic
- Oracle OCI Credential Diagnostic
- Oracle Cloudflare Tunnel Diagnostic

The OWNER performed any UI deletions. Codex only read the workflow list and run filters. This confirms those named diagnostic workflows/runs are absent from the UI; it does not establish that Oracle tenancy resources or other Cloudflare services are unused.

Cloudflare retirement remains incomplete: current main still contains five Cloudflare workflows and apps/autopilot. S4a PR #3535 is Draft; S4b/S4c, repository-secret deletion, and external Cloudflare resource decisions remain separate. No host, secret, Cloudflare account, release, or deployment change was made. PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED remain unchanged.
