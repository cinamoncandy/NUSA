# PAPER ledger rejects malformed fill sides

Work order: `WO-PAPER-20261214-LEDGER-SIDE-VALIDATION`  
Implementation branch: `codex/nusa-main-trade-engine-completion-20261214`  
Base main: `0fc7e0d1af8336d34f25d8901729922a3baa76be`

## Finding and change

`apps/cloud/src/paperAccountingLedger.ts` replayed every fill whose side was not `BUY` through the `SELL` branch. Reproduction with a valid BUY followed by a fill with side `CORRUPT` returned cash `1100`, realized PnL `100`, and a zero position. The canonical fill boundary now accepts only exact `BUY` and `SELL` values and throws `PAPER_LEDGER_INVALID_FILL` otherwise.

The added regression checks malformed, empty, and lowercase sides and verifies valid BUY/SELL cash, position, and realized PnL remain unchanged. No order activation, permit, risk policy, exchange transport, production composition, or LIVE boundary changed.

## Verification

- Focused regression plus existing legacy recovery: 7/7 passed (2 new, 5 legacy).
- `pnpm run preflight`: passed.
- AIPOS YAML (1004 files), drift, work-order provenance, and cross-AI conformance: passed.
- `git diff --check`: passed.
- The final PR head was `36de5dfe7abcc2c1848d01facb5f6d1fabe2ad61`; exact-head CI [49209135860](https://github.com/cinamoncandy/NUSA/actions/runs/49209135860) and public-market PAPER evidence [49209136006](https://github.com/cinamoncandy/NUSA/actions/runs/49209136006) passed.
- Restricted transport [49209135934](https://github.com/cinamoncandy/NUSA/actions/runs/49209135934), read-only broker [49209135997](https://github.com/cinamoncandy/NUSA/actions/runs/49209135997), capability surface [49209135844](https://github.com/cinamoncandy/NUSA/actions/runs/49209135844), and activation rehearsal [49209135910](https://github.com/cinamoncandy/NUSA/actions/runs/49209135910) passed on the same head.
- GitHub review APPROVED by `gatinurshalisa-tech` for final head `36de5dfe7abcc2c1848d01facb5f6d1fabe2ad61` at `2026-12-14T03:55:20Z`.
- PR [#3563](https://github.com/cinamoncandy/NUSA/pull/3563) merged as `3a40caae9a23c5c0272bf16a30510c5a192ed20d`, an ancestor of main `52386ad7152060974a1095d47dbbc466445ab0af`.
- An earlier narrow TypeScript command reported three diagnostics in unchanged storage files; final exact-head full CI passed.

## Next

The fill-side validation subtask is complete. Parent issue [#2009](https://github.com/cinamoncandy/NUSA/issues/2009) remains open for SUB's research-consumer account-return contract; consume the existing canonical projection without adding a duplicate ledger calculator. Keep PAPER order activation off; this evidence grants no deployment or live execution authority.
