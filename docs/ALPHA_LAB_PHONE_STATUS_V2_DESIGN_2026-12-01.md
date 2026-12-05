# Alpha Lab phone status v2: recording state, gated evaluation, review scope (DESIGN, 2026-12-01)

Korean summary (한 줄): 폰 알파랩 화면이 지금은 가설 이름, 등록 상태, 다음 확인일, 기록된 판정 다섯 가지만 받는다. 이 설계는 (1) **기록 상태와 연구 판정을 따로** 보내고, (2) **평가일 전에는 수익률을 아예 내보내지 않으며**, (3) 공개 결과에는 **같은 기간의 전략·대조군·차이 세 수치**를 함께 담고, (4) **검토를 관측 범위(마지막 검토일 + 기록 해시)에 묶고**, (5) 기존 5필드 계약을 깨지 않는 **전환 순서**를 정한다. 코드·권한·한도 변경 없음, 효과 없음.

Status: **DESIGN, docs and work order only.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`, FAIL_CLOSED. Protected market data (S2-S4 prices 2026-11-05..2026-12-05, order book from 2026-11-25T19:00Z) is not used in this design; every test is synthetic. Nothing here changes `scripts/alpha-lab/cohort1.js` (its sha256 is pinned by the pre-registration; a change there is a new registration).

## 1. Where things stand (verified on main, 2026-12-01)
| Piece | State |
|---|---|
| Registry (#3355), screener (#3357), status export (#3360), phone status (#3366), cohort 1 recorder (#3363) | merged |
| Phone contract `packages/contracts/src/alphaLabStatus.ts` | exactly five fields per hypothesis (`id`, `shortNameKo`, `state`, `nextLookDate`, `lastVerdictCode`), every outcome `CLAIMED_*`, extra fields refused (`ALPHA_LAB_STATUS_ENTRY_INVALID`) |
| Recorder summary (`summarizeRows`, cohort1.js) | already computes `strategyNetReturn`, `benchmarkReturn`, `excessReturn` (compounded over OK days, all `null` when any NO_DATA day), `okDays`, `noDataDays`, `flooredDays`, `gapMarketDays`, `droppedMarkets`, `verdict` (`OPEN` or `PASS_PENDING_REVIEW`), `lastHash` |
| Recorder run state | rows and closes live in a **GitHub Actions artifact** (hash-chained, checkpoint anchor in the run log), **not on the host**; the host registry file holds only registrations and claims |
| Gap | the phone receives neither the recording state nor any return, and nothing ties a review to what was reviewed |

**Consequence for the design:** the data the phone needs (recording state, returns) is produced outside the host, so the design must also fix **how it reaches the phone** (section 8).

## 2. Two tracks, never merged (item 1)
A hypothesis carries two independent blocks, so a broken recorder never erases a research verdict and a verdict never hides a broken recorder.
- **`research`** (today's five fields, unchanged in meaning): registration state, next look date, the recorded claim (`CLAIMED_*`). Source: the registry.
- **`recording`** (new): the health of the daily observation chain.
  - `status`: `NOT_STARTED` (before the first signal day), `RECORDING` (last good day is current), `STALE` (last good day older than expected, no failure seen), `INTERRUPTED` (a failed scheduled run is the latest event), `UNKNOWN` (source unreadable or too old to judge).
  - `lastGoodObservationDay` (`YYYY-MM-DD` or `null`): the last day of the **verified** chain (chain, anchor and checkpoint all pass), never the last day a run tried.
  - `okDays`, `noDataDays` (integers).
  - `interruption` (`null` or `{ sinceDay, reasonCode, runId }`): `reasonCode` from a fixed list (`RUN_FAILED`, `PREDECESSOR_MISSING`, `ANCHOR_MISMATCH`, `ARTIFACT_EXPIRED`, `GENESIS_BLOCKED`, `OTHER`). Never free text from a log.
  - **Run link source:** only the numeric `runId` is stored. It comes from the trusted GitHub event (`github.event.workflow_run.id` of a tiny publisher workflow that runs `on: workflow_run` of the recorder, section 8), never from log text. The phone builds the link itself as `https://github.com/cinamoncandy/NUSA/actions/runs/<runId>` from a constant prefix; an arbitrary URL is never accepted or opened.
