# Commissioning release PROPOSAL (CP4, 2026-12-02): ship the commissioning code with orders still OFF

Korean summary (한 줄): 시운전 코드(CP1~CP4)를 **주문을 계속 끈 채로** 배포하자는 **제안서**다. 이 문서는 아무것도 배포·설치·허가하지 않는다. 배포는 사장님의 release 승인으로만 되고, 그 뒤 CP5(제어기 직접 설치, B단계 서면 승인, 첫 허가)는 모두 사장님 몫이다. **그런데 지금 코드만으로는 첫 허가를 내도 시운전 매수 주문이 실제로 나가지 못한다**(아래 "알려진 한계 1, 2, 7"): CP5 전에 한 단계(CP4b)가 더 필요하다.

Status: **PROPOSAL, docs only.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `aiAuthority=ZERO_AUTHORITY`, FAIL_CLOSED. Nothing in this document releases, installs, grants or orders anything. Design: `docs/COMMISSIONING_PERMIT_DESIGN_2026-11-30.md`. Work order: `.aipos/work-orders/WO-RISK-20261202-COMMISSIONING-CP4-DRY-RUN.yaml`.

**In one sentence: after the CP5 steps a grant alone yields NO orders until CP4b (WO-RISK-20261202-COMMISSIONING-CP4B-ORDER-PATH, PR #3411) is done.**

## 1. The exact build
| Item | Value |
|---|---|
| What is proposed | The merge commit of the CP4 draft PR on `main` (it contains CP3 #3403, CP1 #3408, CP2 #3409 and CP4). The 40-hex build sha does not exist until that merge; **the release path records it, and the proposal is void for any other sha.** Every statement below is about that sha, not about a branch. |
| Base verified for this proposal | `main` at `1728911d4a728badbbd20f699af4685dc187e61d` (merge of #3409) plus the CP4 PR. |
| Merge | Only through the release path or the owner, after a non-author review of the exact head and the owner's say-so on the touched phone files (`apps/mobile/src/orderHistory.ts`, `orderHistoryView.tsx`, `commissioningLabel.tsx`). |
| Checks left to CI | `check-runtime` and `validate:full` (Node 24). Not run in the sandbox. |

## 2. What changes on the host with that release
1. **Cloud runtime (app release, the usual path):** the commissioning authority, the second check at the four existing permit refusals, the reservation and the separate `paper-commissioning` account code are present. All of it is reachable **only** when the order path is ON (`startPaperRuntime` returns before `enableCommissioning` when it is OFF; pinned by `tests/commissioning-default-off.test.js`).
2. **Phone app:** the label "시운전 · 전략 증거 아님" on any order row marked as a commissioning order, and a strategy-summary helper that drops such rows. No commissioning row reaches the phone today (the wire carries only the strategy account), so nothing visible changes until orders exist.
3. **Repository only (not part of the app release):** `deploy/control/nusa-control.js` with the `grant-orders` and `grant-status` verbs. The app release does not install it (section 4).

## 3. What does NOT change
- **Orders stay OFF.** The shipped default run mode is `COLLECT_ONLY`; `NUSA_PAPER_ORDER_PATH=OFF` in the shipped env example; the installer writes `NUSA_RUN_MODE=COLLECT_ONLY`; the controller cannot represent or write `PAPER_ORDERS`. Pinned by `tests/commissioning-default-off.test.js` (a grid of every default; a default that enables orders fails it).
- **No grant exists.** No grant file ships; the installer never calls the grant verb; `/run/nusa-commissioning` is absent; without it the cloud answers NO_GRANT and behaves byte for byte as before (`tests/commissioning-boundary.test.js` T1).
- **The controller is not installed or upgraded.** The host keeps the controller it has. `install.sh --upgrade-controller` is the owner's step D4 (section 6).
- No gate, threshold, limit, capital, policy, workflow, deploy or database-schema file changes. The only new table, `cloud_commissioning_reservations`, is created lazily on the first valid grant; the `paper-commissioning` account row is created only when a valid grant exists. Neither exists after this release.
- No Stage B message, no permit producer, no strategy-based PAPER trading (still waits for an Alpha Lab pass).

## 4. How to see it is true after the release (read-only checks)
`/health` shows `runtime.runMode = COLLECT_ONLY`; `/run/nusa-commissioning` does not exist; `cloud_paper_accounts` has no `paper-commissioning` row; `cloud_commissioning_reservations` does not exist; `grant-status` is not available yet (old controller). Any deviation: stop and report; do not continue.

## 5. Rollback
- The release path's own rollback (`rollback_and_restore`) returns to the previous build. Nothing the new build adds is needed by the old one: there is no migration, no new table before a grant, no controller change. With orders OFF there is nothing to unwind.
- If a grant had been issued later (CP5), the rollback order is: `nusa-control stop` or `collect` first (removes the grant and ends orders at once, tested), then the release rollback. A position opened under a grant is closed first with the `--close-only` verb or left to the simulator's state; it is PAPER money only.
- The previous build ignores the commissioning account (its rows are scoped by `account_id`).

## 6. The owner's CP5 steps (none is done here; each needs its own word)
1. **Release word** for the build in section 1, orders OFF; read section 4 afterwards.
2. **D4, by hand:** install the upgraded controller (`deploy/control/install.sh <sha> <manifest-sha256> --upgrade-controller`, first without `--apply`). Only after D1-D3 and the review of CP1-CP4.
3. **A separate written Stage B message** that names **commissioning grants only** (runbook B.1-B.3; re-read the WIP evidence-source status first, design section 1 blocker 4).
4. **The first grant**, with the caps of design section 4 and one approval per grant: `KRW-BTC` only; the named baseline strategy (exact id and parameter hash); notional per order `min(10 000 KRW, 0.5 x scaled maxOrderNotional)` (10 000 KRW at the 100 000 KRW account); at most 4 orders per KST day and per grant; one open position; at most 24 h per grant and 7 days in total; close-only SELLs for 24 h after expiry; `--close-only` to flatten after a reboot.

## 7. Known limits found by the dry run (read before step 6)
The dry run (`tests/commissioning-dry-run.test.js`, 20 cases, a fake host with the real CP1 verb) proves the machinery and every C2 refusal. It also found things it could not fix inside this work order's allowed paths:
1. **No commissioning-sized PortfolioPlan source exists in the shipped runtime.** The dry run builds the plan in the test. The plan's equity must equal the commissioning account's equity, and `runtime.ts` only has the strategy dashboard plan. A new source in `apps/cloud/src` (outside this work order) is needed before a commissioning BUY can execute in production.
2. **Both accounts must match.** The boundary builds the order intent from the strategy account's state first, then again in the commissioning account. A plan fits both only while both equities are equal (100 000 KRW each at the start). After the first round trip's loss the second BUY is refused, fail closed (`PAPER_EXECUTION_INTENT_ACCOUNT_PORTFOLIO_MISMATCH`), so two round trips need the same fix as item 1 (pinned by a FINDING test).
3. **Ledger reconciliation refuses two sizes** inside the cap: 6 600 and 8 000 KRW (average-entry-price drift, fail closed, nothing written). 5 100 to 9 900 KRW otherwise complete a round trip; 10 000 KRW is refused by the 1 % cap headroom. Use 9 000 KRW or similar until the ledger is fixed (pinned).
4. The real risk gate rejects a continuation of a working order as `DUPLICATE_SIGNAL` (existing behaviour), so a partly filled commissioning order does not complete.
5. The strategy parameter hash is not enforced at the boundary (the intent carries none); the strategy id is.
6. A grant the cloud first sees long after it was issued is refused (first-sight window), so the cloud must be running when a grant is issued.
7. **The controller has no way to select `PAPER_ORDERS`.** The `grant-orders` verb only writes the grant and never changes the mode (tested: `ordersEnabledByController=false`), and the installed drop-in makes a missing or non-`PAPER_ORDERS` mode mean no order path. So after steps 2 to 4 the cloud would still run COLLECT_ONLY. A reviewed controller change that allows `PAPER_ORDERS` only while a valid commissioning grant exists is a missing piece (design section 1 blocker 1 asks for it). It needs the owner's decision and its own work order; this proposal does not assume it.

Recommended next work order, before CP5: **CP4b** = items 1, 2, 7 (plan source, equity alignment, mode selection), with the same fake-host dry run extended to cover them.
