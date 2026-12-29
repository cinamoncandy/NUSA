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