- A hypothesis with `recording.status != RECORDING` still shows its `research` block unchanged, plus an explicit "기록 끊김 · 마지막 정상 관측일 …" line. `INTERRUPTED`, `STALE` and `UNKNOWN` are never rendered as normal, verified or green.

## 3. Evaluation is gated, and withheld means no numbers (item 2)
- **Pre-registered evaluation rule.** A new committed file `research/alpha-lab/evaluation-schedule.json` (canonical JSON; the exact shape is defined once in section 6.1 A) is committed by an **owner-approved PR before the first observation: the schedule must be merged before the first signal day 2026-12-06 and, because its ancestry must precede the first observation run, as early as possible** (the first signal day is 2026-12-06; 2026-12-08 is only the first observation the owner will see). Its sha256 is written into the **pre-registration addendum** `docs/RESEARCH_PREREG_2026-12-01_ALPHA_LAB_COHORT1_EVALUATION_SCHEDULE.md` in the same PR (corrected 2026-12-01: not into the registration document itself, because the scheduled recorder hashes the registration bytes on every run and a changed registration document would break the cohort 1 chain for good; the first scheduled run is 2026-12-02 00:40 UTC, so the registration document is frozen from then on); the exporter refuses to publish any number unless the file's hash equals that pinned hash **and** the schedule was fixed before observation began, shown as below. This keeps the evaluation rule fixed before data exists and inside Git, with no change to `cohort1.js`.
- **Proof that the schedule predates observation (corrected 2026-12-01).** The first version of this design relied on a `recordedAtUtc` on the first observation row; **cohort 1 rows have no such field** (the cohort 1 row carries only `day`, `status` and the computed values), so that check cannot exist. The evidence is instead taken from GitHub, never from a timestamp inside the schedule file or the rows, and is **injected** into the pure exporter by the publisher step: (1) `scheduleCommit = { sha, committedAtUtc }`, the last commit on main that touched `research/alpha-lab/evaluation-schedule.json` (`git log -1 --format=%H%x09%cI -- <file>`, the committer time GitHub sets when the PR merges); (2) `firstObservationRun = { id, headSha, createdAtUtc }`, the earliest successful run of the recorder workflow whose checkpoint manifest shows at least one observation day, read from the Actions REST API (trusted run metadata); (3) `scheduleIsAncestorOfFirstRun`, the result of `git merge-base --is-ancestor <scheduleCommit.sha> <firstObservationRun.headSha>` computed by the publisher. **Primary test is the ancestry (clock-free):** the schedule's commit must be an ancestor of the commit the first observation run executed on. **Secondary test:** `scheduleCommit.committedAtUtc` is earlier than `firstObservationRun.createdAtUtc`. If any input is missing, malformed, or either test fails, evaluation is `WITHHELD` with `SCHEDULE_UNVERIFIED`; the exporter never infers it. The file's content hash is also checked to equal the value pinned in the pre-registration document, and any later edit of the schedule file (a newer last commit that is not an ancestor of the first run) is itself `SCHEDULE_UNVERIFIED`.
- **Several fixed points, each published once.** Each evaluation point is a pre-registered day; a point is published once, covers exactly `windowFromDay..evaluationDay`, and a later point does not rewrite an earlier one. Early points are labelled **low sample** on the phone ("중간 결과 · 표본 적음") and never change the e-process or any claim.
- **Window rule.** The published result covers exactly `windowFromDay..evaluationDay` of its point, never later days; later observations keep accumulating but are not part of the published figure (no peeking at a longer run).
- **Status values** (`evaluation.points[].status`, one object per pre-registered point, exact shape in section 6):
  - `NOT_DUE`: today (UTC date of the exporter) is before `evaluationDay`, or the observation chain has not reached it. **No return field is present at all** (the keys are absent, not zero or null-with-hint).
  - `WITHHELD`: due, but any of these holds: date unknown or unparsable (`DATE_UNKNOWN`), exporter clock earlier than the last observation (`CLOCK_INVALID`), schedule hash mismatch or file missing (`SCHEDULE_UNVERIFIED`), chain or anchor not verified (`CHAIN_UNVERIFIED`), `okDays < minimumOkDays` (`TOO_FEW_DAYS`), any NO_DATA day (`NO_DATA_DAYS`), gap markets above the pre-registered limit (`GAP_MARKETS`), stale recording at the evaluation day (`RECORDING_STALE`), flooded or invalid summary (`SUMMARY_INVALID`). Carries only `reasonCode`; **no return field**.
  - `PUBLISHED`: every check above passed; carries the three figures (section 4).
