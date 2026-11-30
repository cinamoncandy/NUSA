# Commissioning permit: a narrow, labelled way to exercise the PAPER order chain before any strategy qualifies (DESIGN PROPOSAL, 2026-11-30)

Korean summary (한 줄): 사장님이 "시운전용 허가 설계안을 써"라고 하셨다(2026-11-30). 이 문서는 **전략 증거 없이 모의 주문 경로(판단 → 위험 관문 → 허가 → 주문 → 체결 → 장부 → 손익)를 점검**하기 위한 **시운전 허가**의 설계안이다. 통계 허가(PERMIT)를 약화하지 않고, **별도의 좁은 종류(COMMISSIONING)**로 두며, 한도와 만료와 표시와 증거 제외를 코드와 시험으로 못박는다. **사장님이 서면으로 채택하기 전에는 아무 효과가 없고**, 채택해도 **주문을 켜려면 호스트 제어기 업그레이드(사장님이 직접 설치)와 B단계 서면 승인이 따로 필요**하다.

Status: **PROPOSAL, docs only; independent review pending.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `aiAuthority=ZERO_AUTHORITY`. Nothing here changes code, a gate, a limit, capital, the host or a release. No live path exists or is created.

## 1. What actually blocks PAPER orders today (verified from main, 2026-11-30)
| # | Blocker | Evidence | Who can clear it |
|---|---|---|---|
| 1 | **The installed controller cannot select `PAPER_ORDERS`.** `desired: PAPER_ORDERS` and any grant are refused ("orders are not available in this version"); only `COLLECT_ONLY` can be written. With the controller installed an unset run mode also means orders off (`isPaperOrderPathEnabled`, runtime.ts). | `deploy/control/nusa-control.js` lines 6, 115-116, 170; `apps/cloud/src/runtime.ts` 118-122 | A new controller version with a `grant-orders` verb, reviewed, then **installed by the owner by hand** (root-owned, byte-pinned: `install.sh --upgrade-controller`) |
| 2 | **No permit producer.** Every strategy order is refused `PAPER_TRADE_PERMISSION_ABSENT`; the statistical permit needs calibrated probability, net expected value and model agreement that do not exist (calibration samples 0). | `docs/NUSA_PERMIT_PRODUCER_DESIGN_2026-11-16.md` §2, §7 | A qualified candidate first (owner decision 2, 2026-11-16) |
| 3 | **Stage B approval.** Orders ON needs a fresh written owner approval that names Stage B (`docs/PAPER_RESTART_RUNBOOK_2026-11-14.md` B.1-B.3). | Stage B plan §1 | The owner |
Consequence stated plainly: even with the commissioning permit, **orders cannot be switched on before blocker 1 is cleared by the owner's by-hand controller install.** Turning orders on is therefore not "right after the server release".

## 2. The principle: a separate class, never a weakened PERMIT
The owner decided on 2026-11-16 that PERMIT means the statistical permit and that weakening it needs "a new written rule, not a code change". This document **is** that written rule, proposed, for a different thing:
- `PERMIT` (statistical): unchanged in code, meaning and tests. The commissioning path can **never** produce, imitate or upgrade to a PERMIT; the 14-gate engine is not bypassed or edited.
- `COMMISSIONING` (new): an **owner-granted, expiring, capped, labelled authorization to place a few small PAPER orders for the purpose of testing the machinery**. It is not evidence about any strategy and is stored as a different permit class.
- It applies **only when the statistical authority says `ABSENT`**. A statistical `REJECT`, `EXPIRED`, `TAMPERED`, `REPLAYED` or any other refusal is never overridden by a commissioning grant.

