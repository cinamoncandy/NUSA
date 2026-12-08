# Research manifest stall attribution — 2026-12-08

## Result

Local implementation commit `891749e84a` is in branch `codex/wo-ops-20261208-manifest-stall-attribution`, published as Draft PR [#3500](https://github.com/cinamoncandy/NUSA/pull/3500). The branch started from protected `main` `cab2849af06df8aaeb4f71dacff9eb57a66fff30`; current `main` advanced to `e30ad0e73f6c7887936f1b74dd541f6b2d802de8` with three mobile-tab-icon files that do not overlap this change. They were merged without conflicts in commit `1379ed604a9096912bd4eee950e6f8b87f194e9e`. Before that sync, PR head `0bba605c5bdffd7bfecfc357d725f4f2cadd87fe` failed repository portability because the AIPOS evidence contained an environment-specific Unix home path. The path text was generalized and the local validator passed. The current base-sync/evidence update must be pushed before checking exact-head CI again.

The requested cooperative manifest calculation already exists on the base: candle reads are sliced, materialization yields between bounded chunks through the default `setImmediate`, and golden coverage pins manifest identity. This change adds attribution around that existing path rather than duplicating its algorithm.

## Changes

- The research composition reports the fixed label `RESEARCH_MANIFEST_BUILD` while it reads and materializes a manifest and clears the label in `finally`.
- Cloud runtime samples the active label with the existing stall monitor. Every threshold stall emits a structured `NUSA_EVENT_LOOP_STALL` record with timestamp, duration, and a fixed work code; callback failures are isolated from monitoring.
- Public `/health` exposes only `IDLE`, `RESEARCH_MANIFEST_BUILD`, `UNATTRIBUTED`, or null for the new fields. Arbitrary strings and market identifiers are dropped.
- No trading, Risk, permission, order, financial, or data-access behavior changes.

## Validation

- `node --test tests/cloud-event-loop-stall-monitor.test.js tests/cloud-runtime-liveness-health.test.js tests/research-experiment-composition.test.js tests/research-manifest-golden.test.js tests/research-experiment-cooperative-liveness.test.js`: **93/93 pass** on Node 24.22.3, including golden identity and bounded async build checks.
- Resumed validation on 2026-12-08: the same focused command again passed **93/93**.
- The `pnpm run preflight` wrapper could not initialize its pnpm store because the environment's default pnpm user-data directory was unavailable (`ENOENT`); no dependency installation completed. Each constituent check was then run directly: runtime (Node 24.22.3), repository portability, platform-independent tests, Android release contract, and AIPOS YAML all passed. AIPOS work-order provenance, architecture drift, and cross-AI conformance passed as well.
- `git diff --check`: pass.
- Full `tsc -p tsconfig.json` emitted the changed cloud files but exited 2 because the available dependency tree lacks `react` and `@react-native-async-storage/async-storage`; all 11 diagnostics are in `apps/mobile`. The changed `apps/cloud` files have no TypeScript diagnostics.
- Production `/health` and the runtime stall log were not exercised against a host.
- The first PR CI on earlier head `0bba605c5bdffd7bfecfc357d725f4f2cadd87fe` failed repository portability because three AIPOS records included an environment-specific Unix home path. The path text was generalized; repository portability, strict AIPOS YAML, provenance, drift, and diff checks passed again locally. Exact-head CI after publishing this correction is pending.
- After syncing current `main` `e30ad0e73f6c7887936f1b74dd541f6b2d802de8`, the focused suite again passed 93/93; all five preflight components and AIPOS YAML (946 files), provenance, drift, cross-AI conformance, and `git diff --check` passed.

## Before/after measurement

No deployment or host measurement was performed. Historical measurements exist but their times of day do not match, so they are not evidence that this change improved the runtime.

After a separately approved release, collect equal-duration windows on the same host at the same KST time of day under comparable manifest/backfill load. Record runtime SHA and window boundaries. Use the difference between `eventLoopStallCount` snapshots for the window count. `eventLoopMaxStallMs` is process-lifetime state, so record it as such; calculate the window maximum of threshold stalls from the timestamped `NUSA_EVENT_LOOP_STALL` log records instead of treating the lifetime value as a window maximum.

## Next permitted work

Acquire exact-head CI and a fresh independent review for Draft PR #3500. Host comparison remains pending until a separately approved release and matched KST windows exist. Do not enable PAPER orders, change Risk or permissions, or deploy under this work order alone.
