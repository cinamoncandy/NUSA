# Market structure source audit M2 handoff

Date: 2026-12-07  
Work order: WO-RESEARCH-20261130-CODEX-MARKET-STATE-AND-DATA-AUDIT  
Branch: codex/wo-research-20261130-market-state-m2  
Base main: c43e44c88f58c2ab955482edb097448c7d183648

## Result

Completed the documentation-only M2 provider source audit in docs/market-structure-data-source-audit-2026-12-07.md. The source audit covers the ten requested data families, NUSA's existing source paths, provider cost/access facts, history and rate-limit facts where published, temporal/revision gaps, licensing uncertainty, and a first research set recommendation.

## Key findings

- NUSA already has research-only Binance USD-M funding data. The funding row stores the event timestamp but not first NUSA receipt time.
- OI appears in feature inputs, but the reviewed NUSA collector/storage does not fetch or store OI. Binance's historical OI endpoint exposes only the latest 30 days.
- No local path was found for BTC dominance, stablecoin supply, exchange flows, unlocks, TVL, active users, holder concentration, or social attention.
- Recommend reusing funding; BTC dominance is the first new candidate after owner M1 selects source and plan; OI is forward-only only after owner M1 decision; defer other data until cost, terms, PIT and revision risks are resolved.
- No performance improvement has been measured.

## Scope and validation

Owner reply “다 해” followed the explicit scope notice that only official public provider documentation would be read. Only official docs, pricing and terms pages were requested. No market-data/API endpoint, credentials, provider account, provider contact, market-data file, model or protected evaluation data was accessed.

Local strict YAML parsing, official-link host allowlisting, and report whitespace checks passed. Exact-head CI and independent review are still pending. The M2 report must remain documentation-only; M1 owner decision is required before any provider API call or data collection.

## Next permitted action

Open one Draft PR, obtain non-author review, and request/await owner M1 provider, plan, budget and retention decision before any data collection or contact.

Safety remains PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY and FAIL_CLOSED.

