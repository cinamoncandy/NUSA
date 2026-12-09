# Alpha Gauntlet provenance and boundary hardening (2026-12-07)

## Result

Implemented the new P2 provenance and P3 research-import-boundary findings from the review of PR #3456 at exact parent `b359a6df80d5986aa1fe1ead370339973d37cdea`.

Implementation commit: `80ce25dbf6344e10c6dd41f753721dab313193c9`.

## Changes

- Ledger provenance is now derived only from an opaque context created after `countVerifiedFamilywiseLooks` reads and verifies the hash-chained ledger against its anchor. Caller-supplied `priorLookCountSource` strings are ignored. A verified context also overrides caller-supplied prior counts.
- Added synthetic regressions for both Walk-Forward and Parameter Robustness runners and verifiers. They check the reported source, reject a re-sealed result that forges the source, and retain the verified CLI ledger path.
- Replaced the boundary test's substring scan with import-specifier extraction and relative path resolution, including omitted extensions, `require.resolve` options, and explicit extensions. Added failure fixtures for the extensionless import mutation and checks that comments and unrelated strings do not trigger it.

## Validation

- Six focused synthetic suites: 61/61 passed, including both runner/verifier spoof cases, both persisted CLI ledger cases, and the import-boundary mutation fixture.
- Scoped ESLint: zero errors; one warning remains at unchanged `parameter-robustness-runner.js:174`.
- JavaScript syntax checks and `git diff --check` passed.
- Desktop/packages TypeScript compilation passed with a temporary config excluding `apps/mobile`. The repository-wide config could not pass locally because the shared workspace install lacks React and React Native modules/types required by `apps/mobile`; no TypeScript source changed.
- Direct preflight components passed: runtime, repository portability, platform-independent tests, Android release contract, work-order status (819), and strict AIPOS YAML (922 files before adding this handoff/state record). `pnpm run preflight` stopped before validation because pnpm refused to operate with the linked `node_modules` outside this worktree.

## Pending

- The change is local and has not been published to PR #3456. Recheck the PR head before any fast-forward; the expected parent is `b359a6df80d5986aa1fe1ead370339973d37cdea`.
- Exact-head CI for the new commit is pending. Only update the PR body with the resulting final head and CI evidence after the head is fixed and all required workflows complete.
- The PR remains OPEN / Draft / unmerged. Independent non-author review is still required. No official review, Ready transition, merge, or deployment was performed.
- The full Alpha Gauntlet P1 remains incomplete. These integrity changes do not establish net profitability. No market or sealed/blind outcome data was used, and no Actual PAPER artifact or log was opened.

PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, Risk, Canonical TradePermission, WIP/Lease, and independent Validator/Audit/Release requirements remain unchanged.
