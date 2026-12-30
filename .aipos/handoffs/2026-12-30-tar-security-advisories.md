# Tar security advisory handoff — 2026-12-30

Work order: `WO-OPS-20261230-TAR-SECURITY-ADVISORIES`  
Base: `main` at `de166a391dc22395c21dfbc93e471ef609fc387b`  
Branch: `WO-OPS-20261230-TAR-SECURITY-ADVISORIES`

## Cause and correction

PR #3766 (`93f878292c82c915fce5e55d2f4d2559f24bb8f9`) is an AIPOS-only draft. Exact-head CI run `52638406124`, validation job `162893789433`, failed at Security gate because main's `tar@8.0.3` matches high advisories 1255030 (fixed >=8.1.4) and 1255031 (fixed >=8.1.5). Companion workflows passed; coverage passed; aggregate `test` failed only because validation failed.

This branch changes only the workspace tar override, the generated tar lock resolution/integrity/references, this call-shape test, and AIPOS records. `tar@8.2.3` registry integrity is `sha512-we+Kl9CewW7UKfWyucbG0RaTM19pAroyV7nb1+/nW39rv04rj3Re08IAdsSACxGDbQLWbwTDuToWT0nWVJHBeQ==`; engines `node >=22`; licence `BlueOak-1.0.0`. The audit reports low 2, moderate 12, high 0, critical 0, with no tar advisory.

PR #3395 records the owner's option-A decision to move tar to major 8 and the real consumer call-form caveat. This is an update within that approved major. Consumers still declare `^7` (`app-builder-lib@26.16.0`, `node-gyp@12.4.0`), so the Windows packaging build remains an unverified compatibility check.

## Validation actually run

- Lock regeneration: `pnpm install --lockfile-only --ignore-scripts` with pnpm 11.25.0 — passed supply-chain check for 990 entries; lock diff is tar-only.
- `pnpm audit --json` — high 0, critical 0; no tar advisory.
- `node --test tests/tar8-consumer-call-shapes.test.js` — 5/5 passed against tar 8.2.3 and packed consumer sources at the locked versions.
- Direct preflight components: runtime, portability, platform-independent tests, Android release contract, and AIPOS YAML — passed.
- `git diff --check` — passed.
- `security-gate-backports.js` and `security-gate.js` both report high/critical 0 and unmitigated empty, but exit `FAIL` solely on local license verification because the complete install is absent.
- Full frozen install and `pnpm run preflight` are not complete. The first runner attempt used an unwritable default pnpm home; the retry with task-local paths hit `ERR_PNPM_ENOSPC` while retrieving dependencies. No production or host mutation occurred.

## Next gate

Finish a full frozen install and preflight when the workspace has sufficient free space. Then run the repository-required tests, gate, and AIPOS validators again. Open one draft PR only after the local validation gate. Keep it draft until exact-head CI passes and an independent non-author reviewer reproduces the findings. No self-approval, merge, release, deployment, host, database, live-order, or funds activity is authorized here.
