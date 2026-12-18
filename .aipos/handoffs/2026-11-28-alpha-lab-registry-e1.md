# AIPOS handoff — Alpha Lab E1 registry (2026-11-28)

## Current status as of 2026-12-05

- PR #3355 is CLOSED/MERGED: final head b7550a3e34ba53b7c38121b3443320e2fbfb406c, merge commit 889a5313e525af636e3be08574f0b557fbdf104b, merged 2026-12-01T00:47:54Z.
- Exact-head checks passed 6/6 (CI 46546840574, Actual PAPER 46546840583, Broker 46546840615, Capability 46546840617, Activation 46546840590, Transport 46546840535). Merge-commit checks passed 5/5 (CI 46548148670, Actual PAPER 46548148580, Android Stable Release Trigger 46548148558, Event Bridge 46548148572, Sandbox Guard 46548148585).
- GitHub reports zero formal review submissions. The merge and check results are recorded separately from any independent-review claim.
- Strict checkpointed reading was added later in PR #3447 and E4 integration in #3358; both are merged. The production registry/checkpoint remains a separate owner-authorized audit/initialization gate. Do not inspect, initialize, register, or run comparisons under this handoff.

The dated entries below are historical implementation snapshots, not current PR state.

## Owner-supplied review follow-up

- The owner supplied a non-author `ACCEPT WITH P2` review for head `543e2d47ef9d7ba59b49a6ce555969f0627ea46c`. The registry now emits `verdictVerification: NOT_VERIFIED_BY_REGISTRY` for every recorded verdict and `null` when there is none. The unchanged `state` and verdict code are recorded claims; this field neither authenticates the evaluator nor verifies its mathematics.
- This is partial: E5's fixed five-field export drops the marker, and the phone draft's PASS label says the test passed. The design owner must coordinate E5, shared contracts and UI before consumers can distinguish the claim. The annual budget remains a non-atomic advisory precheck and unsupported signal kinds have no general semantic duplicate guarantee. No gates, alpha policy, runtime or UI were changed.
- Local registry tests 22/22 and combined synthetic E1/E3/E4/E5 tests 60/60 passed; syntax, scoped lint, preflight, AIPOS index and diff checks pass. The first combined-test setup omitted the recorder workflow and failed with ENOENT; restoring that fixture made the complete rerun pass. Fresh exact-head CI and non-author review are required; no real data was read.

## Event timestamp regression follow-up

- A synthetic regressed clock allowed a new registration or retirement to receive an earlier timestamp than the previous event. Replay also accepted such a validly rehashed chain. E1 now rejects both cases before append or during replay, while equal timestamps remain allowed. The same rule is prepared in E3's local fallback reader; its prior PAPER CI failure remains unresolved.
- Existing histories with regressed timestamps will fail closed and need investigation; no real registry was read or changed. This check does not attest the clock or detect a full rewrite. Local registry tests 21/21, combined synthetic E1/E3/E4/E5 tests 59/59, syntax, focused lint, preflight, AIPOS index and diff checks pass. Fresh exact-head CI and non-author review remain required.

## Historical current-work snapshot (superseded)

- Parent work order: `WO-RESEARCH-20261128-CODEX-ALPHA-LAB-ENGINE`, status `IN_PROGRESS`.
- Subtask: E1 prospective hypothesis registry.
- Branch: `codex/alpha-lab-registry-20261128`.
- Independent-review P1 implementation commit: `7126c16f79cb3d806cc54287e038b58326ec13ba`; subsequently pushed in head `3e16c5d8e1e5dcc18fe51c251eaaf48a71d2fe02`.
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
- Review-fix implementation commit `4b6588a7041c9afa0fc4bc7ca856e3d58475db57` passed exact-head CI, Actual PAPER runtime evidence, and restricted readiness checks; optional causal jobs skipped. A later semantic-duplicate head also passed, as recorded below; the newest momentum-grammar follow-up still needs fresh exact-head CI.

## Limits and safety

- No hypothesis, result, order-book data, historical/forward OHLCV, or production registry row was created or read; focused tests use temporary synthetic fixtures. The repository’s separate Actual PAPER runtime check may query a public ticker on an isolated runner; that is not E1 research input.
- A result-file hash proves only which bytes were recorded. The registry does not recompute the statistical result or authenticate the evaluator. A `PASS` verdict is a recorded claim, not an independently verified statistical conclusion. The work order has no evaluator attestation/trust-anchor contract; resolving this needs design-owner approval.
- Local UTC timestamps are not trusted-time attestations. A complete registry rewrite with recomputed hashes is not detectable by the hash chain alone.
- PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED remain unchanged. No host, app, workflow, risk gate, order path, capital, authority, merge, or release action occurred.

## Next permitted action

Keep PR #3355 Draft and verify exact-head CI and non-author review after pushing the semantic-duplicate fix. The evaluator provenance gap remains open until the design owner defines a trust contract. Do not merge or release. E2/E4/E5 are already proposed in their own Draft PRs; E3 and breadth are in separate authorized worktrees.

## Supported momentum grammar follow-up — 2026-11-29

