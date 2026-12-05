# Pre-registration addendum: Alpha Lab cohort 1 public evaluation schedule (2026-12-01)

Status: **PRE-REGISTRATION ADDENDUM, committed before the first signal day (2026-12-06) and before any cohort 1 observation.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `realTransferAuthority=false`, `aiAuthority=ZERO_AUTHORITY`. It adds no authority and changes no gate, threshold, capital or hypothesis.

This addendum belongs to `docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md` (the registration) and to the status v2 design (`docs/ALPHA_LAB_PHONE_STATUS_V2_DESIGN_2026-12-01.md`, section 6.1 A). It exists as a separate document on purpose: the recorder workflow computes the registration hash from the bytes of the registration document on every run and compares it with the previous checkpoint, so that document must not change once the scheduled recorder has run (first scheduled run 2026-12-02 00:40 UTC). The pin below therefore lives here, not in the registration.

## 1. What is registered

- Schedule file: `research/alpha-lab/evaluation-schedule.json`, canonical JSON (keys sorted recursively, no insignificant whitespace, one trailing LF), 734 bytes.
- Cohort: `alpha-lab-cohort-1`; window starts `windowFromDay` 2026-12-06 (the first signal day, `FIRST_SIGNAL_DAY`).
- The three registered hypotheses, each with the same two public evaluation points (owner decision D1, 2026-12-01: the shortest points, 120 and then 30 days were rejected as too long):
  - after **20 OK observation days**: evaluation day **2026-12-25**, `lowSample: true` (a low-sample figure, labelled as such);
  - after **40 OK observation days**: evaluation day **2027-01-14**, `lowSample: false`.
- `maxNoDataDays` is 0: a window with any NO_DATA day publishes no figure for that point.
- `maxGapMarketDays` is **20** for every hypothesis (proposed by Claude, to be confirmed by the owner when this addendum is merged): at most 20 market-days of tolerated gaps (the recorder's own gap rule, up to 3 consecutive days per market) inside a window; above it the point publishes no figure. This is an availability condition for showing a figure, not a trading or risk limit; a lower value is stricter. The limit is the sum of the recorder's per-row gap counts over the window (each row counts the gap markets of the strategy leg and of the benchmark leg), and the same absolute 20 applies to both the 20-day and the 40-day window; because the 40-day window contains the 20-day one, the 40-day point is withheld at least as often. Withholding is the only effect: a figure is never published because of it. Changing it later requires a new schedule file, a new pin and a new commit that is visibly later than the first observation, so the exporter reports `SCHEDULE_UNVERIFIED` for the old points (design section 3).

## 2. Pin

The exporter reads the pin by one line rule: exactly one line of this document matching `^- Evaluation schedule: \`research/alpha-lab/evaluation-schedule\.json\`, sha256 \`([0-9a-f]{64})\``; zero or two matches is `SCHEDULE_UNVERIFIED`.

- Evaluation schedule: `research/alpha-lab/evaluation-schedule.json`, sha256 `9c004318b636d86e3223ffb3bdb3a8ea3edc95e3deaa8fc688dcac56194f8f46`

## 3. Why a point can be shown

A point is published only when the schedule bytes hash to the pin above, the observation chain verifies (hash chain and checkpoint), the schedule commit is an ancestor of the first observation run and earlier than it (GitHub evidence, not a timestamp in the rows), the window has exactly the registered number of OK days and no NO_DATA day, and the gap sum is within the limit. Otherwise the point shows `NOT_DUE` or `WITHHELD` with a reason and no return figure. Nothing here is a verdict: a figure at either point is an exploration of the registered rule, and any threshold crossing still goes to independent review before it can matter.

## 4. Not changed

The registration document, `scripts/alpha-lab/cohort1.js` (pinned by hash in the registration), the recorder workflow, the registry and every hypothesis, hold, cost and gate are untouched. This addendum reads no market data.