- **Default is no numbers.** Any code path that is not an explicit `PUBLISHED` produces no figure; a test pins that the serializer cannot emit a return key unless `status === "PUBLISHED"`.

## 4. The published result: three figures, one period (item 3)
`evaluation.points[].result = { fromDay, toDay, okDays, strategyNetReturn, benchmarkReturn, excessReturn }`, all computed by the **recorder's own `summarizeRows` fields** over the same OK days (cost-net strategy, the basket control, and their difference in percentage points; the difference is the difference of the two cumulative returns, which is what the recorder already computes). The contract requires `excessReturn == strategyNetReturn - benchmarkReturn` within 1e-9 and the same window for all three.
- **Phone rendering rule (loss stays a loss).** Figures are shown as three labelled values side by side: `전략 −19.0% · 대조군 −36.0% · 차이 +17.0%p`. A negative `strategyNetReturn` is drawn with the loss colour, an explicit minus sign and the word "손실"; the positive difference is neutral and reads "대조군보다 17.0%p 덜 잃었어요", never green and never labelled profit. A positive strategy return is shown plainly without a "success" label. The three numbers never appear without the period (`from..to`) and the line "기록된 주장 · 서버가 검증한 결과 아님".
- Percent formatting uses a fixed rule (one decimal, true minus sign U+2212, tabular figures); the figures are never rounded into a sign change (a value in (-0.05%, 0) renders `−0.0%`, not `0.0%`).

## 5. Reviews bound to the observation range (item 4)
- **Review record** (append-only, hash-chained, added by pull request so merging is the authentication): `docs/research-ledger/alpha-lab-reviews.jsonl`, each row `{ hypothesisId, reviewedThroughDay, recordTipSha256, observationCount, verdictCode (CONFIRMED | REJECTED | NEEDS_MORE_DATA), reviewerKind ("independent-review"), reference (PR number or commit sha), reviewedAtUtc, prevRowSha256 }`. `recordTipSha256` is the observation chain hash **at** `reviewedThroughDay`.
- **Scope computation (exporter, from the chain):** `review.coversThroughDay`, `review.observationsSinceReview` (OK or NO_DATA rows after that day), `review.currentTipMatches` (true only when the recomputed chain hash at `reviewedThroughDay` equals the stored `recordTipSha256` **and** that day is still in the verified chain). The phone shows "검토 12-20까지 확인 · 이후 관측 9일은 검토 범위 밖" whenever `observationsSinceReview > 0`, and never shows an unscoped "검토 완료". A mismatched tip is shown as "검토한 기록과 지금 기록이 달라요" and does not count as a review.
- A review never changes `research` or `evaluation.points`; it is displayed beside them. `CONFIRMED` is still labelled as a recorded independent review, not as a live permission or a PAPER admission.

## 6. Contract v2 (exact shape)
`schemaVersion: 2`, `hypotheses`: array. Every object below has **exactly** the listed keys (no more, no fewer unless a key is marked conditional), every enum is closed, dates are `YYYY-MM-DD`, numbers are finite, strings come from fixed lists only.

**Hypothesis**
```
{ "id": string, "shortNameKo": string,
  "research":  { "state": <v1 state>, "nextLookDate": date|null, "lastVerdictCode": <v1 CLAIMED_* code>|null },
  "recording": { "status": "NOT_STARTED"|"RECORDING"|"STALE"|"INTERRUPTED"|"UNKNOWN",
                 "lastGoodObservationDay": date|null, "okDays": int>=0, "noDataDays": int>=0,
                 "interruption": null | { "sinceDay": date, "reasonCode": "RUN_FAILED"|"PREDECESSOR_MISSING"|"ANCHOR_MISMATCH"|"ARTIFACT_EXPIRED"|"GENESIS_BLOCKED"|"OTHER", "runId": positive int } },
  "evaluation": { "points": [ <EvaluationPoint>, ... ] },      // 1 to 4 entries when schedule is verified
  "review": null | { "reviewedThroughDay": date, "recordTipSha256": 64 hex, "observationCount": int, "verdictCode": "CONFIRMED"|"REJECTED"|"NEEDS_MORE_DATA", "coversThroughDay": date|null, "observationsSinceReview": int>=0, "currentTipMatches": boolean } }
```
`interruption` is required (non-null, with `reasonCode` and `runId`) when `recording.status` is `INTERRUPTED`, and must be null for `STALE` (stale = no failure seen) and for `RECORDING`/`UNKNOWN`; `runId` is only a number, the phone builds the link from a constant prefix (section 2).

