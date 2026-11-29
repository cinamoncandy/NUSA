# AIPOS handoff — Alpha Lab E1 registry (2026-11-28)

## Current work

- Parent work order: `WO-RESEARCH-20261128-CODEX-ALPHA-LAB-ENGINE`, status `IN_PROGRESS`.
- Subtask: E1 prospective hypothesis registry.
- Branch: `codex/alpha-lab-registry-20261128`.
- Independent-review P1 implementation commit: `7126c16f79cb3d806cc54287e038b58326ec13ba` (local; final AIPOS evidence commit and push pending).
- Base at PR creation: `6e908e4f9d2339775f392f9f00279192b3298f3c`.
- Original implementation commit: `e094410a7cd149a6ea81ae524b8795c556d63978`.
- Append-size fix commit: `0006dd68b6b3b0671a711efe2a7400f995fafe3c`.
- Draft PR: [#3355](https://github.com/cinamoncandy/NUSA/pull/3355). The PR is draft and must remain so until independent review; no merge or release is requested.

## Decision record

The owner delegated unresolved implementation choices on 2026-11-28. E1 follows the newer work-order contract on its specified branch and paths. The older PR #3351 contains a different A1 schema and is not merged; it remains Draft and is not a substitute for the new E1 contract. No close or merge action was taken on #3351.

The frozen hypothesis JSON is canonical UTF-8 with sorted keys and one final LF. Required fields are `schemaVersion`, `id`, `shortNameKo`, `kContribution`, `alphaSpent`, `hold`, sorted unique KRW `universe`, `signal`, and ordered declared `looks`. Registration records SHA-256 and computes `firstEvaluableDate` as the next UTC calendar day. Verdict commands take a declared look ID and accept only a result file bound to the same hypothesis/look/result code with an evaluation timestamp on or after the look date.

## Implementation and verification

- `scripts/alpha-lab/registry.js`: append-only JSONL writer and hash-chain verifier; `REGISTERED`, `VERDICT`, and `RETIRED`; duplicate/early/terminal-state refusals; `register`, `verdict`, `retire`, `list`, `verify` commands.
- `research/alpha-lab/registry/.gitkeep`: empty directory marker; no live hypothesis entry.
- `tests/alpha-lab-registry.test.js`: 16 synthetic/temp-file tests. A near-limit hypothesis reproduces an append that would exceed the 16 MiB reader cap; the writer now rejects it before changing existing rows. A semantic-duplicate regression refuses the same signal, universe, and hold across changed IDs, display names, alpha/K allocations, and look schedules, while accepting a changed signal.
- `node --check scripts/alpha-lab/registry.js`: PASS.
- `node --test tests/alpha-lab-registry.test.js`: PASS, 16/16. Added a regression that rejects recording a later declared look while an earlier look is unresolved.
- `XDG_DATA_HOME=/workspace/.local/share pnpm run preflight`: PASS.
- `node scripts/validate-aipos-yaml.js`: PASS (841 files; includes this handoff).
- `node scripts/aipos-work-order-index.js --check`: PASS.
- `git diff --check`: PASS.
- Independent review P1 follow-up: registry replay and append validation now compute a canonical semantic fingerprint from schema version, signal, universe, and hold. Re-registration under a new ID with a changed display name or test metadata is refused as `HYPOTHESIS_SEMANTIC_DUPLICATE`. The regression leaves the original append-only row intact and permits a genuinely changed signal. Focused test remains 16/16.
- Review-fix implementation commit `4b6588a7041c9afa0fc4bc7ca856e3d58475db57` passed exact-head CI, Actual PAPER runtime evidence, and restricted readiness checks; optional causal jobs skipped. The current semantic-duplicate fix has not yet been pushed or checked by GitHub; previous CI does not cover it.

## Limits and safety

- No hypothesis, result, order-book data, historical/forward OHLCV, or production registry row was created or read; focused tests use temporary synthetic fixtures. The repository’s separate Actual PAPER runtime check may query a public ticker on an isolated runner; that is not E1 research input.
- A result-file hash proves only which bytes were recorded. The registry does not recompute the statistical result or authenticate the evaluator. A `PASS` verdict is a recorded claim, not an independently verified statistical conclusion. The work order has no evaluator attestation/trust-anchor contract; resolving this needs design-owner approval.
- Local UTC timestamps are not trusted-time attestations. A complete registry rewrite with recomputed hashes is not detectable by the hash chain alone.
- PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED remain unchanged. No host, app, workflow, risk gate, order path, capital, authority, merge, or release action occurred.

## Next permitted action

Keep PR #3355 Draft and verify exact-head CI and non-author review after pushing the semantic-duplicate fix. The evaluator provenance gap remains open until the design owner defines a trust contract. Do not merge or release. E2/E4/E5 are already proposed in their own Draft PRs; E3 and breadth are in separate authorized worktrees.
