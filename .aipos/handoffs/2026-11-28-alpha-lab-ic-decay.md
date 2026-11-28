# AIPOS handoff — Alpha Lab IC decay (2026-11-28)

## Current work

- Work order: WO-RESEARCH-20261128-ALPHA-LAB-CODEX-IC-DECAY, status COMPLETED after the release bot merged PR #3349.
- Repository: cinamoncandy/NUSA.
- Branch: codex/alpha-lab-ic-decay-20261128, created from protected main 11058d27b50e518f764fe7ffb17e5be2e498a14b.
- PR [#3349](https://github.com/cinamoncandy/NUSA/pull/3349) is merged. Validated PR head: `57910dd3dd8317495eff047d6db1f7e80498ec9a`; merge commit: `8d66608caf36fdec5958a8780ceedb8dba546a10` (`2026-11-28T05:01:56Z`). Current main observed during reconciliation: `9884340356e9320a38f6e2c08519c7f2749cd9cb`.
- Implementation commit: 5c19230b936492ba7a4443239a487139918291bc.

## Measurement evidence

- The script freezes three sourced signals, four horizons, the 56-market 2026-11-24 discovery cohort, and a 20-day circular moving-block bootstrap before data access.
- One successful historical data measurement ran on 2026-11-28. The first invocation failed before receiving candle data because Node did not use the environment proxy; the successful invocation used NODE_USE_ENV_PROXY=1.
- Public Upbit daily candles only, from 2017-01-01 through 2026-11-04 UTC inclusive. The request's exclusive upper bound is 2026-11-05; the parser rejects any later candle. No order-book endpoint or values were requested.
- Results and per-market OHLCV SHA-256 manifest: docs/research-data/alpha-lab-ic-decay-2026-11-28.json.
- Short descriptive note: docs/ALPHA_LAB_IC_DECAY_RESULT_2026-11-28.md.
- Frozen script SHA-256: d69a349cad545fd0fa3f5866f1e7ae5d2fa30253a52a16e78068a90c597d9059.
- Frozen spec SHA-256: d7476a8c3b26638fb81f94231348addb1e702d60764c3b37cbe077e6e39ae141.
- Manifest SHA-256: 6b696bba6647b3ed8eb16ef5b1485456df9d71235137fcb0d73b7fcfb148afb7.
- JSON file SHA-256: d0d0b87577ac61a066db466f716baf43275ce17a95147a1c9065491b74a6e8b5.
- Measurement is descriptive on already-read history only. It does not choose a winner or hold period, register a signal, authorize PAPER/production behavior, or imply profitability.

## Verification

- node --check scripts/alpha-lab/ic-decay.js: PASS.
- node scripts/alpha-lab/ic-decay.js --self-test: PASS; synthetic horizon-5 IC 0.05 is covered by the interval and the deterministic random-signal interval includes zero.
- pnpm run preflight: PASS, including strict AIPOS YAML validation.
- node scripts/validate-aipos-yaml.js: PASS.
- git diff --check: PASS.
- Recomputed manifest/payload/file hashes and verified all 56 market manifest entries end on or before 2026-11-04: PASS.

## Disclosed gaps

- The work order references section 7 of docs/ALPHA_LAB_V3_CROSS_SECTION_EVALUE_DESIGN_2026-11-27.md, but that file currently contains sections 1-6 only. Candidate definitions and sources are pinned in the script and disclosed in the result note.
- The result-note renderer initially read fetch timestamps from the wrong nested fields. The checked-in note was corrected from the hash-verified JSON manifest without another fetch or analysis. The frozen analysis script was not edited after the successful measurement.
- An owner-supplied independent report accepted the implementation with two disclosed P2 limitations; the GitHub PR review API had no formal review submission. Exact-head CI and Actual PAPER checks passed on `57910dd3dd8317495eff047d6db1f7e80498ec9a`; the release-path merge is recorded below.

## Owner-supplied review follow-up (2026-11-28)

- The independent report supplied by the owner reviewed the prior head `b487e1bcd1476889f7184589248540115344705b` as `ACCEPT WITH P2` (0 P0/P1, 2 P2); it did not independently rerun the analysis.
- The reviewer reported that the full result JSON and source hashes could not be independently inspected in that session; the prior local hash verification recorded above remains the available evidence.
- The result note now states that its interval is conditional on the fixed 20-observation block length and that the hashed manifest does not preserve raw candles for exact reconstruction.
- This is a documentation-only clarification. The frozen script, result JSON, and hashes are unchanged; the one-time historical analysis was not rerun.
- Updated documentation head `284e5b734061454a51db5e8819ac79232052cb4c` passed exact-head CI #15003 and Actual PAPER evidence #10648. The corresponding AIPOS state update is evidence-only; fetch the latest PR head and its CI before review.
- A fresh owner-supplied review accepted head `4ff6438288901e5210a2e958d531084a1a919a79` with two disclosed P2s. The release-path merge occurred later on 2026-11-28; no winner selection, signal registration, or trading followed.

## Safety and next action

PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / realOrderAuthority=false / realTransferAuthority=false / aiAuthority=ZERO_AUTHORITY / FAIL_CLOSED.

No server, service, workflow, risk gate, threshold, capital, or authority was changed. The owner-supplied fresh review of head `4ff6438288901e5210a2e958d531084a1a919a79` returned `ACCEPT WITH P2` (0 P0/P1); the merged head `57910dd3dd8317495eff047d6db1f7e80498ec9a` passed exact-head CI run `46109583961`, Actual PAPER run `46109583875`, and companion checks. The release bot merged PR #3349 as commit `8d66608caf36fdec5958a8780ceedb8dba546a10`. The two P2 limits remain: fixed 20-observation bootstrap sensitivity was not measured, and raw candles were not archived. This is descriptive research only. No signal is registered, selected, or traded; any new historical analysis or rerun requires a new work order.
