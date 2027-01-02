# Upbit read-only wiring synced with current main

The Issue #659 read-only production wiring in Draft PR #3530 is being carried forward from its original base `dc17db6` onto current `main` `d2276efe25124033bddb6638a5217d5b2ab8458a`. PR #3530 remains Draft at its previous remote head `c96a918c`; its six exact-head workflows passed there. The refreshed local candidate has not been pushed yet.

## Change carried forward

- Merged current main into the existing PR branch and resolved the overlap in `apps/cloud/src/runtime.ts` and `apps/cloud/src/closedLearningProductionRuntime.ts`.
- Preserved both `eventLoopWorkTracker` from the main branch and the Upbit `realReadOnlyRuntimeMonitor` from PR #3530, including named option forwarding and production composition.
- Updated the positional options regression to cover all 26 parameters.

## Local verification

- Runtime option forwarding, read-only monitor, event-loop monitor, and Upbit relay suites: 37/37 passed.
- Runtime preflight component scripts: 5/5 passed.
- AIPOS YAML, architecture drift, cross-AI conformance, and work-order provenance: passed.
- `git diff --cached --check origin/main`: passed.
- Full TypeScript compilation is blocked by missing unrelated Electron, React, Vitest, and Sigstore workspace dependencies. `pnpm run preflight` also stopped when pnpm attempted dependency installation and could not create the environment-specific pnpm user data directory. The equivalent preflight component scripts passed when run directly.

## Boundaries and next action

No production credential, relay token, account snapshot, or Oracle runtime was read. No deploy, merge, order endpoint, or mutation was performed. Real account-to-ledger reconciliation and real exchange outage/restart recovery remain `UNKNOWN`.

Push the validated merge to the existing Draft PR #3530 with a fast-forward update, then verify CI on the new exact head. Keep it Draft; do not mark Ready, merge, deploy, or connect execution transport. Preserve `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY`.
