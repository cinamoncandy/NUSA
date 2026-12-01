# Alpha Lab E2 zero-volatility follow-up

The owner-supplied independent review of #3357 at 1280b6be found a P2: LISTING_AGE can sort an undefined score. The runner now refuses zero volatility and non-finite scores instead of producing a ranking. This intentionally differs from the reference in that edge case; reproduction on the original historical files remains unverified.

The synthetic regression and E2 suite pass 19/19; `node --check`, `git diff --check`, and `CI=true pnpm run preflight` pass. No market prices or order-book data were read. Request fresh non-author review and exact-head CI for the new commit; keep the PR Draft and use the normal release path.