- The semantic duplicate fix was pushed in `3e16c5d8e1e5dcc18fe51c251eaaf48a71d2fe02` and its six GitHub workflows passed. A new synthetic regression reproduced a remaining bypass: changing the ID and adding an ignored field inside a momentum signal caused the same trading rule to obtain a different fingerprint and be registered again.
- E1 now accepts momentum signals only as `{kind: "momentum", lookbackDays: integer}`, with 1–3650 days, matching the existing E3 recorder grammar. Extra properties, missing lookbacks and out-of-range values fail closed before append. The oversized-row test uses a distinct synthetic signal kind so it still tests the independent registry-size guard.
- This tightens verification as well as registration. A previously valid registry containing a momentum signal with extra fields or an unsupported lookback will fail closed; there is no migration or deletion. The implementation test fixtures are temporary; no real registry was inspected. Existing records must be checked before this reader is deployed. Other signal kinds remain open-ended, so general semantic-equivalence detection is not claimed.
- Local registry tests 18/18 and syntax/lint/diff checks pass. Temporary synthetic integration checks with the modified registry pass for E3 recorder 19/19, E4 programme ledger 6/6 and E5 status export 4/4. No market or order data was read. New exact-head CI and non-author review remain required.

## Look-order verification follow-up — 2026-11-29

- A synthetic test rebuilt a valid hash chain containing the second declared verdict while the first was unresolved. The writer rejected this sequence, but `readRegistry` previously accepted it. Registry replay now enforces the same next-look rule while reading and while appending under the lock; an invalid chain fails closed. Existing histories containing such a sequence will no longer load and must be investigated, not silently repaired.
- Registry tests pass 19/19; isolated integration tests for the updated E3 recorder, E4 ledger and E5 export pass 35/35 using the modified reader. These are synthetic fixtures only. A rehashed complete rewrite is still not generally detectable and no trusted-clock or evaluator-provenance guarantee is claimed. The E3 fallback reader fix is being proposed separately in its existing Draft PR; exact-head CI and non-author review remain outstanding.

## Independent-review fixes R3355-1..3 — 2026-11-30

- This section supersedes earlier notes on this handoff where they say non-momentum kinds remain open-ended, the E1 budget is only advisory, or E5 labels a raw PASS. Those statements described earlier heads.
- Signal allowlist and exact grammar now run in the shared hypothesis validator used both for new registration and registry replay. Accepted signals are momentum with integer `lookbackDays` 1..3650; long-term reversal with the fixed 28-day window; short-term reversal with the fixed 1-day window; and low volatility with the fixed 20-day window. Unknown/renamed kinds and extra signal keys fail closed. Replay also rejects a syntactically rehashed row with an unknown kind or ignored extra key. Existing registry histories using previously accepted unsupported kinds now fail closed; no production registry was read, inspected or migrated.
- Projected terminal `state` and `lastVerdictCode` use `CLAIMED_*`, with `verdictVerification=NOT_VERIFIED_BY_REGISTRY`. This means a recorded assertion only: the registry does not recalculate the statistical result or authenticate the evaluator. The roadmap's A5 contract now tells the UI to say "기록된 주장" and not imply a verified pass. The separate phone integration PR still needs to accept these labels and update its Korean wording before integration; app code is outside this PR.
- Registration sums that UTC year's `alphaSpent` with exact decimal arithmetic while holding the append lock, and refuses missing/malformed programme policy or excess spend. The 0.05 annual alpha remains an owner-changeable assumption; no `research/alpha-lab/programme.json` was created and no value is adopted by this PR. The CLI append response includes the appended row's `rowSha256`; this value must be anchored outside the registry to detect a removed tail. No external anchor is implemented here.
- The semantic fingerprint continues to exclude the registry ID and alpha allocation so renaming or changing spend cannot make the same signal/universe/hold a new hypothesis. The work-order phrase "test id, alpha" is ambiguous against that duplicate-prevention contract; it is recorded for design-owner clarification rather than weakening the duplicate guard.
- New regressions prove unsupported aliases and extra fields are refused at registration and replay. Both fail on the reviewed pre-fix head `19de40a5544eb3626d6d90164f5cc93330f19d29` and pass on the repaired code. The CLI test covers row-hash output for register, verdict and retire using only temporary files.
- Current local verification: `node --test tests/alpha-lab-registry.test.js` 27/27 PASS; `node --check`, focused ESLint, `CI=true pnpm run preflight`, AIPOS YAML/provenance/index validation, and `git diff --check` PASS. The two new strict-signal regressions fail against reviewed pre-fix head `19de40a5544eb3626d6d90164f5cc93330f19d29` and pass here. Exact-head GitHub CI for the final pushed head is pending; previous head `050dc58d710ac8fed8a0b504edd575259859bcb7` passed all six workflows. `pnpm run aipos:truth` writes `.aipos/CURRENT_TRUTH.md` as a local ignored artifact.
- No app/server, runtime, workflow, gate, alpha policy value, authority, host, market data or order-book data was changed or accessed. No actual programme file or registry row was created or read.
