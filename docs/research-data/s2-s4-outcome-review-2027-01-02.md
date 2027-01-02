# Independent review of PR #3782 at 115dd325fe33679b1c6b6417bba218d208504f8c (base 67eb3622)

## Verdict: FAIL (text only: no P1, one P2, eight P3)
The recorded RESULT is right. One new causal conclusion does not follow from the counts, and I can break it with the repository's own code. It stands in three places and is a small wording fix.

## P2 (fix before merge)

**P2-1. The claim that a collector-wide stop is not the cause for S2, S4 and S5 is false as an exclusion.**
Where:
- doc "추론한 것", the "따라서 S2, S4, S5에서 …" bullet
- work order `unverified`: "a collector-wide stop is ruled out as the cause … by inference from the counts"
- PR body, "추론" line

The premises are correct (16 of 17; 303 of 336; at most 33 common hours). They only exclude a collector-wide stop as the **sole** cause. Common gaps use up the allowance that per-market gaps then exceed.

I ran the real `eligibleMarkets` functions on 100 invented markets, all with tight spreads:

| Case | Eligible |
|---|---|
| S5: 30 hours missing for all, plus 4 more hours in 75 markets | **25** |
| S5: only those 4 hours in 75 markets | 100 |
| S5: 33 common hours missing / 34 common hours missing | 100 / 0 |
| S2/S4: 10-15 midnight missing for all, plus 11-01 midnight in 64 markets | **36** |
| S2/S4: only 11-01 missing in 64 markets | 100 |
| S2/S4: only 10-15 missing for all | 100 |

So 25 and 36 can both occur with a common stop as a necessary cause.

A common stop inside the S5 training span is also likely. `.aipos/handoffs/2026-11-17-main-handoff.md:158` records a host release on 2026-11-23 (backup ended 09:00Z, controller release 09:04Z), and line 152 says each release has a 40-56 minute backup.

Correction:
- Doc: "따라서 수집 전체의 멈춤**만으로는** 설명되지 않는다. 호가 차이 기준이나 종목마다 다른 빈 시각이 함께 있어야 한다. 전체 멈춤이 허용된 빈 시각(S5는 33시간, S2·S4는 구간 맨 앞이나 맨 끝 자정 하나)을 먼저 써 버려 수를 줄였을 수는 있다."
- Work order: "ruled out as the **sole** cause". Make the same change in the PR body.

## P3 (notes)

1. **S3, "많이 비었다" is not shown.** S3 needs 92 of 102 pairs. In the same simulation six isolated non-midnight times missing for all markets already give 0 (five give 100), and S2 stays at 100. Write "적어도 몇 개(따로 떨어진 시각이면 6개)만 비어도 0이 된다".
2. **KRW-XRP 115/192 and 32 of 308 use a different data rule.**
   - The older study counts an hour only if five books exist (t, -15m, -60m, -240m, +60m): `scripts/run-orderbook-study.js`, `rowsFor`. One missing hour removes about four rows (`docs/RESEARCH_PREREG_2026-11-25_ORDERBOOK_60M_THIRD.md` section 1).
   - So 115/192 is not "hours with a book". The numbers themselves match their sources.
   - The earlier version said "자료 조건이 달라"; that caveat was dropped. Restore it.
   - The cited design file gives only 32/308 and the data range. The training span 11-26..12-04 is in the third registration, so cite that too.
3. **The ledger sentence is true on current main but omits #3518.** With #3518's `experiments.json`, the recommendation is already `OHLCV+INTRADAY+ALL_KRW+RULE`, and adding the five entries does not change it. Add: "#3518이 먼저 들어가면 추천은 이미 호가가 아니며 다섯 항목은 추천을 바꾸지 않는다."
4. **The ledger requirement for S5 is overstated.** Only the S2-S4 registration names `experiments.json` ("What a result changes"). The S5 file never mentions it; it says "the first outcome is recorded". Separately, the 2026-10-31 handoff treated the older study's INSUFFICIENT_DATA as "not an experiment in the ledger's configuration/holdout count", a useful precedent for the open question.
5. **The cohort 1 owner decisions are incomplete.** Besides lifting the 12-17 hold, #3780's plan section 4 (items 3 and 4) asks for two more:
   - failing a run on HTTP errors, which departs from registration section 4
   - the overlap with the V2 and RET48 "no read" promises

   Add "#3780이 요구하는 다른 소유자 허용 포함".
6. **The 2027-01-01 recheck has no citation.** It exists only on the unmerged branch `claude/study-recheck` (07417e0b4, `WO-RESEARCH-20270101-STUDY-RECHECK`, by the same author). The description is accurate. Name the branch or say it is unmerged.
7. **PR body: "수익이나 p값은 계산되지 않았다" is slightly too broad.** `dailyCrossSectionStudy.js:104-117` computes single-trade net values in memory before the 60-market check. No mean, excess or p-value is computed, and nothing is printed. The document's own wording is correct.
8. **The receipt needs a fixed review file.** `checkHoldoutRelease` requires `reviewSha256` (`scripts/alpha-lab/cohort1.js:250`). The first review is not in the PR's comments or reviews. Save the cited review as exact bytes, or its hash cannot be checked later.

