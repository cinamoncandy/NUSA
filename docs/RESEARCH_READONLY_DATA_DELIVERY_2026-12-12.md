# Read-only data delivery for research on a personal PC (design review, 2026-12-12; authority_impact: none)

Owner directive 18.3 (Claude): "개인 PC 연구 분리를 위한 읽기 전용 데이터 전달 방안을 검토한다."
This is a review and recommendation. **Nothing here is implemented, scheduled, or opened on the host.** Every step that touches the
host or the network is owner-run. PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

## 1. The question
Research (candles, order-book samples, dataset manifests, study runs) shares one 1-vCPU host and one SQLite file with the PAPER
runtime. The measured stalls (see `docs/` handoff of 2026-12-12 and WO-OPS-20261212-EVENT-LOOP-WORK-TIMINGS) come from synchronous
research-store reads. Moving heavy research reads to a personal PC takes that load off the host, **if** the PC gets its data without
getting any way back into the host or the trading path.

## 2. Hard limits for any option (they come from the repo's rules)
1. **One direction only.** Host to PC. The PC holds no credential that can write to, restart, or release the host, and the host holds
   none for the PC.
2. **No sealed, blind or protected data leaves.** The history-mining look (`RESEARCH_HISTORY_MINING_*`) fixes which data may be read
   before a freeze record; copying a hold-back window to a PC where a person can read it would spend the look. Order-book values from
   2026-11-25T19:00Z onward are counts and timestamps only. Anything under those rules is excluded from the export by name, not by hope.
3. **No secrets.** Backups contain the PAPER ledger and session tables (`cloud_*_tokens`, `*_session_*`). A raw backup copy must never go
   to a personal PC. The export is a **projection of research tables only**.
4. **A copy is not the source.** Whatever the PC receives is checked against hashes made on the host; a mismatch is a failure, not a
   warning.
5. **Cost on the host stays small.** The host is 1 vCPU with about 29 GB free (evidence-18-3-7). Export work must be throttled like the
   backup (1 MiB/s, `nice -n 19`, `nusa-release-step.sh`) and must never run during a release or the 60-minute maintenance window.

## 3. What would be sent (candidates, by value and risk)
| Data | Why the PC wants it | Risk |
|---|---|---|
| `research_closed_candles` (+ `research_candle_absence`) | the main research input; small (OHLCV rows, about 100 000 per market-interval cap) | low: public market data |
| `research_dataset_material` / manifests (hash, counts, first/last time) | lets the PC prove it has the same candles | low |
| order-book samples (`research_orderbook_*`) | microstructure studies | **medium**: size (about 37 MB/day) and the 2026-11-25 value restriction |
| tick/trade samples | trade-flow studies | medium: size |
| Study result lines (journal projections already printed by `paper-host-diagnose`) | already counts and codes only | low |
| PAPER ledger, accounts, sessions, tokens | none | **never** |

## 4. Options
| # | Option | How | Host load | Security | Verdict |
|---|---|---|---|---|---|
| A | **Owner pulls a nightly research-only snapshot by hand** | host job (owner-run) writes `research-export-<date>.db` made with `VACUUM INTO` of an allow-listed set of tables into a separate directory, plus a hash manifest; the owner copies it with `scp`/`rsync` over an SSH key that can read only that directory | one throttled read per night (the same shape as the backup, much smaller) | no write path from the PC; the export has no token tables | **Recommended first step** |
| B | Raw backup copy to the PC | copy `/var/backups/nusa/*.db` | none new | **rejected**: contains the PAPER ledger and session tables | no |
| C | Public-data rebuild on the PC | PC fetches Upbit public candles itself (the repo already has a deterministic public-history fetch with a hash manifest, `RESEARCH_HISTORY_FETCH_REPRODUCTION_...`) | **none on the host** | no host access at all | **Best for candles**; cannot give order-book samples the host collected |
| D | Read-only HTTP endpoint on the host | a new `/research-export` route | adds an attack surface and request-time reads on the trading process | needs auth, rate limit, review | no, not now |
| E | Streaming replica (litestream-style) | continuous WAL shipping | steady I/O on the host | replicates the whole DB including secrets unless filtered | no |

## 5. Recommendation
1. **For candles: option C.** The PC rebuilds them from Upbit's public API and verifies against a committed manifest (hashes, row counts,
   first/last times). No host involvement, no secrets, reproducible. Closed bars are immutable, so a later fetch must reproduce the
   hashes. This covers most research and costs the host nothing.
2. **For host-only data (order books, ticks): option A, later**, and only for the tables and time ranges that are not under a
   restriction. Design the allow-list first (a test that fails if a token or ledger table name ever enters it).
3. Do not build D or E.

## 6. What option A needs before anyone runs it (not done here)
- An **allow-list** of table names in code, with a test that the export file contains exactly those tables and none matching
  `token|session|ledger|account|credential` (fail-closed).
- A **manifest** with per-table row counts and SHA-256 of the file, written next to it, using the same facts the restore drill now
  reports (schema fingerprint and row counts, PR #3543), so the PC can compare.
- **Throttle and timing**: run in a transient scope with the backup's I/O caps, never while a release or the maintenance window is
  active, and only when the work-timing numbers (PR #3542) show the host has headroom.
- A **separate directory and a read-only SSH key** limited to it (owner-run setup; no key is created by this document).
- An **owner decision** on which restricted windows are excluded, written before the first export.

## 7. Open questions for the owner
1. Is the PC allowed to see order-book samples from before 2026-11-25T19:00Z at all? (The restriction text names values from that time
   onward only; earlier values are not mentioned.)
2. Should research on the PC be allowed to write results back as files for the owner to review, or never (strictly one direction)?
3. How much of the 29 GB free space may a nightly export directory use (one small file, about tens of MB for candles-only, a few hundred MB if
   order books are included)?

## 8. Not verified
The size of the real state database and of `/var/backups/nusa` is unknown to this session (the runner account cannot read them), so
export sizes above are estimates from per-row figures in `docs/OPERATIONS_BACKUP_AND_ORDERBOOK_RETENTION_2026-11-20.md`.
No export, copy or network connection was made.