If the evaluation schedule is missing, malformed, or fails its pinned-hash/evidence check, there are no trusted point dates to serialize. In that case the exact `evaluation` shape is `{ "status": "WITHHELD", "reasonCode": "SCHEDULE_UNVERIFIED", "points": [] }`. It contains no dates and no return keys. With a verified schedule, the exact shape remains `{ "points": [one to four EvaluationPoint objects] }`. The server and phone validators must implement this tagged union; the exporter must not invent fallback dates.

**EvaluationPoint** (one object per pre-registered point, so a hypothesis with points at 20 and 40 OK days has two entries; the phone and the server validate this same shape)
```
{ "pointIndex": int>=1,                  // 1, 2, ... in schedule order, contiguous
  "evaluationDay": date,                 // from the pinned schedule, never from the data
  "minimumOkDays": int>=1,
  "windowFromDay": date,
  "lowSample": boolean,                  // true for the early point(s) as set by the schedule
  "status": "NOT_DUE"|"WITHHELD"|"PUBLISHED",
  "reasonCode": ...,                     // present ONLY when status == "WITHHELD"
  "result": { ... } }                    // present ONLY when status == "PUBLISHED"
```
- `status == "NOT_DUE"`: the object has exactly `pointIndex, evaluationDay, minimumOkDays, windowFromDay, lowSample, status`. **No `reasonCode`, no `result`, no return key anywhere in the object.**
- `status == "WITHHELD"`: the NOT_DUE keys plus `reasonCode` from the closed list `DATE_UNKNOWN, CLOCK_INVALID, SCHEDULE_UNVERIFIED, CHAIN_UNVERIFIED, TOO_FEW_DAYS, NO_DATA_DAYS, GAP_MARKETS, RECORDING_STALE, SUMMARY_INVALID`. **No `result`, no return key.**
- `status == "PUBLISHED"`: the NOT_DUE keys plus `result = { "fromDay": date, "toDay": date, "okDays": int, "strategyNetReturn": number, "benchmarkReturn": number, "excessReturn": number }`. `toDay` equals `evaluationDay`; `fromDay` equals `windowFromDay`; the three figures cover the same window and `excessReturn == strategyNetReturn - benchmarkReturn` within 1e-9; each return is in [-1, 100].
- **Ordering and immutability rules** (validated by both server and phone): `pointIndex` values are 1..n with no gap; `evaluationDay` strictly increases with `pointIndex`; a later point can be `PUBLISHED` only if all earlier points are `PUBLISHED` or `WITHHELD` (never `NOT_DUE` before a later published one); an earlier point's `result` is never changed by a later point (the exporter computes each from its own window).
- No return key (`strategyNetReturn`, `benchmarkReturn`, `excessReturn`, or any numeric performance key) may appear anywhere except inside `result` of a `PUBLISHED` point; the validator rejects a snapshot that has one elsewhere, including under `NOT_DUE` and `WITHHELD`.
- Example for the owner's choice (20 and 40 OK days), at day 25: point 1 `PUBLISHED` with `lowSample: true` and a `result`, point 2 `NOT_DUE` with no `result`.

## 6.1 Exact inputs of the pure exporter (so server, publisher and exporter agree)
The exporter is a pure function: no clock, no network, no file discovery. Everything below is passed in; a missing or malformed input yields the stated `WITHHELD`/`UNKNOWN` result, never a guess. The top-level input fields are exactly `registryState`, `cohortUniverseBytes`, `scheduleBytes`, `scheduleSha256Pinned`, `observation`, `today`, `scheduleCommit`, `firstObservationRun`, `scheduleIsAncestorOfFirstRun`, `runEvent`, and `reviewLedgerRows`.

