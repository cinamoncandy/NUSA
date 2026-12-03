# Commissioning permit: a narrow, labelled way to exercise the PAPER order chain before any strategy qualifies (DESIGN PROPOSAL, 2026-11-30)

Korean summary (한 줄): 사장님이 "시운전용 허가 설계안을 써"라고 하셨다(2026-11-30). 이 문서는 **전략 증거 없이 모의 주문 경로(판단 → 위험 관문 → 허가 → 주문 → 체결 → 장부 → 손익)를 점검**하기 위한 **시운전 허가**의 설계안이다. 통계 허가(PERMIT)를 약화하지 않고, **별도의 좁은 종류(COMMISSIONING)**로 두며, 한도와 만료와 표시와 증거 제외를 코드와 시험으로 못박는다. **사장님이 서면으로 채택하기 전에는 아무 효과가 없고**, 채택해도 **주문을 켜려면 호스트 제어기 업그레이드(사장님이 직접 설치)와 B단계 서면 승인이 따로 필요**하다.

Status: **PROPOSAL, docs only; first independent review answered (1 blocker, 4 majors, 4 minors), this is revision 2; second review answered (1 major, 3 minors), this is revision 3; third review answered (3 minor/nit, fixed here); owner adoption recorded in the ADR.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `aiAuthority=ZERO_AUTHORITY`. Nothing here changes code, a gate, a limit, capital, the host or a release. No live path exists or is created.

## 1. What actually blocks PAPER orders today (verified from main, 2026-11-30)
| # | Blocker | Evidence | Who can clear it |
|---|---|---|---|
| 1 | **The installed controller cannot select `PAPER_ORDERS`.** `desired: PAPER_ORDERS` and any grant are refused; only `COLLECT_ONLY` can be written. With the controller installed an unset run mode also means orders off (`isPaperOrderPathEnabled`). | `deploy/control/nusa-control.js` lines 6, 115-116, 170; `apps/cloud/src/runtime.ts` 118-122 | A new controller version with a `grant-orders` verb, reviewed, then **installed by the owner by hand** (`install.sh --upgrade-controller`) |
| 2 | **No permit producer.** Every strategy order is refused `PAPER_TRADE_PERMISSION_ABSENT`. | `docs/NUSA_PERMIT_PRODUCER_DESIGN_2026-11-16.md` §2, §7 | A qualified candidate first (owner decision 2, 2026-11-16) |
| 3 | **Stage B approval** (runbook B.1-B.3). | `docs/PAPER_RESTART_RUNBOOK_2026-11-14.md` | The owner |
| 4 | **Stage B preconditions B.1/B.2** (the canonical permit boundary released and the WIP evidence source status known). PR #3150 (boundary) is an ancestor of host release 42a9c182, so the boundary part is met; the evidence-source status must be re-read before the first grant. | runbook B.1/B.2 | CORE checks, the owner confirms |
Consequence: **orders cannot be switched on before blocker 1 is cleared by the owner's by-hand controller install**, and the commissioning code (CP1-CP3) must be released with orders still OFF first.

## 2. The principle: a separate class, never a weakened PERMIT
- `PERMIT` (statistical): unchanged in code, meaning and tests. Commissioning can never produce, imitate or upgrade to a PERMIT.
- `COMMISSIONING` (new): an owner-granted, expiring, capped, labelled authorization to place a few small PAPER orders to test the machinery. Not evidence about any strategy.
- **Exact allowlist.** It applies only when the statistical authority returns exactly `PAPER_TRADE_PERMISSION_ABSENT`. Every other result (REJECT, EXPIRED, TAMPERED, REPLAYED, UNVERIFIABLE, anything new) is final; an unknown code fails closed. Mutation tests at **both** boundary checks: changing the allowlist to "anything but PERMIT" must fail a test.
- **Invariant reconciliation.** The V5/C4 design says `PAPER_ORDERS` must not be representable without a valid grant, and owner decision 1 (2026-11-16) reserved weakening PERMIT for a new written rule. This document is that rule for a different class; adopting it **amends** those two ADRs (owner decision D1): `PAPER_ORDERS` stays unrepresentable unless a valid commissioning **or** statistical grant exists, and the amendment is recorded as a new ADR, not an edit.

