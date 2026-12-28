# Pre-registration amendment: RET48 reads public candles instead of the host store (2026-12-28)

Korean summary (한 줄): 서버는 1분봉을 약 69일만 보관해 15.7개월짜리 RET48 판정을 할 수 없으므로, 같은 1분봉을 업비트 공개 자료에서 받아 판정한다. 빈 시간이 10%를 넘는 종목은 빼고 나머지로 판정한다(소유자 결정). 규칙, 기준값, 비용, 기간, 판정일, 합격 조건은 그대로이다.

Amends `docs/RESEARCH_PREREG_2026-11-24_FORWARD_CONFIRMATION_RET48_H24.md` (sections 1, 3 and 6a, and 7a). Written on 2026-12-28, after the span started (2026-12-11) and before any value of it was read: no span candle was requested for this change, and the reason is mechanical. It applies once merged and must be merged before the first quarterly record (2027-03-31).

## 1. Problem
The registration reads the host's one-minute candles over 15.7 months. The host store keeps the newest 100,000 candles per market (`researchCandleStore.ts`), about 69 days; the host report of 2026-12-28 shows 100,000 rows for every market. The first candles of the span would be deleted from about mid February 2027. Two results follow, whatever the rule is worth:
- at the first record of 2027-03-31 the start of the span is already gone, and at the decision more than 10 percent of the hours are missing: `DATA_INTEGRITY_FAIL`;
- every later check would find rows of an earlier record deleted: `ROW_DELETED`.

## 2. The change
1. The candles come from Upbit's public one-minute endpoint. `scripts/run-forward-ret48-public.js` fetches every one-minute candle, keeps the closes at the full hours, puts them into an in-memory table and calls the pinned functions of `scripts/run-history-mining-forward.js` unchanged. An hour whose last minute had no trade stays absent, as before.
2. The quarterly records (2027-03-31, 06-30, 09-30, 12-31) and the one decision (from 2028-03-31T00:00Z) run by hand through `.github/workflows/research-ret48-forward.yml` on a hosted runner. Each step refuses to run before its date and after it has succeeded once. The records hold hashes and counts only and are committed unread to `docs/research-data/forward-ret48-committed.json`.
3. The decision checks the hashes of the pinned files, needs all four records, and runs the pinned checks and the pinned `decide`. The first completed decision is the decision.
4. The host phase of amendment 7a stays off: `deploy/oracle/forward-ret48.json` is not added. No host release is needed.
5. A failed fetch, a delisted market (404) or an empty answer stops the run without a result; it is retried unchanged. If one of the four markets is announced to leave Upbit, its candles must be kept before that day under a separate amendment (as for the breadth filter), so that section 3 of the registration ("dropped and the others stay") can still be applied.

## 2a. A market with too many missing hours (owner decision, 2026-12-28)
The registration voids the study when any market misses more than 10 percent of its hours. The owner decided on 2026-12-28: **such a market is left out and the others are judged.** The share is computed as registered, over the whole span at the decision, from counts only. The result names the markets left out (`leftOutForMissingHours`). With no market left there is no verdict, and the floor of 200 trades still applies to what remains.

## 3. What does not change
Both rules and their limits, the four markets, entry, exit, costs, span, decision date, tests, seeds, the 200-trade floor, the level of the 10 percent bar and the pass conditions. The pinned file hashes of 2026-11-24 still hold.

## 4. Disclosures
- The host fills its store from its live feed and from the same public endpoint; single closes could differ from the public ones. The two sources were not compared, because that would read the span. All values of the study now come from one source.
- Upbit could correct an old candle. The quarterly records make that visible: a changed or deleted hour is `DATA_INTEGRITY_FAIL`, as registered.
- The candles are public, so blindness stays a convention, as in section 2 of the registration.
- The power statement is unchanged: a FAIL is likely even for a real but smaller effect.
- **KRW-NEAR is why section 2a exists.** By the host's row counts of 2026-12-28 it holds 22,177 one-minute candles since 2026-12-10T23:00Z where KRW-XRP holds 24,549, so about 9.7 percent of its minutes, and roughly of its full hours, have no close. Without section 2a a slightly quieter market would void the study for all four.
- Section 2a relaxes a registered integrity rule after the span started. It was decided from counts, before any value was read, and the bar stays at 10 percent; it is still a change in favour of getting a verdict and is reported as such with the result.
