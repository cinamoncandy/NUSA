# Is NEXUS speeding up development or slowing it down? Measured 2026-12-19

All numbers come from `git log`, `gh api` reads, `node scripts/nexus-metrics.js` and the session transcript. Window: 2026-12-15 to 2026-12-19 (UTC). Nothing here is an estimate unless it says so.

## What was measured

| Measure | Value |
|---|---|
| PR delivery, created to merged (PRs 3627 to 3632, n = 6) | median 11 min (baseline 12-17: 19 min, n = 9); longest 34 min (#3632) |
| CI failures on those PRs | 0 of 6 |
| NEXUS size | 2,726 lines (11 CLI files 744, 10 library files 790, 11 test files 1,017, 4 docs 175) |
| Commits touching NEXUS code, tests, docs or registry, 12-15 to 12-19 | 34 of 71 (48%); per day (UTC): 12-16 8 of 15, 12-17 15 of 19, 12-18 8 of 13, 12-19 3 of 11 |
| Real use of `nexus flow` | 11 guarded deliveries 12-17 to 12-18 09:51 UTC; 0 of the 6 PRs 3627 to 3632 |
| Output tokens per day (this session) | 12-15 222k, 12-16 302k, 12-17 532k, 12-18 329k, 12-19 320k |
| Bash calls that are wait loops | 12-17 81 of 285 (28%), 12-18 63 of 165 (38%), 12-19 38 of 146 (26%) |
| Time from merge to the owner having a release SHA (3 cycles) | given 12 to 17 min after the only CI run a release needs had succeeded (ci.yml on main: 7 to 9 min after merge) |
| Audit failures this session | 2 of the last 4 merges (#3632, #3633), each about +20 min; both failed within seconds of a draft toggle made right after CI completed |
| End to end for a runtime fix (#3628) | merge to owner start of release 137 min (owner availability), release 19 min (backup 14), restart observation window 20 min |

Not measured, no data source: credits, rework rate, time per working stage inside one agent turn.

## Reading

- NEXUS did not slow the delivery chain: PR lead time went from 19 to 11 min. Its cost is attention: 48% of recent commits, peaking at 79% on 12-17, and the guarded flow stopped being used when the work moved to finding a cause.
- The measured losses came from hand-made waiting: improvised loops, an extra wait for checks a release does not need, and a draft toggle that collided with the audit that starts by itself.
- The largest single wait (137 min) is the owner's availability for the host release; code cannot shorten it, only batching fixes into one release can.

## Decisions taken from the numbers

1. Freeze NEXUS features. Only defects found in real use are fixed; no new tools, no new records. Target share of effort: 10%.
2. Keep the 7 logical layers. The one addition, `nexus ship` (EXECUTION), replaces the improvised waiting with a single command that waits for the merge and prints the release SHA when ci.yml on main succeeded, never toggles draft while an audit exists for the head, and never merges. Its test replays the PR 3632 incident.
3. Two measured lessons are in the registry (`never-toggle-draft-after-ci-completes`, `release-sha-needs-only-main-ci`).
4. Batch fixes into one release when they are ready within the same hour.

## How to re-measure

Same commands, a later window, same kind of change: `node scripts/nexus-metrics.js --prs <list>`, the `git log` commands above restricted to a date range, and the transcript counts. The improvement targets of the directive (50% shorter, 30% fewer tokens, half the rework) are not claimed; the next comparison decides.
