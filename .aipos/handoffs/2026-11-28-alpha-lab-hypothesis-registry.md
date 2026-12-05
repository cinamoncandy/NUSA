# Handoff: Alpha Lab A1 hypothesis registry

- Work order: `WO-RESEARCH-20261128-ALPHA-LAB-HYPOTHESIS-REGISTRY`
- Branch: `codex/WO-RESEARCH-20261128-ALPHA-LAB-HYPOTHESIS-REGISTRY`
- Base: `11058d27b50e518f764fe7ffb17e5be2e498a14b`
- Draft PR: [#3351](https://github.com/cinamoncandy/NUSA/pull/3351), initial implementation head `ed46793f604a9146441caa02d697596c7f230c64`.
- Scope: offline prospective-hypothesis registry core only.

## Implemented

- Added a local JSONL event registry with canonical frozen specs, explicit family K slots, append-only events, hash-chain validation, and fail-closed event transitions.
- Blocks data-access markers until all K slots for that family are registered.
- Preserves negative verdicts; a newly recorded, unadjudicated result keeps the projected state pending.
- A missing registry is unknown, not empty. Reads and non-registration writes fail closed; first creation is limited to an explicit `--initialize-new-registry` registration at a verified never-used path.
- Added CLI and usage/integrity documentation. No production ledger or hypothesis was created.
- No historical result was backfilled. No market data, order book, order, account, risk, service, workflow, or UI path is touched.

## Validation so far

- `node --check scripts/alpha-lab/hypothesis-registry.js`: PASS.
- `node --test scripts/alpha-lab/hypothesis-registry.test.js`: 13/13 PASS.
- `git diff --check`: PASS.
- `node scripts/aipos-work-order-index.js --check`: PASS.
- `node scripts/validate-aipos-yaml.js`: PASS (832 YAML files parse strictly; no duplicate keys).
- `XDG_DATA_HOME=/workspace/.local/share pnpm run preflight`: PASS.
- `pnpm install --frozen-lockfile --ignore-scripts`: PASS using `XDG_DATA_HOME=/workspace/.local/share`; lockfile unchanged.

## 2026-12-05 follow-up to the missing-ledger review finding

- The review found that `readRegistry()` treated `ENOENT` as a valid empty registry, which could forget prior IDs and fixed-K slots after a ledger disappeared.
- The follow-up makes reads fail with `REGISTRY_FILE_MISSING`. Registration can start a ledger only with explicit `initializeNewRegistry: true` / `--initialize-new-registry`; the flag is rejected for an existing file and is not accepted for other event types.
- A deleted ledger cannot be silently recreated: the default API and CLI paths fail and do not create a file. The explicit initialization flag is an operator assertion for a verified never-used path, not a recovery mechanism.
- Focused tests for this follow-up: 15/15 PASS; syntax check PASS; `XDG_DATA_HOME=/workspace/.local/share pnpm run preflight`: PASS; strict AIPOS YAML validation (834 files): PASS; work-order index: PASS; `git diff --check`: PASS. At the time of local validation, exact-head CI had not run for the correction; verify the PR's post-push head before review.
- The separately reported path-based TOCTOU and `O_NOFOLLOW` fallback concerns are not changed by this narrowly scoped correction and remain unresolved.
- Before updating the existing PR, current `main` was verified as `10bda0338d23141ea78e368977e179d853ac7d41`; PR #3351 is OPEN, Draft, and mergeable at its prior head `a3d3a8cfb49f50c1a6eb1b193dfa29bc719ab053`. Main is 640 commits past the PR base, but direct checks of all six changed paths found none on main, so this correction does not require a base refresh. The compare API file list is capped at 300 and was not treated as complete.

## GitHub exact-head evidence

- PR #3351 head `0b7edb297a809ae616098959a94a22c82ab6e2dd` was Draft, open, and mergeable when checked on 2026-11-28; GitHub reported it behind `main`.
- Exact-head CI run `46095924408`: PASS. Actual PAPER run `46095924366`: PASS.
- Required companions: read-only broker `46095924415`, LIVE transport readiness `46095924423`, LIVE activation rehearsal `46095924449`, and LIVE capability guard `46095924428`: PASS.
- Optional causal-regression checks were SKIPPED and are not counted as passes. No independent review is recorded.
- The AIPOS-only follow-up head `da6b54ff0c972d8db82d6f57f4e42326ba392a4d` passed exact-head CI `46114812378`, Actual PAPER `46114812488`, read-only broker `46114812435`, LIVE transport readiness `46114812409`, activation rehearsal `46114812537`, capability guard `46114812408`, and event bridge `46114810376`. Optional causal-regression checks were skipped, not passed.
- PR #3351 remains OPEN, Draft, mergeable, and behind main `8d66608caf36fdec5958a8780ceedb8dba546a10`; no independent owner review is recorded. Keep it Draft. This evidence-record update changes the PR head, so verify exact-head checks for the new commit before review/merge. No code, data, authority, or research artifact changed.

## Caveats and next actions

- Registration attestation and recorded timestamps are not cryptographic proof of prior data non-access or trusted time.
- The hash chain detects partial edits but a full ledger rewrite can recompute it; repository history and independent review are still required.
- Evidence references/hashes are recorded but referenced artifacts are not opened or independently verified.
- Keep the PR draft and work order `IN_PROGRESS` pending the owner's independent review. Verify checks on the current PR head before any review/merge. Do not merge, release, or register a real hypothesis as part of this implementation.

Safety: `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / realOrderAuthority=false / realTransferAuthority=false / aiAuthority=ZERO_AUTHORITY / FAIL_CLOSED`.
