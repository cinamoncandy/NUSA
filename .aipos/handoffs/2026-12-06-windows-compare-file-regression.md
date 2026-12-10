# Handoff — Windows release compare temp-file regression

## Scope and review source

- Work order: `WO-OPS-20261202-WINDOWS-STABLE-PUBLISH-ON-APP-CHANGE`.
- Existing PR: [#3455](https://github.com/cinamoncandy/NUSA/pull/3455), branch `codex/windows-impact-large-compare`, OPEN/Draft at starting head `934f6de10835284cba974e4a979a2d81ad7fcfbd`.
- Base: `main` at `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`.
- The owner supplied and selected OpenCode using DeepSeek for this PR's advisory review in chat on 2026-12-06. This is not an official GitHub review or approval.

## Review observations and correction

The review found that the prior test extracted only the `jq --slurpfile` line and pre-created `COMPARE_FILE`; it did not execute `mktemp`, the `trap`, or the workflow's `printf` write. It also noted the 200 KB fixture demonstrated format handling but did not independently establish that the old command exceeded every platform's argument limit, and the test skipped missing `jq` but not missing `bash`.

The workflow now marks the complete file-backed `else` block with test anchors. The regression test extracts and executes that actual block in Bash, using the same `mktemp`, exit trap, `printf` write, and `jq --slurpfile` command. It compares the parsed input and verifies the exact temporary file is gone after the shell exits. Missing `jq` and missing `bash` each produce a test skip.

The 200 KB payload remains a **format-equivalence and file-lifecycle fixture**. It is not described as a reproduction of the original operating-system argument-size failure; the PR body will retain the original main-run evidence as the failure source and state the fixture's narrower purpose.

No workflow permissions, exact-main or CI gates, classifier behavior, signing, publish condition, or release steps changed.

## Local validation

- `node --test tests/windows-desktop-stable-release-workflow.test.js`: 17/17 PASS.
- Runtime, repository portability, platform-independent tests, Android release contract, strict AIPOS YAML, workflow authority map, and pinned-action validators were run directly; all passed.
- `node --check tests/windows-desktop-stable-release-workflow.test.js` and `git diff --check`: PASS.
- The `pnpm run preflight` wrapper could not start because pnpm attempted to create its default store at `the environment default user-level pnpm store path`, which is unavailable. Its component scripts listed above passed directly; no dependency or lockfile change was made.

No release workflow was dispatched. No release API response, CI artifact/log, signing credential, host, market data, or publication path was accessed.

## State and next gate

Validated workflow/test source commit: `828f1bf7d90af6edafaf44195f26bfaa61f98824`. Publish only to the existing #3455 branch after re-reading its remote head. Then verify exact-head CI and get a fresh review of that head. Keep the PR Draft; do not mark Ready, approve, merge, or publish a Windows release.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