## 3. Mechanism (proposal)
1. **Grant source.** A grant record written **only by `nusa-control`** (new verb `grant-orders --class commissioning --ttl <h> --sha <active build>`, the same verb the C4/V5 design reserved as `grant-orders <sha> <ttl>`): fields `class`, `buildSha`, `issuedAt`, `expiresAt` (at most 24 hours after `issuedAt`), caps (section 4), `ownerApprovalRef` (the ADR id of the owner's written approval). The cloud reads it **read-only** at decision time; a missing, unreadable, expired, other-build or tampered grant means no commissioning authority. A reboot erases it (volatile directory, as the start grant). One grant per request; extending needs a new request.
2. **Boundary check.** In `cloudPaperExecutionBoundary` the existing two checks (before the risk gate and just before the simulator) stay. Only when the statistical authority returns `PAPER_TRADE_PERMISSION_ABSENT` does a second, independent check ask the commissioning authority; it returns `COMMISSIONING_GRANTED` only if every cap below holds, else `COMMISSIONING_REFUSED:<code>` (stable codes: NO_GRANT, EXPIRED, BUILD_MISMATCH, CAP_NOTIONAL, CAP_COUNT, CAP_MARKET, CAP_OPEN_POSITION, NOT_BASELINE_STRATEGY, KILL_SWITCH, RISK_NOT_ALLOW). The risk gate, kill switch, loss limits and the simulator are evaluated exactly as for any order and come **first**; commissioning adds a refusal, never a pass over them.
3. **Counting is durable.** Orders used under a grant are counted from the PAPER ledger (rows labelled `permitClass=COMMISSIONING` for that grant id), not from memory, so a restart cannot reset the caps.

## 4. Caps (proposed numbers: AI judgement, none calibrated to a strategy; the owner may change any)
| Cap | Proposal | Why |
|---|---|---|
| Market | `KRW-BTC` only | the most liquid; one market keeps the check readable |
| Strategy | the existing baseline strategy only (no candidate, no Alpha Lab hypothesis) | commissioning must never become a back door for a candidate |
| Notional per order | at most 50,000 KRW of PAPER money | far below any risk limit; machinery test, not exposure |
| Orders per day | at most 3; per grant at most 10 | enough for 2 to 3 round trips |
| Open positions | at most 1 | easy to reason about; recovery test is clean |
| Grant length | at most 24 hours; at most 7 calendar days of commissioning in total before a new written approval | prevents it from becoming a standing mode |
| Side | BUY then SELL to flat; risk-reducing sells are always allowed | no leftover position at expiry |
Every cap is enforced in the boundary (not in the strategy), with mutation-style tests (removing a check, or comparing only some fields, must fail a test).

## 5. Keeping it out of the evidence (the real risk)
- Ledger rows, fills and account snapshots written under a grant carry `permitClass=COMMISSIONING` and the grant id. **No consumer may use them as strategy evidence**: calibration, outcome attribution, the learning projections, Alpha Lab, any "성과" claim about a strategy. A schema field plus a test per consumer that fails if a commissioning row reaches it.
- The phone shows it as **"시운전 · 전략 증거 아님"** wherever such an order, fill or P&L appears; P&L from commissioning is shown separately and never added to a strategy's result.
- No gate threshold, policy file, model version or permit store row is created or changed by commissioning.

## 6. What a commissioning run must show (acceptance, none is a performance claim)
C1 the chain runs end to end: decision, risk gate ALLOW, commissioning grant, order, fill, ledger, account snapshot, P&L line. C2 each refusal fires on demand: expired grant, wrong build, over the notional cap, a second market, the fourth order of the day, kill switch on, risk not ALLOW. C3 the writer lease survives the run and a restart with an open position recovers without a duplicate or a lost fill. C4 fees and fills are recorded as the simulator defines them. C5 `stop` and `collect` end orders at once and the grant is gone after a reboot. C6 the phone and the weekly report label everything as commissioning. The outcome is recorded as a machinery check; **profit or loss is not a pass criterion**.

## 7. Honest limits
- A simulated fill does not validate real execution quality (queue position, partial fills, rejections); commissioning tests the software chain, not the market.
- It could be misread as "the strategy works" if a P&L number escapes its label; section 5 exists for that and needs the consumer tests before it is used.
- It adds a second authorization path next to the statistical one; every extra path is attack surface. The independent review of the code PR must try to forge, replay, extend and reuse a grant, and to reach the commissioning path while a statistical refusal other than ABSENT applies.

## 8. Owner decisions (recommendations first; none is taken here)
| # | Decision | Recommendation |
|---|---|---|
| 1 | Adopt the commissioning rule of sections 2-5 in writing (an ADR the owner approves) | Yes, after the independent review of this document |
| 2 | The caps of section 4 | Adopt as written; they can be tightened freely, loosened only by a new approval |
| 3 | Install the upgraded controller by hand (blocker 1) | Yes, in a quiet window, after its reviewed PR and a staged release (the owner already does this for controller upgrades) |
| 4 | Stage B written approval (blocker 3) naming "orders ON for commissioning grants only, 24 hours at a time" | Give it only when 1 to 3 are done; it is a separate, later message |

## 9. Work plan (every step a draft PR with a non-author review; CORE implements)
| Step | Work | Owner action |
|---|---|---|
| CP0 | this document and its independent review | none |
| CP1 | `grant-orders` verb in the controller (state table, tests, mutation tests; PAPER_ORDERS representable only with a valid commissioning or statistical grant; every phase re-checks) | by-hand install after review |
| CP2 | the commissioning authority and the boundary check, durable counting, refusal codes, tests | none (code PR) |
| CP3 | labelling and evidence exclusion (schema field, consumer tests, phone label) | none |
| CP4 | dry run in tests of the whole chain with a fake host; then a staged release with orders still OFF | release word |
| CP5 | the owner's Stage B message and the first grant (24 hours) | the owner |
Realistic timing: CP0 to CP3 about 4 to 7 working days with reviews; CP5 depends on the owner's install and approval, so the earliest commissioning order is a matter of days after that, not hours. This is a machinery check; **strategy-based PAPER trading still waits for an Alpha Lab pass.**

## 10. Not done here
No code, workflow, controller change, grant, release, gate, limit, capital or authority change. No order is possible because of this document.