## 3. Mechanism (proposal)
1. **Grant source.** Written only by `nusa-control` (`grant-orders --class commissioning --ttl <h> --sha <build>`): fields `class`, `grantId`, `buildSha`, `bootId`, `nonce`, `issuedAt`, `expiresAt` (at most 24 h after `issuedAt`), caps, `ownerApprovalRef`. Stored in a root-owned volatile directory mounted read-only into the cloud; the cloud checks owner and mode, buildSha, boot id and nonce, and any mismatch means no authority. A reboot erases it. One grant per request; no extension, only a new request (and the 7-day total is enforced by counting prior grants in a **dedicated commissioning grant log written by the controller**, independent of which PAPER account holds the rows, so it survives the D3 choice).
2. **Clock.** The cloud uses its own clock; a grant is valid only if `issuedAt <= now <= expiresAt` and `expiresAt - issuedAt <= 24 h`; a clock that moves backwards or an unreadable clock fails closed.
3. **Boundary check.** All **four** existing permit refusals in `cloudPaperExecutionBoundary.ts` (before the risk gate, just before the simulator, and the two working-order continuation rechecks) get the same exact-ABSENT second check; mutation tests cover all four. Only on exactly ABSENT does a second independent check ask the commissioning authority. The risk gate, kill switch, loss limits and simulator run first and unchanged; commissioning only adds refusals. Refusal codes: NO_GRANT, EXPIRED, BUILD_MISMATCH, GRANT_INTEGRITY, CLOCK, CAP_NOTIONAL, CAP_COUNT, CAP_MARKET, CAP_OPEN_POSITION, NOT_BASELINE_STRATEGY, KILL_SWITCH, RISK_NOT_ALLOW.
4. **Stamp and reserve.** The boundary, not the strategy, stamps `permitClass=COMMISSIONING` and the `grantId` on the intent and **reserves** one order of the grant's count **after the risk gate returns ALLOW and immediately before the simulator**, so a risk-gate refusal consumes no slot, and so a crash between check and fill cannot leave an uncounted order. A rejected or partially filled order still consumes its reserved slot.
5. **No exchange client.** The commissioning module imports no exchange client and no network code; a test fails if it does.

