# NEXUS baseline, 2026-12-17

Measured with `node scripts/nexus-metrics.js --prs 3585,3587,3590,3591,3592,3593,3594,3595,3596` (read-only GitHub data). These are the 9 PRs Claude delivered on 2026-12-15 to 12-17. **n = 9: this is a starting point, not a trend.** Only time and failures are counted; PR count, code size and report count are not performance.

| Measure | Value |
|---|---|
| PRs merged | 9 of 9 |
| Median lead time, PR created to merged | 19 min |
| Longest lead time | 282 min (#3592: the audit went stale when #3593 merged, then a new critical vite advisory failed the Security gate) |
| PRs with a CI failure | 2 of 9 (#3593: Windows spawn timeouts in my own tests; #3592: the vite advisory, not caused by the PR) |
| Total CI failures | 2 |
| Median duration of the last green CI | 9 min |

Lead time includes waits for the owner's Ready word (for example #3596, 154 min) and for the audit and release path, so it is a delivery-time number, not working time.

Other baselines from 2026-12-16, measured by hand from run logs:

- Host release: runs #12 to #17 failed on a stale or doubled SOURCE_SHA input (each refused within about 6 seconds); #18 and #19 succeeded after the owner typed the 40 characters by hand. About 4 hours from the first attempt to the first success.
- Event-loop stalls: 114 in 30 min after release `30f189eb` (max 15 s).

Not yet measured: tokens, recovery time after an interruption, repeated-error counts, conflicts. Each needs a data source that does not exist yet; none is estimated here.

Re-run the same command later on a new set of PRs and compare medians and failure counts. Compare like with like (same kind of change) and always read `n`.
