# GitHub WIP/Lease event-file input handoff

Work order: `WO-OPS-20261215-GITHUB-WIP-EVENT-INPUT`
Branch: `codex/wip-envelope-eventfile-20261215`
Base `main`: `2bd2b1435544b7cce78913934e11f63c46837a5f`
Latest-main merge: `905330243e353add824f649ec53571fd848ce825`
Implementation/test head: `5e999d0224f69b1869298ace1e886613af056ce7`

## Change

Removed direct `${{ inputs.request_envelope }}` assignment from the workflow environment. The existing Node runner now reads `GITHUB_EVENT_PATH`, parses `inputs.request_envelope` as JSON, and rejects missing, malformed, empty, or over-64-KiB inputs. It does not echo the request. The existing authenticated request parser and mutation/preflight gates remain in place.

## Verification

- `node --test tests/github-wip-lease.test.js` at `5e999d0`: 38/38 passed.
- Synthetic encrypted `status` request recovered byte-for-byte from an Actions event fixture; mutation and preflight variables were `false`; mocked GitHub calls were GET-only; response remained encrypted.
- Missing event path, malformed JSON, missing/empty/oversized input fail closed.
- After merging latest main `2bd2b1435544b7cce78913934e11f63c46837a5f`, implementation/test head `5e999d0224f69b1869298ace1e886613af056ce7` passed the focused tests (38/38), workflow authority map (58), action pins, strict AIPOS YAML parsing (1069 files), and `git diff --check`.
- Published PR head `67e96f0f52485b282036bb931f5bba207a2c5a4a` passed exact-head CI run `50419067724`, Actual PAPER Public-Market Runtime Evidence run `50419067751`, and all four companion protection runs.
- One ESLint unused import in the existing test file was removed; final changed-file lint is clean.

## Boundaries and next action

No configured secret was read or printed. No GitHub WIP/Lease workflow dispatch, coordination-ref write, claim, secret/variable change, mutation enablement, or merge occurred. PR #3584 remains Draft. The recorded exact-head checks apply to `67e96f0f52485b282036bb931f5bba207a2c5a4a`; recheck CI after this metadata-only update. Independent review is pending.

Separately, read-only Deployment Convergence Receipt run 49578239288 passed for exact main `9d94550b44445fea0672b09546303504fcc045de`. This records runtime/distribution convergence only; release provenance remains `RELEASE_PROVENANCE_UNKNOWN` as designed.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
