"""Second computation of the surge avoidance result (own code, same author), and what other readings of the sale would give.
Written after the verdict and not used for it. Reads only the files that offline-surge-avoidance-test.js fetched; no network, no writes.
Usage: python3 -I scripts/offline-surge-avoidance-check.py <data dir>"""
import datetime, json, math, random, sys

MIN, DAY = 60_000, 86_400_000
FROM = int(datetime.datetime(2026, 5, 25, tzinfo=datetime.timezone.utc).timestamp() * 1000)
TO, HALF = FROM + 56 * DAY, FROM + 28 * DAY


def rows_of(directory):
    rows = []
    for market in json.load(open(f"{directory}/markets.json")):
        for bars in json.load(open(f"{directory}/{market}.json"))["spans"]:
            time, start, close = [b[0] for b in bars], [b[1] for b in bars], [b[2] for b in bars]
            free = -1
            for i in range(10, len(bars)):
                at = time[i] + MIN
                if not FROM <= at < TO or i <= free or time[i] - time[i - 10] != 10 * MIN or close[i] / min(close[i - 10:i]) - 1 < 0.03:
                    continue
                held = [j for j in range(i + 1, min(len(bars), i + 40)) if time[j] >= at + MIN][:12]
                free = held[-1] if held else i
                if len(held) < 12 or free + 1 >= len(bars):
                    sys.exit("an event without its twelve minutes or its sale: this check does not cover it")
                fill, sale, consecutive = start[i + 1] if time[i + 1] == at else close[i], start[free + 1], time[free + 1] == time[free] + MIN
                last = max(j for j in range(i, min(len(bars), i + 40)) if time[j] < at + 13 * MIN)
                clock = start[last + 1] if time[last + 1] == at + 13 * MIN else close[last]
                rows.append({"at": at, "now": sale / fill - 1, "later": sale / start[held[0]] - 1, "strict": (sale if consecutive else close[free]) / fill - 1,
                             "clock": clock / fill - 1, "held": (time[free + 1] - at) / MIN, "consecutive": consecutive, "outside": time[free + 1] >= TO})
    return rows


def line(label, rows, key):
    bp = lambda v: round(sum(v) / len(v) * 1e4, 1) if v else None
    days = {}
    for r in rows:
        day = days.setdefault(r["at"] // DAY, [0.0, 0]); day[0] += r[key]; day[1] += 1
    days, rng, means = list(days.values()), random.Random(1), []
    for _ in range(4000):
        pick = [days[int(rng.random() * len(days))] for _ in days]; means.append(sum(s for s, _ in pick) / sum(n for _, n in pick))
    means.sort()
    print(f"{label}: {len(rows)} events, {bp([r[key] for r in rows])} bp [{means[100] * 1e4:.1f}, {means[3899] * 1e4:.1f}], "
          f"A {bp([r[key] for r in rows if r['at'] < HALF])}, B {bp([r[key] for r in rows if r['at'] >= HALF])}")


def condition_on(directory, market):
    """Hours with data, and hours that start within 13 minutes after a surge: how often the condition would have stopped an hourly buy. No return is read."""
    data = json.load(open(f"{directory}/{market}.json"))
    on = set()
    for bars in data["spans"]:
        for i in range(10, len(bars)):
            at = bars[i][0] + MIN
            if FROM <= at < TO and bars[i][0] - bars[i - 10][0] == 10 * MIN and bars[i][2] / min(b[2] for b in bars[i - 10:i]) - 1 >= 0.03:
                on.update(t for t in range(at, at + 13 * MIN, MIN) if t % (60 * MIN) == 0)
    return data["hours"], len(on)


if __name__ == "__main__":
    rows = rows_of(sys.argv[1])
    line("registered now", rows, "now"); line("registered later", rows, "later")
    line("last close unless the very next minute traded", rows, "strict"); line("exactly 13 clock minutes", rows, "clock")
    line("held exactly 13 minutes", [r for r in rows if r["held"] == 13], "now")
    print("sale not in the very next minute:", sum(not r["consecutive"] for r in rows), "| sale at or after the window end:", sum(r["outside"] for r in rows), "| longest hold:", max(r["held"] for r in rows))
    print("a market that halves over the 56 days moves", round(math.log(0.5) * 13 / (56 * 1440) * 1e4, 2), "bp in 13 minutes")
    counts = {m: condition_on(sys.argv[1], m) for m in json.load(open(f"{sys.argv[1]}/markets.json"))}
    for m in ("KRW-BTC", "KRW-ETH", "KRW-SOL", "KRW-XRP", "KRW-DOGE", "KRW-NEAR"):
        print(f"{m}: condition on at {counts[m][1]} of {counts[m][0]} full hours")
    print(f"all markets: {sum(c for _, c in counts.values())} of {sum(h for h, _ in counts.values())} full hours")
