# Cloudflare S4 retirement design (2026-12-12)

## Status

This PR remains a design-only Draft. OWNER's “알아서해” authorized preparation of the repository-only S4a Draft PR [#3535](https://github.com/cinamoncandy/NUSA/pull/3535). That PR is unmerged and does not authorize deployment, secret changes, or Cloudflare account/resource changes.

## Why S4 can be planned

S3b merged as [a1b17042](https://github.com/cinamoncandy/NUSA/commit/a1b17042facd66aaacab965a592f37768c6d7472) on 2026-12-10. Its Git release-control file is authoritative; the Worker remains a read-only reversed shadow. The shadow-evidence threshold is 20. A read-only audit of existing Actions metadata and release-job logs found 23 eligible CLEAR decisions after S3b. The exact eligible runs and outcomes are recorded in [WO-OPS-20261212-CLOUDFLARE-S4-RETIREMENT-DESIGN.yaml](../.aipos/work-orders/WO-OPS-20261212-CLOUDFLARE-S4-RETIREMENT-DESIGN.yaml).

Counting method: each post-merge run is counted once only if its completed `release` job log contains two `RELEASE_CONTROL_WORKER_SHADOW decision=CLEAR` lines. Failed or cancelled jobs count only when both lines appear before termination. Skipped and in-progress jobs, and runs without both observations, do not count. No workflow was triggered and no Worker was called for this audit.

The latest main readback at design start was `97f70a819ab355542e42c7e2ed7203590143ac98`. It still contains the five Cloudflare workflows listed in the work order and the `apps/autopilot` directory with `Dockerfile`, `wrangler.jsonc`, probe notes, and `src`.

## Owner decision and delegated S4a Draft

The OWNER asked to complete the staged retirement and replied “알아서해” to the S4a scope question. This is recorded as authorization to prepare repository-only S4a Draft PR [#3535](https://github.com/cinamoncandy/NUSA/pull/3535). It is not evidence that the Worker, DNS, domains, storage, billing, or the Cloudflare account are unused. External resource use remains unknown; this record does not authorize merge, deployment, secret removal, or account changes.

## Implementation sequence

### S4a — remove the Worker shadow only

Remove the shadow helper and its two calls from the deterministic audit/release workflow. Keep the immutable Git control-file decision and its complete fail-closed contract: exact identity, audited base, repeated reads, stale-main checks, status invalidation, freeze/HOLD semantics, and no-bypass controls. The Worker must not become authoritative during removal.

### S4b — delete Cloudflare workflow automation

Delete these five workflows in one focused PR:

- `.github/workflows/autopilot-cloudflare-credential-preflight.yml`
- `.github/workflows/autopilot-cloudflare-deploy.yml`
- `.github/workflows/autopilot-cloudflare-promote.yml`
- `.github/workflows/autopilot-cloudflare-runtime-proof.yml`
- `.github/workflows/cloudflare-deployment-readiness.yml`

Update the workflow-authority inventory, workflow tests, readiness/dispatch references, and current operator docs. Leave historical work orders, audits, and run histories untouched. Do not inspect secret values.

### S4c — remove Cloudflare-only application code

Before deleting code, inventory tracked imports, package scripts, tests, types, and build files. Remove only Cloudflare-specific Worker/sandbox code that has no non-Cloudflare callers. Update the root package/dependency and TypeScript configuration entries only when the inventory proves they exist solely for this code. Split this phase if any shared code or unresolved caller is found.

### OWNER — external cleanup

After S4b has merged and a read-only reference search proves the last workflow use is gone, the OWNER deletes the repository secret names `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. Only the OWNER decides whether to delete a Worker, Durable Object, domain, DNS configuration, storage, or paid Cloudflare service after checking for other use.

## Per-phase checks

Each implementation phase gets its own work order, branch, and Draft PR. Before marking a PR Ready, run exact-head CI and the applicable workflow-authority, safety, import/build, and touched-test checks. Use the currently authorized independent review route and obtain explicit OWNER confirmation; do not merge or deploy from this design phase.

Acceptance requires all executable Cloudflare references to be removed from active code/workflows while preserving the Git-only release gate and the PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED invariants. If the dependency inventory finds a shared caller, stop that deletion and revise the phase design first.
