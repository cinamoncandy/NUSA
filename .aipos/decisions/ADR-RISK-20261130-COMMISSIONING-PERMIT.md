# ADR-RISK-20261130-COMMISSIONING-PERMIT

Status: ADOPTED, EFFECTIVE ONLY AFTER A CLEAN FINAL REVIEW (owner message "승인", 2026-11-30 KST), scope limited as below.

## Adopted
- D1: the commissioning rule of `docs/COMMISSIONING_PERMIT_DESIGN_2026-11-30.md` sections 2-5, as a separate class that never weakens PERMIT. It amends owner decision 1 (2026-11-16) and the V5/C4 invariant: `PAPER_ORDERS` stays unrepresentable unless a valid commissioning or statistical grant exists.
- D2: the caps of section 4, approval per grant (never standing).
- D3: evidence isolation, separate PAPER account preferred, else a fail-closed read filter (CORE decides at CP3).
- Adoption applies to the design text at the head merged with this ADR, after the third independent review of the document is clean. Any later change to a cap or rule needs a new owner approval.

## NOT given by this approval
- D4: the by-hand controller install, and Stage B (orders ON). Each needs its own later written message.
- No grant is issued, no code, gate, limit, capital or authority changes. PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY hold.

## Next
CP1-CP4 as draft PRs with non-author review; CP3 (evidence exclusion) before any grant.
