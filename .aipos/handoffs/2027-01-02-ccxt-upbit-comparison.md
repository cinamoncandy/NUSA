# CCXT vs native Upbit adapter — 2027-01-02

Work order: `WO-EXEC-20270102-CCXT-UPBIT-COMPARISON`
Base main: `54b6a798e4537cbd8006766c87025570739c4774`
Branch: `codex/WO-EXEC-20270102-CCXT-UPBIT-COMPARISON`
Evidence commit: `98756fc071e413aa39ea18923698c18d9caf7ec3`
Pull request: [#3788](https://github.com/cinamoncandy/NUSA/pull/3788), Draft/open

## Decision

Keep NUSA's native Upbit implementation; do not add CCXT to the application dependency graph. CCXT 4.6.0 covers common Upbit spot order mappings, but it does not replace NUSA's durable idempotency, identifier-based recovery, fail-closed execution boundary, or reconciliation integration. Its parsed tick precision remains generic, and its unified `fetchOrders` and `fetchMyTrades` capabilities are absent. The published MIT package also adds six runtime dependencies and 72,411,982 unpacked bytes.

## Reproducible evidence

Run `.aipos/evidence/run-ccxt-upbit-4.6.0-mock-contract.sh`. It downloads the exact npm tarball, verifies the registry integrity (`sha512-0eBGoU4nTcYCEmUyx2he4WOdsAevSS9HIJ4aHhZUVDXzG9xBS8Yb9wvcQCe8hIkg/vHlKdMM4q1ZXVU14F59Qg==`), extracts `package/js/src/upbit.js`, verifies its SHA-256 (`413ced146333fdf530912c9b9e395c3a9ac1d903226cd05a9cc46f122186a329`), then runs 10 synthetic method-level tests. Latest result: 10/10 passed.

The harness injects fake public/private endpoint methods; it makes no request to `api.upbit.com`, has no private keys, and does not exercise CCXT's real HTTP signing or retry layer. These are package-method contract checks, not exchange integration or live readiness evidence.

## NUSA and PR state

- Native adapter work is already merged in #3533. `upbitRestAdapter.ts` remains read-only; `upbitExecutionRestClient.ts` contains dormant mapping; `durable-execution.ts` owns persistent client IDs and ambiguous-result reconciliation. Production/default submission remains disabled.
- #3787 is an independent open draft, head `0cfcccf5a6a6829f43701c0f21df5c81b11b7893`. Its six focused native Upbit/execution files passed locally 42/42. Exact-head CI run `53292620958` failed in the Windows `research-candle-retention` timing gate (78.9804 ms median against 30 ms); its companion workflows passed. Independent review has not been submitted. It is currently mergeable against main, but neither that CI failure nor its review is resolved here.
- #3788 initial head `cbe7a8db23f468b3ce516fe54fe31276aabb017f` failed exact-head CI run `53300732176`. The generic fast changed-test gate tried to directly execute the evidence file ending in `.test.cjs` without the source-path environment supplied by the dedicated wrapper. Three coverage shards and validation failed on this same assertion; safety companion checks passed. The method assertions were not reached. Renaming the evidence harness to `.cjs` left the checked verified-source wrapper as its only supported invocation; it passes 10/10 locally.
- Corrected exact-head CI run `53301621105` for `7648c9ab25368fab29903c27f08dc15df1a52bb3` completed with `test`, `coverage`, `validation`, all four `coverage-core-*` shards, `coverage-ui-e2e`, and companion checks `verify`, `rehearsal`, `readiness`, `actual-paper-runtime`, and `guard` successful (13 total). `attest-causal-regression` and `causal-regression-contract` were conditionally skipped.
- The AIPOS follow-up head `58e74c60a9f260cf8bcfad72e5e9d0db15a8a211` also completed run `53303171827` with the same 13 checks successful and two causal checks conditionally skipped. No failed or pending checks remain on that head.
- #3784 is Claude-owned, open as draft, and its feasibility helper remains unconnected. No Claude-owned files were touched.
- Other current open-PR gates: #3783 exact-head CI and companions pass, review not observed; #3759 CI and companions pass but its three prior non-author reviews are DISMISSED; #3763 CI and companions pass with no review; #3725 CI fails with companions passing and no review; #3738 has no workflow run or review. These tasks were not modified.
- WO-0051 remains the human/environment-only production transition gate. No live adapter activation, real-order test, server/database action, or deployment occurred.

## Next gate

Work order remains `IN_PROGRESS` because independent review is still pending; exact-head CI is green. The evidence bundle is at `98756fc071e413aa39ea18923698c18d9caf7ec3`; both corrected exact-head CI runs `53301621105` (head `7648c9ab25368fab29903c27f08dc15df1a52bb3`) and `53303171827` (head `58e74c60a9f260cf8bcfad72e5e9d0db15a8a211`) are green, with later AIPOS/PR metadata commits on the same work branch. PR #3788 is draft/open and no reviewer was designated. A non-author reviewer must review the evidence before it claims independent verification. Separately, #3787 needs its Windows timing-gate failure resolved with evidence and independent review. Any live transition remains blocked by WO-0051 until its human/environment evidence exists.