## 4. Caps (AI judgement, none calibrated to a strategy; the owner may tighten freely)
Account facts: the host PAPER account is **100,000 KRW** (`deploy/oracle/paper-account.json`); scaled risk limits are min(fixed, ratio x capital) (`paperRiskLimitScaling.ts`), so `maxOrderNotional` = 20,000 KRW and `maxDailyLoss` = 10,000 KRW. The Upbit minimum order is 5,000 KRW (`UPBIT_KRW_MINIMUM_ORDER_KRW`, with 1% headroom, enforced in `paperExecutionIntent.ts`).
| Cap | Proposal | Why |
|---|---|---|
| Market | ONE market per grant, from the closed allow-list `{KRW-BTC, KRW-XRP}` (CP6, 2026-12-02); named by the owner with `--market`, never defaulted, written into the grant | the owner chose Ripple (KRW-XRP), the only market the PAPER feed carries (KRW-BTC is accepted by the grant but idle: the feed never ticks it, so a BTC grant could never order); "all Upbit markets", a list, a wildcard, other case or padding, KRW-ETH and any further market are refused (controller `MARKET_NOT_ALLOWED`, cloud `GRANT_INTEGRITY` / `CAP_MARKET`); a change of the list needs a new owner-visible PR |
| Strategy | the named baseline strategy only: exact strategy id `owner-baseline-sma-5-20` and specification hash `0e16f87408502b0031a4a959ce4529cf1d66f8533addf54693558a103581313d` pinned in the grant (CP8). The id is `OWNER_BASELINE_CANDIDATE_ID` and the hash is `OWNER_BASELINE_SPECIFICATION_HASH` in `ownerBaselinePaperStrategy.ts`, computed by the function that builds the baseline binding; the controller accepts only that pair and the boundary refuses (`NOT_BASELINE_STRATEGY`, `NOT_BASELINE_SPECIFICATION`) any binding whose id or specification hash differs | no back door for a candidate |
| Notional per order | `min(10,000 KRW, 0.5 x scaled maxOrderNotional)`, never below the 5,050 KRW exchange minimum with headroom; if the minimum cannot fit, the grant is refused | always at or below half the risk limit, never above it |
| Orders | at most **4 per KST calendar day and 4 per grant** (two round trips: BUY, SELL, BUY, SELL); every order that reaches the simulator counts, filled or not (a partial fill's continuation reuses its slot) | coherent with the round-trip rule |
| Open positions | at most 1 | easy recovery test |
| Exit | **No grant-free SELL exemption is created** (today a SELL without a permit is refused ABSENT, and that stays). A SELL that fully or partly closes a position opened under a grant is allowed under the commissioning authority up to **24 h after the grant expires** (close only: same market, quantity <= held, never opens a short or new exposure), and it is **not** one of the 4 counted orders: the cap counts opening BUYs and their regular SELLs reaching the simulator (4 = two round trips); close-only SELLs after expiry or after a reboot are outside the count, and section 3.4 reserves slots only for orders inside the count. If the grant is erased (reboot) while a position is open, the owner flattens it with the same controller verb `grant-orders --class commissioning --close-only`, which authorizes SELLs that close only; mutation tests cover quantity, side and market. Strategy SELLs without a permit stay refused | no stranded position |
| Grant length | at most 24 h; at most 7 calendar days in total, then a new written approval | not a standing mode |
Fees on such small notionals can dominate P&L (a round trip costs about 0.1% = 10 KRW on 10,000 KRW); **P&L is meaningless here and is never a pass criterion.**

## 5. Keeping it out of the evidence (the real risk)
- Every ledger row, fill, account snapshot and decision under a grant carries `permitClass=COMMISSIONING` and `grantId`.
- **Preferred isolation: a separate PAPER account** (`paperAccountIdForCapital` already derives account ids), so commissioning rows never share an account with strategy evidence. Fallback if a second account is not feasible: a fail-closed read-layer filter that **drops** rows lacking the class field. This is owner decision D3.
- **Consumers that must be proven not to read commissioning rows** (one test each, which fails if a commissioning row reaches it): `paperOutcomeCalibration.ts`, `paperDecisionOutcome.ts`, `paperCanonicalOutcomeReconciliation.ts`, `opportunityAttribution.ts`, `paperExecutionCostAttribution.ts`, `canonicalPaperCandidatePerformance*`, the `closedLearning*` family, `evolutionLearningSupervisorProjection.ts`, `learningLoopVerdict.ts`, `learningPipelineStage.ts`, `paperAutoLearningRuntime.ts`, `paperAccountingLedger.ts`, `paperLedgerFingerprint.ts`, `liveReadinessProjection.ts`, `alpha/`, `alphaEvidenceRegistry.ts`, `complianceReport.ts`; mobile: `localPaperLearningProjection.ts`, `localPaperLedger.ts` and the learning views. CP3 re-greps for new consumers at that time.
- The phone shows **"시운전 · 전략 증거 아님"** wherever such an order, fill or P&L appears. No weekly-report module was found in the repository; the label requirement applies to any report that includes PAPER rows, and the acceptance item is dropped where no such report exists.
- No gate threshold, policy file, model version or permit store row is created or changed.

## 6. What a commissioning run must show (none is a performance claim)
C1 the chain runs end to end (decision, risk ALLOW, grant, order, fill, ledger, snapshot, P&L line). C2 each refusal fires on demand (expired, wrong build, over notional, second market, fifth order, kill switch, risk not ALLOW, tampered file, clock backwards). C3 writer lease survives; a restart with an open position recovers without a duplicate or lost fill. C4 fees and fills as the simulator defines them. C5 `stop` and `collect` end orders at once and the grant is gone after a reboot (provable only after CP1 exists). C6 every phone surface that shows these rows carries the label. Outcome: machinery check only.

## 7. Honest limits
- A simulated fill does not validate real execution (queue, partial fills, rejections).
- The label is only as strong as the consumers' filters; section 5 exists for that and CP3 must land before orders can be enabled.
- A second authorization path is extra attack surface; the code review must try to forge, replay, extend, reuse and race a grant, and to reach the path under any non-ABSENT refusal.

## 8. Owner decisions (recommendations first; none is taken here)
| # | Decision | Recommendation |
|---|---|---|
| D1 | Adopt the commissioning rule in writing, amending owner decision 1 (2026-11-16) and the V5/C4 invariant by a new ADR | Yes, after the second review |
| D2 | The caps of section 4, and approval **per grant**, not a standing approval | Adopt; tighten freely, loosen only by new approval |
| D3 | Evidence isolation: a separate PAPER account (preferred) or the fail-closed read filter | Separate account if CP3 shows it is cheap, else the filter |
| D4 | Install the upgraded controller by hand (blocker 1), then a separate Stage B message naming commissioning grants only | Only after D1-D3 and CP1-CP4 |

## 9. Work plan (every step a draft PR with a non-author review; CORE implements)
| Step | Work | Owner action |
|---|---|---|
| CP0 | this document and its reviews | none |
| CP1 | `grant-orders` verb in the controller | by-hand install after review |
| CP2 | commissioning authority, boundary check, reservation, refusal codes, tests | none |
| CP3 | **evidence exclusion first**: class field, isolation, per-consumer tests, phone label | none |
| CP4 | whole-chain dry run with a fake host; staged release with orders still OFF | release word |
| CP5 | Stage B message and the first grant | the owner |
Order is fixed: CP3 must be merged and released before CP5. Timing: CP0-CP4 about 7 to 12 working days with reviews and releases; CP5 depends on the owner. **Strategy-based PAPER trading still waits for an Alpha Lab pass.**

## 10. Not done here
No code, workflow, controller change, grant, release, gate, limit, capital or authority change. No order is possible because of this document.


## CP6 addendum (2026-12-03 work order): the market allow-list

The commissioning market is a CLOSED allow-list of exactly `{KRW-BTC, KRW-XRP}`, one market per grant. The controller verb takes `--market` (required, exact upper-case, unpadded; absent or anything else is refused as `MARKET_NOT_ALLOWED` before any file is written) and writes it into `caps.market`; a close-only grant must name the market of the open commissioning position. The cloud parser accepts only an allowed market (anything else is `GRANT_INTEGRITY`), the order check compares the order's market with the grant's (`CAP_MARKET`), and the plan source takes its per-market minimum from the grant's market, never a constant. Every other cap is unchanged: 10 000 KRW notional with the 1 % headroom, 4 orders per KST day and per grant, 1 open position, 24 h per grant, 7 days in total. Upbit's KRW-market minimum order is 5 000 KRW for both markets, so the plan minimum (5 050) and the minimum cap with headroom (5 100.5) are the same for both and are computed per market in code. The plan source also rejects a budget-limited or floored BUY fill (see the CP6 PR), because XRP's whole-KRW price grid exposed a BUY whose closing SELL the ledger could refuse. With no grant nothing changes (the CP2 golden test and the CP4 default-off pins are unchanged). A KRW-BTC entry is accepted by the grant but unreachable: the PAPER feed (`deploy/oracle/paper-markets.json`) carries only KRW-XRP, so a BTC grant would sit idle (a test pins this). The first usable grant market is KRW-XRP, and only after CP6 is merged and released.

## CP10 addendum (2026-12-03 work order): the grant directory is a read-only tmpfs that the controller seals

| Item | Before CP10 | CP10 |
|---|---|---|
| Who creates `/run/nusa-commissioning` | nobody (the install did not, and no verb did) | `grant-orders`, as root, `0755`, only when it is absent or an empty real directory that is not a mount point |
| Why the grant could not be accepted | the cloud accepts a grant only if the best mount of its directory shows `ro` in the per-mount options AND in the superblock options; a plain directory, a systemd bind or `ProtectSystem=strict` sets at most one of them | a tmpfs mounted `nosuid,nodev,noexec,size=1m,mode=0755`, filled, then `mount -o remount,ro` (both option sets become `ro`) |
| Order of the verb (after every existing refusal) | write nonce, grant | check directory, mount, check the mounted directory, write log, nonce, grant (atomic rename), remount ro, read `/proc/self/mountinfo` and apply the cloud's own rule, then enter the order mode |
| Failure from the mount step on | n/a | remove the grant, remount rw if needed, unmount, refuse: no grant file, no mount, `COLLECT_ONLY`; if the unmount cannot be shown to be done, an unsealed-state marker (`grant-mount-stuck` in the controller state directory) is written and every later grant is refused `GRANT_MOUNT_STUCK` until the owner clears it |
| Unseal | grant files deleted | remount rw, delete, unmount, on stop, collect, expiry (verify), gate denial, boot start gate and crash restart; the `stop` fallback of `nusa-control.sh` does the same |
| New refusals | | `GRANT_MOUNT_FAILED` (mount, remount or table step failed), `GRANT_NOT_SEALED` (the table does not show `ro`/`ro`), `GRANT_MOUNT_STUCK` (marker present, or the undo could not finish) |
| `grant-status` | grant fields | adds `sealed` and `mountStuck` |

The read-only-mount rule stays exactly as it is. The controller applies a copy of it (the install manifest ships exactly two controller files, so the controller cannot import the TypeScript function); `tests/mount-rule-shared.test.js` holds the two copies identical on real mountinfo lines and on 20,000 generated cases. The cloud never mounts, remounts, writes or deletes anything there. Open question that only the host can answer: whether the new mount, created in the host's mount namespace, appears inside `nusa.service`'s own mount namespace with `ro` in both option sets. A per-mount `ro` set by a later remount may not propagate to a namespace that received the mount while it was still read-write. Host rehearsal H1 (`docs/operations/commissioning-cp10-mount-rehearsal.md`) answers it before any grant; if the answer is no, a follow-up work order decides a unit drop-in, never a weaker check.


Note (CP10 review): the controller's own `ro`/`ro` proof runs in the HOST mount namespace and passes even if H1 fails; only H1 shows what `nusa.service` sees. Likely failure: the remount to `ro` changes the shared superblock, but the per-mount `ro` flag may not propagate into the service's slave copy (mount `rw`, superblock `ro`), which the cloud correctly refuses (fail closed). Rule: anything other than `ro`/`ro` inside the service namespace means STOP; the follow-up is a separate work order (for example a `BindReadOnlyPaths=` drop-in or a staging mount plus a one-step read-only bind), never a weaker cloud check. An unmount can fail with EBUSY if the cloud holds a file open; that ends in the stuck marker, never a wrong allow.


## CP11 addendum (2026-12-03 work order): stage, remount read-only, then ONE bind to the grant directory

Host rehearsal H1 (owner, 2026-12-03) refuted the CP10 seal order: a tmpfs mounted at `/run/nusa-commissioning` and remounted read-only later shows `rw,... - tmpfs ... ro,...` inside `nusa.service` (mount options `rw`, superblock `ro`), which the cloud correctly refuses. H1b showed `ro`/`ro` in both views for a read-only mount made on a staging path and bound with `mount --bind`.

| Item | CP10 | CP11 |
|---|---|---|
| Where the tmpfs is mounted and filled | `/run/nusa-commissioning` | `/run/nusa-commissioning-stage` (root-owned `0700`; the tmpfs root stays `0755` because the bind shows the same root) |
| Order of the verb (after every existing refusal) | mount, write, remount ro, read the table | check both directories, create stage `0700` and final `0755`, mount the stage, write log, nonce, grant, remount the stage ro, read the table (stage ro/ro), ONE `mount --bind stage final`, read the table (final ro/ro with the shared rule, safe directory, exactly the grant and the nonce with the expected bytes), then the order mode |
| Forbidden | | a bind followed by a separate remount, `-o bind,ro`, a mount of the final path, a lazy unmount, a grant readable at the final path before the stage is ro/ro |
| Failure from the stage mount on | remove the grant, remount rw, unmount | unmount the final path if it appeared, remount the stage rw, delete, unmount the stage, remove both directories; no grant file, no mount, `COLLECT_ONLY`, or the stuck marker (`GRANT_MOUNT_STUCK`) |
| Unseal | remount rw, delete, unmount | unmount the final path FIRST, remount the stage rw, delete, unmount the stage, remove both directories; same triggers, same stop fallback order |

Unchanged: the cloud's check and grant directory constant, the shared rule, every refusal and cap, the refusal codes and the stuck marker. The service sees the stage mount too (rw mount flag, ro superblock); it lives at a path the cloud never reads. Because the controller reads only the host view, the first real grant is the final proof; the tests model the service view on a fake host.

The staging tmpfs is ALSO visible inside the service namespace at `/run/nusa-commissioning-stage` (propagated while its mount flag was rw; its superblock is ro after the remount). It holds the same bytes as the final path, but the service user cannot write it (root-owned root directory, read-only superblock), and the cloud reads only `/run/nusa-commissioning`, so it is harmless to the grant check. The stage tmpfs root has mode 0755 because the bind shows the same root; the 0700 applies to the mountpoint directory underneath only.
