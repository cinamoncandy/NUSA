# Pre-registration amendment: delisted markets of the breadth filter (2026-12-28)

Korean summary (한 줄): 상장폐지되는 종목은 업비트에서 과거 가격까지 사라지므로, 마지막 거래일에 그 종목의 일봉을 보관해 두고 평가 때 그 자료를 쓴다. 규칙, 종목 56개, 날짜, 합격 조건은 그대로이다.

Amends `docs/RESEARCH_PREREG_BREADTH_FILTER_2026-11-25.md` and `docs/RESEARCH_PREREG_AMENDMENT_2026-11-26_BREADTH_STAGED_LOOKS.md`. Written on 2026-12-28, during the held window and before the first look (2027-01-05). No candle of a registered market was read for it and no look has been computed; the reason is mechanical and does not depend on any result. It applies once merged, and only to looks fetched after that.

## 1. Problem
The registration keeps the loss of a delisted market in the result. Upbit answers 404 for a delisted market for every day, also for the days before the delisting (seen on 2026-12-28 for KRW-SRM, KRW-LUNA, KRW-NU and KRW-REP). The fetch step stops on a 404, so one delisting would block every later look, and the candles needed for the registered rule would no longer exist.

Known on 2026-12-28, all 56 markets still trading:

| Market | State | Last trading day (UTC day) |
|---|---|---|
| KRW-WAVES | end of trading announced, 2027-01-11 15:00 KST | 2027-01-11 |
| KRW-AHT | end of trading announced, 2027-01-18 15:00 KST | 2027-01-18 |
| KRW-KAVA | investment warning, no end of trading found | none |

The dates come from press reports and the title of the Upbit notice; the notice page itself could not be opened from the research environment. L30 is not affected; L60, L90 and L183 are.

## 2. The change
1. On the last trading day of a registered market, after 00:00Z and before trading ends, its closed daily candles are fetched once and kept as `scripts/alpha-lab/breadth-delisted/<market>.json` (`breadth-look.js archive`). The step prints counts, dates, days without a candle and a hash, never a price. The hash is posted on GitHub the same day, before any look that uses it, so a later replacement would show.
2. A look fetches every market live as before. Only when Upbit answers 404 for a market after its announced end of trading is its archive used, cut to the look's own days. The manifest names the archive, its hash and its fetch time.
3. The look accepts an archive only for a market and end of trading listed in `DELISTED_TRADING_END`, kept on that day before trading ended. No archive, a changed one, one of another market or day, one with a malformed, unordered or repeated candle, an unnamed gap or too little history, or one that does not reach the day before the last trading day: the look fails, as before. Another market is added to the list by a reviewed change.
4. The candle of the last trading day never closes under the registered definition, so it counts as missing: the market is held flat that day and is out from the next signal day. That is the registered rule for a market without a candle on D+1.

## 3. What does not change
The rule, the 56 markets, eligibility, costs, benchmark, looks, run times, pass conditions, placebo and the one-computation rule.

## 4. Disclosures
- An archived market is the one exception to "candles fetched after the run time". Its days are closed when they are kept, so later knowledge cannot change them.
- The move between the last closed candle and the end of trading on the last day is not in the result. It is the same for the filtered version and the benchmark on an invested day.
- If the archive step is missed, the affected looks cannot be computed as registered. Any substitute needs its own amendment before the look.

## 5. Collection schedule and record (added 2026-12-29; no rule, market, date or pass condition changes)
Checked on 2026-12-29 (KST). All 56 markets are still listed by `market/all`; WAVES, AHT and KAVA carry the investment warning.

| Market | What is known | Source and how far it was checked | Collection |
|---|---|---|---|
| KRW-WAVES | trading ends 2027-01-11 15:00 KST | copy of the Upbit notice of 2026-12-11 (xangle.io, "업비트 공지"); the original page was not opened | 2027-01-11, 09:20 KST, again until 15:00 on failure |
| KRW-AHT | trading ends 2027-01-18 15:00 KST | text of the Upbit notice of 2026-12-18, read through a search index (`upbit.com/service_center/notice?id=6f2b5f63-00e6-403d-b89f-b6e4cf365838`); the page itself was not opened | 2027-01-18, 09:20 KST, again until 15:00 on failure |
| KRW-KAVA | warning extended, no end of trading announced | press copy of the Upbit notice of 2026-12-17 (economybloc.com/article/131016); its period reads "~1월 3주차(1월 18일~1월 15일)" and contradicts itself | none yet; the notice is looked up again on 2027-01-16, 01-18 and 01-22 |

The Upbit notice service refuses this research environment, so the owner should confirm a date on the Upbit site before relying on it.

Steps on a collection day:
1. After 09:00 KST (00:00Z) and before 15:00 KST: `node scripts/alpha-lab/breadth-look.js archive <market> <last-trading-day> scripts/alpha-lab/breadth-delisted/<market>.json`. It refuses any other day and never overwrites.
2. Commit and push the file at once. The commit message and a GitHub comment of the same day state: source (`api.upbit.com/v1/candles/days`), time of collection in UTC, SHA-256, first and last day, number of candles and the days without one. No price is printed.
3. Both archives go into one data-only pull request that must be merged before the L60 look of 2027-02-04 12:00 KST.
4. If an end of trading is announced for another registered market, it is first added to `DELISTED_TRADING_END` by a reviewed change; its archive is still kept on the last trading day even when that review is not finished.
