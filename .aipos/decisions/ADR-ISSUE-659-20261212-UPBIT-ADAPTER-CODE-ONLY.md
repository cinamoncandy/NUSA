# OWNER Decision — Issue #659 Upbit Adapter Code-Only Completion

**Status:** ACCEPTED FOR CODE IMPLEMENTATION ONLY  
**Decision date:** 2026-12-12  
**Scope:** Dormant Upbit execution adapter implementation and synthetic validation

## Context

Issue #659 and the current production transition mission keep actual LIVE order
submission, cancellation, transport connection, and real-money execution out of
scope. PR #1085's repository-controlled order and cancel paths were rejected and
closed. The existing code now keeps the production factory fail-closed and uses
synthetic execution ports for lifecycle, idempotency, partial-fill, and recovery
tests.

The OWNER subsequently instructed CORE to complete the adapter, within the prior
P0 implementation request whose explicit boundary excludes live activation and
requires mock/isolated validation.

## Decision

Permit a provider-specific Upbit order execution adapter to be implemented
against the existing generic execution contract, with synthetic-only tests. The
adapter remains dormant: do not register it in a production composition root,
make the default factory return it, or connect its transport during this work.
Ambiguous submit/cancel outcomes must remain UNKNOWN and reconcile through
existing query/idempotency paths; never blindly resend a mutation.

## Boundaries that remain unchanged

- `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and
  `aiAuthority=ZERO_AUTHORITY` remain fixed.
- This decision does not authorize resolving or using real execution
  credentials, connecting to Upbit, submitting/canceling a real order,
  deployment, activation, transfers, or risk/scale changes.
- The default LIVE execution factory and capability registry remain
  fail-closed. Existing read-only credentials retain read-only permissions.
- WO-0051 remains `HUMAN_ENVIRONMENT_ONLY`; it cannot be satisfied by this
  decision, chat, synthetic tests, or repository changes.

This decision permits source implementation only. Any later connection,
credential execution use, production registration, or real-money mutation
requires a separate OWNER decision and the existing human/environment gates.