**Registry state** `registryState` is the already-validated object returned by `registry.readRegistry()` by the caller. The builder derives the existing five-field research projection through `buildStatusFromRegistry()`; it takes no path and performs no filesystem reads. The CLI may read the explicit registry path outside the builder, then inject the parsed state.

**A. Evaluation schedule file** `research/alpha-lab/evaluation-schedule.json`
- Bytes: UTF-8, **canonical form** = JSON with keys sorted recursively, no insignificant whitespace, exactly one trailing LF (the registry's canonical form). The file is valid only if re-canonicalising its parsed value reproduces its bytes exactly; its sha256 (over those bytes) must equal the value the publisher passes as `scheduleSha256Pinned`, which is read from the pre-registration addendum `docs/RESEARCH_PREREG_2026-12-01_ALPHA_LAB_COHORT1_EVALUATION_SCHEDULE.md` (not from the registration document, which is frozen) by the single line rule: exactly one line matching `^- Evaluation schedule: \`research/alpha-lab/evaluation-schedule\.json\`, sha256 \`([0-9a-f]{64})\`` (zero or two matches is `SCHEDULE_UNVERIFIED`).
- Top-level structure (keys shown in canonical, alphabetical order):
```
{ "cohort": "alpha-lab-cohort-1",
  "hypotheses": { "<hypothesisId>": { "evaluationPoints": [ { "evaluationDay": "YYYY-MM-DD", "lowSample": boolean, "minimumOkDays": int }, ... ],
                                      "maxGapMarketDays": int>=0, "maxNoDataDays": 0 }, ... },
  "schemaVersion": 1,
  "windowFromDay": "2026-12-06" }
```
- Validity rules: `hypotheses` has exactly the ids in cohort1's `HYPOTHESES` (no more, no fewer); 1 to 4 points; `minimumOkDays` strictly increasing; `windowFromDay` equals `FIRST_SIGNAL_DAY` as an ISO date (2026-12-06); each `evaluationDay` equals `windowFromDay + (minimumOkDays - 1)` days (a row's `day` is its signal day and one row is recorded per day, so the Nth row has that day). For the owner's 20 and 40: `2026-12-25` and `2027-01-14`. There is **no timestamp field** in the file; its pre-observation proof comes only from GitHub evidence (section 3).

