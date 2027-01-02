# Upbit limit-buy FOK handoff — 2027-01-02

## Scope and safety

- Work order: `WO-CORE-20270102-UPBIT-LIMIT-BUY-FOK`.
- Base: `main` at `5befcf3125d6a140483bd937f4c632198aaac3d9`.
- The work is limited to request mapping in the existing dormant Upbit adapter and synthetic tests.
- Preserve `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`, and fail-closed defaults.
- No live credentials, exchange endpoint, actual order/cancel/transfer, production server/database, protected holdout, merge, or deployment.

## Evidence and bounded choice

- Issue #3772 item 7 reports that a partial limit BUY could leave a residual below Upbit's minimum sellable amount and notes the adapter already has a `time_in_force` field.
- No numeric threshold for “small entries” is specified. The scoped choice is FOK for every LIMIT BUY in this dormant adapter; LIMIT SELL and MARKET behavior remain unchanged.
- The normal production/default adapter remains mutation-disabled. Any test transport uses only a synthetic fake endpoint and fake credentials.

## Progress

- Branch claimed from current `main`; implementation and local validation are pending.
- The related #3783 exact-head CI completed successfully, but its independent non-author review is still absent. That PR is separate and is not modified by this work.

## Next

Implement the mapping and assert both the request payload and unchanged sell/market payloads using the existing synthetic execution-port tests. Keep any PR in Draft until exact-head CI and the owner-designated independent review pass.
