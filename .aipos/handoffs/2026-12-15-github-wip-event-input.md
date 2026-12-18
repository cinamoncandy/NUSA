# GitHub WIP/Lease event-file input handoff

Work order: `WO-OPS-20261215-GITHUB-WIP-EVENT-INPUT`  
Branch: `codex/wip-envelope-eventfile-20261215`  
Base `main`: `e711221af2c6ad0e7e9f0f334e51f314ce3c95ea`

## Change

Removed direct `${{ inputs.request_envelope }}` assignment from the workflow environment. The existing Node runner now reads `GITHUB_EVENT_PATH`, parses `inputs.request_envelope` as JSON, and rejects missing, malformed, empty, or over-64-KiB inputs. It does not echo the request. The existing authenticated request parser and mutation/preflight gates remain in place.

## Verification

- `node --test tests/github-wip-lease.test.js`: 38/38 passed.
- Synthetic encrypted `status` request recovered byte-for-byte from an Actions event fixture; mutation and preflight variables were `false`; mocked GitHub calls were GET-only; response remained encrypted.
- Malformed, missing, and oversized event inputs fail closed.
- After merging current main `e711221af2c6ad0e7e9f0f334e51f314ce3c95ea`, local source head `67b036f7db8ebf35849b0206c89e4dbf94536af1` passed WIP/Lease tests, workflow authority map, action pins, AIPOS YAML/provenance/drift/cross-AI conformance, runtime, portability, platform-independent tests, Android contract, changed-file ESLint, syntax, and `git diff --check`.
- One ESLint unused import in the existing test file was removed; final changed-file lint is clean.

## Boundaries and next action

No configured secret was read or printed. No GitHub WIP/Lease workflow dispatch, coordination-ref write, claim, secret/variable change, mutation enablement, or merge occurred. PR #3584 remains Draft. Prior exact-head CI run 49576187908 applies only to older head `4a2b1f723e38c9580aed0a99af74f082bec813d9`; fresh exact-head CI and independent review are pending after synchronizing with main.

Separately, read-only Deployment Convergence Receipt run 49578239288 passed for exact main `9d94550b44445fea0672b09546303504fcc045de`. This records runtime/distribution convergence only; release provenance remains `RELEASE_PROVENANCE_UNKNOWN` as designed.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