## Checked and correct

**1. Earlier findings**
- (a) The out-of-span collector stops are gone, but the replacement conclusion is P2-1.
- (b) Is fixed. The S2-S4 deadline "about 2026-12-29 … must happen before then" is quoted correctly. So are the S5 per-hypothesis rule, the data-defect condition, "until about 2027-02-05", and "a re-run cannot bring the deleted days back".
- The notes on receipt prerequisites, the source of 01-10, holdout gaps, the universal negative and the missing database checksum are addressed.
- A missing interior midnight for all markets gives 0 eligible (simulated).

**2. Raw output**
- The SHA-256 is ee78e804…604c700. Every table number matches.
- S4 (115 picks, 5 gaps, 5 marked) and S2 (1 of 55 marked) match.
- S4's maximum of 150 is right, and 115 does imply decisions with fewer than five usable markets. That 27 of 30 cannot be judged from this is also right.
- Fewer than 60 eligible markets forces 0 cohorts whatever the holdout data.

**3. Ledger evaluation (run on `researchMetaLearning.ts`)**

| Input on current main | Recommendation |
|---|---|
| Base | `ORDERBOOK+INTRADAY+ALL_KRW+ML` |
| Plus five ORDERBOOK/1d/ALL_KRW/RULE entries, configs 1 or 0 | `TRADES+DAILY+ALL_KRW+ML` |
| S3 as 240m and S5 as 15m; all 15m; 15m+1d; universe 36, 5 or 0; S2 alone | `TRADES+DAILY+ALL_KRW+ML` |
| `designFlaw: true`, configs 1 or 0 | `TRADES+DAILY+ALL_KRW+ML` |

- The sentence holds for every classification I tried.
- `designFlaw` does **not** solve it. It only leaves the combination untried, while `experiments` still rises and removes the novelty point (lines 84-90, 101).
- An added status field is ignored: the output is byte-identical.

**4. Consistency**
- Finalising without the re-run is allowed: both registrations say "may be re-run ONCE".
- The order is right. The receipt needs status FINALIZED_AND_RELEASED plus result and review hashes, and the registration requires a "reviewed receipt".
- The workflow requires run N-1 to have succeeded. GitHub shows run 6 (12-07) as the last success and runs 7-31 all failed, so the receipt alone is not enough.
- The 12-17 handoff confirms the hold. KRW-WAVES is in the universe file, and the 01-10 reasoning is in #3780.

**5. Scope and safety**
- Exactly three added files, with no code, threshold, registration, authority, host or receipt change.
- The yaml parses and its review history matches the history you gave me.
- Both design hashes match the frozen constants. The study code, including libraries, is identical between 95d8a85e and head, and was merged 2026-10-21/22, before both deadlines, so no study is VOID.
- The two study test files pass 27/27.
- CI on this exact head is green: 13 checks succeeded, 2 were skipped.
- `aipos-work-order-status.test.js` could not run in my checkout (`js-yaml` not installed).

## Could not verify
- The host run, its time, that it was the only run, and the deployed version.
- The database copy, its checksum (not printed) and its backup location.
- The eligible counts themselves, which would need the real rows.
- The owner's decision at 10:35 KST, beyond the author's record.
- The KRW-WAVES end time and the "last safe run" beyond #3780's text.
- What the first review actually said.

## Separate statement (point 6)
**I agree.** As an independent non-author reviewer, I find that the registered outcome of S2, S3 and S4 is correctly read as `INSUFFICIENT_DATA`. It is neither pass nor fail. It may be treated as final without the optional re-run, given the recorded owner decision.

Basis:
- The output has 36, 0 and 36 eligible markets against a required 60 per decision, which forces 0 covered decisions of 30, 180 and 30.
- The code therefore returns exactly the printed status and reason.
- The code and design bytes are the frozen ones.

P2-1 concerns the explanation, not the result, and does not affect this agreement.

This statement is bound to:
- raw output SHA-256 `ee78e8043e4d941bb3389fe99dba2959da592a57eed0c531dd55bd95f604c700`
- dataset SHA-256 `727eb307f8515c81da8b9e25ba973f2ecc7d4bb4b1be97b57bebf58e0363940d` (32,240 rows), as printed
- design SHA-256 `c5308ca4688f48848b585e1d6a7332c1af6025ceea0f472ae773ff3802fd00dc`

It does not cover:
- authenticity of the host run, database copy or checksum
- correctness of the eligible counts or of the collected data
- whether any earlier scoring took place
- authenticity of the owner's decision
- why the counts were low
- any view on whether the strategies make money
- S5, which is outside the receipt's "S2-S4" scope (its result also reads correctly: 25 < 60, 0 of 336)
- approval of the receipt, of #3780, of restarting cohort 1, or of merging this PR

I edited nothing in the checkout and changed nothing on GitHub. GitHub was used for reads only.
