# ADR-RISK-20261203-COMMISSIONING-CP6-MARKET-ALLOWLIST

Status: PROPOSED (draft PR, needs a non-author review of the exact head). Authority impact: none (PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY, realOrderAuthority=false, FAIL_CLOSED).

## Context
The commissioning design fixed the market to KRW-BTC. The owner chose Ripple (KRW-XRP), which is also the only market the PAPER feed runs (`deploy/oracle/paper-markets.json`). "All Upbit markets" was asked first and is not done.

## Decision
- The commissioning market is a CLOSED allow-list of exactly `{KRW-BTC, KRW-XRP}` and a grant names ONE of them. The controller requires `--market` (no default), the cloud parser accepts only an allowed market, the order check compares with the grant's market, the plan source uses the grant's market. Any other value ("ALL", a list, a wildcard, lowercase, padded, KRW-ETH) is refused. Changing the list needs a new owner-visible PR.
- Why a closed list and not a pattern: a pattern is an open door for every KRW market, whose liquidity, minimum order and price step were never reviewed; each added market needs its own check of quotes, order book and strategy decisions.
- Every other cap stays: 10 000 KRW notional with the 1 % headroom, 4 orders per KST day and per grant, 1 open position, 24 h per grant, 7 days in total. No gate, limit, capital, policy file or statistical permit authority changes. With no grant the behaviour is today's.
- XRP's whole-KRW price grid showed a BUY whose closing SELL the ledger could refuse; the plan source (commissioning only) now also rejects a budget-limited fill and a floored quantity (a lot the book would not fill exactly), so no BUY is planned that leaves a position the ledger refuses to close. The shared loop and ledger are untouched.

## BTC is accepted but idle
The PAPER feed carries only KRW-XRP, so a KRW-BTC grant would be accepted and never order. KRW-BTC stays in the list (the work order names two markets) and a test pins that it is not in the feed; the first usable grant market is KRW-XRP. Skipped lots in the plan source are counted by reason (BUDGET_LIMITED, FLOORED_LOT, LEDGER_DISAGREES).

## Consequences
The first grant for KRW-XRP is possible only after this PR is merged and released (after CP4b). No grant, order or release is part of it.
