# Alpha Lab status v2 exporter handoff

Work order: WO-RESEARCH-20261201-CODEX-ALPHA-LAB-STATUS-V2-EXPORT

The exporter draft is PR #3377. It remains incomplete and must remain draft pending independent review.

The v2 builder and CLI have synthetic coverage for schedule bytes and evidence, checkpoint chains, gated evaluation, review scope and v1 compatibility. The latest locally tested revision passed 62 focused tests, preflight and ESLint. CI runs on GitHub after the PR base was changed to main; inspect the current head's results before relying on them.

Two contract questions remain in the PR description. A missing schedule has no trusted point dates, so the current exporter raises SCHEDULE_UNVERIFIED rather than returning the specified dated WITHHELD points. Review ledger hash chaining currently uses canonical JSON followed by one LF; the producer's convention needs confirmation. Neither choice has been independently approved.

Real GitHub publisher evidence, artifact restoration and server/phone integration have not been exercised. No actual market data was read. PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false and aiAuthority=ZERO_AUTHORITY.