**B. Observation input** `observation`
```
{ "rows":  { "<hypothesisId>": [ <chained row as stored in <id>.jsonl, with prev and hash>, ... ] },
  "checkpoint": { "expected": <Checkpoint>, "actual": <Checkpoint> },
  "anchorRunId": int|null }
```
`<Checkpoint>` is exactly the object cohort1's `checkpointContents` returns: `{ registrationSha256: 64 hex, lastObservationDay: date|null, files: { "<file name>": 64 hex, ... } }`. `expected` is the anchor taken from the previous run's job summary by the publisher; `actual` is recomputed by the publisher from the restored files (using cohort1's own function, not re-implemented). The exporter sets `chainVerified = true` only when (1) `expected` deep-equals `actual`, (2) every hypothesis' rows recompute their own hash chain (via cohort1's `chain` over the rows without `prev`/`hash`), (3) every hypothesis has the same number of rows and that number matches `lastObservationDay` (`FIRST_SIGNAL_DAY + (n-1)` days); otherwise `chainVerified = false`, `lastGoodObservationDay` is the last day for which all three held (or `null`), and every evaluation point whose window needs an unverified row is `WITHHELD` (`CHAIN_UNVERIFIED`).

Additional binding rules for B (review 2026-12-01):
- The real `checkpointContents(dir, registrationBytes)` reads files from disk and may throw `CHECKPOINT_LENGTH_MISMATCH` or `CHECKPOINT_TRUNCATED`. The publisher catches that, passes `actual = null`, and the exporter then publishes no figures and `recording.status` UNKNOWN with `CHAIN_UNVERIFIED`.
- The supplied `rows` must be tied to `actual.files["<id>.jsonl"]`: the publisher passes the raw jsonl bytes and the exporter checks each file's sha256 against `actual` before using the rows. A consistent chain built from other rows must not pass.

**C. Per-point calculation** (separate from the e-process): the window rows are the rows with `windowFromDay <= day <= evaluationDay`. The point is `PUBLISHED` only if there are exactly `minimumOkDays` rows, all `OK` (`maxNoDataDays` = 0), `sum(gapMarkets) <= maxGapMarketDays`, `chainVerified`, and the other gates of section 3; the three figures come from cohort1's `summarizeRows` over those window rows only. The e-process fields (`BURN_IN`, `evaluatedDays`) are never used to gate or compute a point; the point's gate is only the schedule.

**D. Other injected inputs:** `today` (the publisher's UTC date `YYYY-MM-DD`; absent or invalid gives `DATE_UNKNOWN`; earlier than the last observation day gives `CLOCK_INVALID`); `scheduleSha256Pinned`; `scheduleCommit = { sha, committedAtUtc }`, `firstObservationRun = { id, headSha, createdAtUtc }`, `scheduleIsAncestorOfFirstRun` (section 3); `runEvent = null | { runId: int>0, conclusion: "success"|"failure"|"cancelled"|"timed_out", createdAtUtc, reasonCode: <closed interruption list>|null }` (from the trusted `workflow_run` event, never from log text); `reviewLedgerRows` (parsed rows of the review ledger, verified inside the exporter by their `prevRowSha256` chain).

**E. Frozen cohort universe** `cohortUniverseBytes` is the UTF-8 byte content of `docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json`, injected by the caller (the pure builder does not read the path). Its SHA-256 must equal `8c145fed3cd2e0d88919418ff7c2c3af0fd1a62e02efa6c1a9c3872211ea330d`, the value pinned by the unchanged `cohort1.js`; parse the 56-member set as `discoveryPool ∪ forwardPool ∪ {KRW-BTC}`. Every registered cohort hypothesis must have a `universe` array exactly equal to this set, with no extra, missing, or duplicate market. Any missing, malformed, or mismatched universe fails the build with `COHORT_UNIVERSE_UNVERIFIED` or `COHORT_REGISTRY_MISMATCH`; it can never produce a status snapshot for a different universe. This pin exists because `cohort1.js` intentionally does not export its internal universe loader.

**F. Review-ledger row hash** The first row's `prevRowSha256` is 64 zeroes. For each row, compute its row hash as `SHA256(canonical JSON of the complete row, including prevRowSha256, followed by one LF)`; the next row's `prevRowSha256` must equal that hash. Validate the entire ledger in order before selecting a review. Any invalid row makes the review absent (`null`); it never invalidates or changes the research or evaluation blocks.

## 7. Compatibility and rollout order (item 5)
The v1 phone contract rejects extra fields, so nothing may start sending v2 to a v1 reader.
1. **Exporter (Codex, scripts/alpha-lab):** emits the v2 snapshot as a **separate file/output** and keeps emitting the unchanged v1 snapshot. No consumer changes yet.
2. **Contracts + server (Claude):** add the v2 validator beside v1; the route serves v1 by default and v2 only when the request asks for it (`?schema=2`); an unknown value is a 400, never a guess. Both validators run on every response.
3. **Phone (Claude):** the client requests `schema=2` and **falls back to v1** on a 400 or a v2 validation failure, showing the v1 five-field view with a plain "새 정보를 아직 못 받았어요" note; never a partial v2.
4. **Switch:** after the app with step 3 is the installed version and a v2 snapshot has been served successfully, a later change may make v2 the default; v1 is removed only by a separate, later PR.
Each step is its own draft PR with a non-author review; a step is mergeable alone without breaking the previous one.

## 8. How the data reaches the phone (decision needed)
The recorder state is in GitHub Actions, not on the host. Options and the recommendation:
| Option | Idea | Notes |
|---|---|---|
| **A (recommended)** | The recorder workflow and a tiny `workflow_run` publisher (separate file; fires on success **and** failure, so a failed run still reports `INTERRUPTED` with its trusted `runId`) write a sanitized `status-v2.json` to a dedicated branch `alpha-lab-status` (one file, history kept as tamper evidence). The host reads it on a timer over HTTPS from the public repo, validates it with the v2 contract, caches it, and serves it. | needs the host's outbound allow-list to include the repository's raw-content host (an owner network decision); a stale cache older than 36 hours turns `recording` into `UNKNOWN` |
| B | The recorder opens a daily pull request with the snapshot | one PR a day, noisy, slow |
| C | The host runs the recorder | rejected: puts research compute and a price fetch on the 1-vCPU PAPER host |
The branch is display-only data (counts, dates, run ids, returns after publication); no secret, price series or protected value is ever written to it. Authenticity is "written by this repository's own workflow"; the phone labels everything a recorded claim.

## 9. Required acceptance tests (synthetic data only)
1. Before `evaluationDay`, the exported v2 contains **no** return key (absent, not null) and the validator rejects a snapshot that has one with `NOT_DUE`.
2. With the chain broken (run failed), the snapshot still carries `research` and `lastGoodObservationDay`; the phone model renders both, and the recording is never shown as normal.
3. Strategy −19%, control −36%, difference +17%p: the phone model renders the strategy as a loss (minus, loss colour, "손실"), the difference neutral and worded "덜 잃었어요".
4. After a review at `reviewedThroughDay = D`, adding observations makes `observationsSinceReview > 0` and the screen states the review's scope; a changed chain at D (mismatched tip) makes the review not count.
5. Missing, errored or stale data (NO_DATA day, gap markets, chain unverified, date unknown, clock earlier than the last observation, schedule hash mismatch, snapshot older than 36 hours) yields `WITHHELD`/`UNKNOWN`/`STALE`, never `PUBLISHED` and never a "normal/verified" label.
6. v1 snapshot is byte-identical to today's export; a v1 reader never receives a v2 shape; a v2 snapshot containing an extra key is refused by both validators. A missing or invalid schedule yields the exact schedule-withheld union form from section 6 and never invents point dates.
7. The loss example also holds at the boundaries: −0.04% renders `−0.0%`, not `0.0%`; a window with a NO_DATA day yields no figure.

## 10. Work split
- **Codex** (work order `WO-RESEARCH-20261201-CODEX-ALPHA-LAB-STATUS-V2-EXPORT`): the exporter side only, under `scripts/alpha-lab/`: build the v2 snapshot from the registry, the recorder's exported summary and chain-reading functions (read-only; no edit of `cohort1.js`), the evaluation schedule and the review ledger; the publisher workflow files are a separate, later step after owner decision D2.
- **Claude:** contract v2 validator, server route and cache reader, phone client, Lab-tab screens and their tests, the evaluation-schedule and review-ledger formats, independent review of Codex's PR.
- **Owner:** the decisions below.

## 11. Owner decisions (recommendations first; none taken here)
| # | Decision | Recommendation |
|---|---|---|
| D1 | Evaluation points per hypothesis (the pre-registered public evaluations) | **two points: after 20 OK observation days (the 20th row has day 2026-12-25, so the figure is available about 2026-12-27; labelled low sample) and after 40 (the 40th row has day 2027-01-14, available about 2027-01-16)**; 20 is the shortest point that matches one full hold of the 20-day strategies (a design choice, see section 12), nothing earlier; commit the schedule before the first recorder run (no later than 2026-12-06). Owner rejected 120 and then 30 days as too long on 2026-12-01 and asked for the shortest |
| D2 | Transport A (status branch + host read) and allowing the host to reach the repository's raw-content host | A; start with the exporter and server steps, enable the host read last. **OWNER DECIDED 2026-12-02 (KST): A, and the host may read the repository's raw-content host.** Conditions kept from this design: the host read is the LAST step (the publisher, the v2 contract validator, the server route and cache, and the phone screens come first and are tested); the host only reads (no write, no secret, no order or authority path); a snapshot is served only after the v2 contract validation passes, and a cache older than 36 hours turns `recording` into `UNKNOWN`; the status branch carries only counts, dates, run ids and returns after publication (no secret, price series or protected value). **Not done by this decision:** no host or network setting has been changed. Opening the host's outbound access is a server change and is asked again, with the exact host name and the allow-list line, right before it is switched on. |
| D3 | Review ledger written by pull request (merge is the authentication) | adopt |
| D4 | Rollout order of section 7 | adopt |

## 12. Honest limits
- **Why 20 days (a design choice, not a proven unique minimum).** Day 20 is where the two 20-day-hold strategies finish their first holding period (the 5-day one finishes four); an earlier figure would describe a position that has not finished its first hold. The e-process has its own 20-day burn-in; that is a **separate rule** from the public figure, and the implementation must check the two calculations separately against the code. Nothing here proves 20 is the only defensible minimum.
- A short evaluation point is noisy: 20 days is one holding period for the 20-day strategies (28-day reversal, low volatility) and four for the 5-day one, so the figure is close to a single outcome. The figures at that point say little about skill; this is why they are labelled low sample, are display only and never feed the e-process, which stays the only test and needs far more days (burn-in 20 days) to pass.
- Returns shown after `PUBLISHED` are still a recorded claim of this repository's own recorder, not a third-party audit; the labels say so.
- The review is only as strong as the chain it is tied to; a complete consistent rewrite of the chain is detectable only through the external anchors (job summary, Git history of the status branch).
- A single-owner app has no phased fleet rollout; the fallback in step 3 exists so a stale app never breaks.
- Nothing here claims any strategy works.

## 13. Not done here
No code, workflow, schedule file, review record, contract, route, screen or data change. No protected data was read.

## 14. Exporter contract clarifications (Codex implementation, 2026-12-01)

Following the owner's instruction to continue and choose recommendations autonomously, the exporter implementation uses the fail-closed decisions specified in section 6/6.1: the pure builder receives validated registry state and pinned cohort-universe bytes as explicit inputs; unavailable schedules use the date-free schedule-withheld union form; review-ledger hashes use canonical JSON plus LF. These are interface clarifications for the display-only exporter. They do not alter the cohort, registry, thresholds, evaluation dates, review verdicts, or any authority. Server/phone validators and the publisher must adopt the same contract in their separate work orders.

**E1 compatibility follow-up (resolved on current main):** the original check was made against merge base `30fda89d`, where the E1 registry rejected the pinned market `KRW-A`. PR #3382 later merged as `3ea89f9a0ea0f5b999f1946e69773a2c5853191b`; current main `358fa133a340f1ab5b56375d3024f72b4ab28cf0` accepts one-character market IDs via `^KRW-[A-Z0-9]{1,12}$`. The v2 tests now use a synthetic temporary registry to register and read back the exact pinned 56-market universe, including `KRW-A`. This confirms schema and writer/reader compatibility only; no real registry or market data was read. The pinned cohort and registry source remain unchanged in this exporter PR.

## 15. Publisher implementation notes (Claude, 2026-12-02, work order WO-OPS-20261202-CODEX-ALPHA-LAB-STATUS-V2-PUBLISHER)

Two points where the implementation differs from, or settles, the work order text. Neither changes the schema, the cohort, the schedule, a threshold or any authority.
- **Extra hypotheses.** The work order said a registry holding all three cohort 1 ids plus extra hypotheses is not refused. Running it showed that the merged exporter itself throws `COHORT_REGISTRY_MISMATCH` for any registered hypothesis that is not one of the three cohort 1 ids (its signal table is cohort 1 only). The publisher therefore cannot publish a registry with other hypotheses today; its own rule stays "contains every cohort 1 id and is not empty" (`REGISTRY_INCOMPLETE`) and adds no second, stricter rule. Publishing later cohorts needs the exporter to learn them, a separate change.
- **`firstObservationRun`.** The work order left the choice open. Implemented as recommended, with a proof rule: when no record is stored, the publisher reads the WHOLE list of successful scheduled main runs (page by page; a list it could not read to its end is incomplete) and walks it oldest first, reading only `checkpoint.json` of each through the REST API, until the first run whose checkpoint has `lastObservationDay`. A run without an unexpired artifact stops the walk: it could itself have been the first observation, so the next run is never taken as the first, and an incomplete list or a walk that ends without an answer is `FIRST_RUN_UNDETERMINED` (the publisher stops, nothing is published). The record is then stored in `publication.json` on the status branch, and later runs re-verify it from run metadata only (the run exists, `success`, `schedule`, `main`, same `head_sha` and `created_at`); a record that fails re-verification stops the publisher. A candidate artifact is trusted only to pick the run; the run itself is validated from its own metadata. Artifacts expire after 90 days; a first determination later than that stops with `FIRST_RUN_UNDETERMINED` rather than guessing.
