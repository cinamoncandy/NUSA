# NUSA AI decision-horizon and authority map

Work order: WO-ARCH-20261203-DECISION-HORIZON-AUTHORITY-MAP.
Base main at planning: 60897f9894ce1e4a698841b7afe3a4f0cbaf290e.
Draft PR: #3441 — https://github.com/cinamoncandy/NUSA/pull/3441
Branch: codex/decision-horizon-authority-map-20261203.
Initial documentation commit: 0403f505c6fbce243b6486c472c26d5f216db80a.
AIPOS PR-identity update parent: 50b7efd92ce5edacf987cfad058ae672ebb3f4ae. The current head advances when this corrected handoff/state and work order are committed; use the live GitHub PR head for review and CI conclusions.

## Purpose

This documentation-only proposal adds an explicit map from time-to-decide to the role AI may play in NUSA. It uses only the image's conceptual two-axis framing. The image's firm examples, figures, and equations were not independently verified and are not used as NUSA evidence.

## Existing contracts checked

- ADR-0004 and ADR-0005..0013: AI remains zero-authority, evidence-bound, calibrated where claimed, resource-governed, and unable to change execution, risk, promotion, or LIVE authority.
- WO-0050/WO-0051: production/LIVE transition remains owner-controlled and requires external-human evidence.
- Alpha Lab status v2 design: recording health, evaluation status, verified observation chains, pre-registered dates, and published return values remain distinct.
- WO-AI-011 remains planned; this proposal does not claim its evaluation contract is complete.

## Proposed architecture update

Append section 22, Decision Horizon and Authority Map, to docs/NUSA_AI_ARCHITECTURE_V1.md. It defines qualitative response-horizon classes for execution, research, portfolio/macro analysis, evaluation display, and production/LIVE transition. It separately identifies permitted AI participation, final authority, evidence requirements, and fail-closed behavior.

The key rule is that speed, sample count, model confidence, calibration, provider consensus, or positive results do not increase authority. Response time is not the holding period or evaluation window. NUSA does not adopt an AI-decides order tier.

## Scope and safety

Changed paths: the architecture document, this AIPOS handoff, the work order, and the AIPOS state record. No code, test, workflow, risk, capital, research preregistration, model, host, exchange, or release file is changed. No manual market-data access, protected price-window access, host action, model-provider call, or release dispatch was performed. GitHub automatically started the normal PR CI, which includes Actual PAPER Public-Market Runtime Evidence; at the last check for PR head 50b7efd92ce5edacf987cfad058ae672ebb3f4ae the run was pending/in progress. No workflow was manually rerun and no artifacts or logs were opened.

Safety remains PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY. The PR is Draft for owner and independent review; no runtime permission is requested.

## Validation status

No local tests were added or run for this documentation proposal. Exact-head repository documentation, architecture-consistency, AIPOS provenance, and strict-YAML CI checks are pending. The PR head advances with each documentation commit; always fetch the current GitHub head before evaluating CI or review results.
