# Phase 1 assignment lifecycle design draft

- **Status:** Design only; DEC-01 and DEC-02 are unapproved.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Scope

This note defines the proposed lifecycle for:

- professional designations
- operational responsibilities
- primary membership postings
- department/unit scope
- temporary or exceptional permission grants

No tables, migrations, routes, or enforcement changes are included.

## Proposed lifecycle states

- `requested`
- `approved`
- `active`
- `rejected`
- `revoked`
- `expired`

## Required lifecycle rules

- A request must identify the subject, responsibility, scope, reason, and requester.
- Approval must be recorded by an independent approver where required by policy.
- Revocation must be auditable and must not silently remove historical evidence.
- Expiry must be evaluated deterministically by time and scope.
- Cross-tenant assignment must be rejected.
- Scope must be constrained by membership and tenant context.
- Deny overrides, allow ceilings, and scope rules must be unit tested before implementation.

## Required audit events

- assignment requested
- assignment approved
- assignment rejected
- assignment revoked
- assignment expired
- scope changed
- temporary grant created
- temporary grant expired or revoked

## Shadow-only requirement

- Lifecycle implementation remains disabled until catalog and role mapping are reviewed.
- Shadow parity must show no unexplained differences.
- Negative scope and tenant tests must pass.
- Security, product, and clinical reviewers must approve the evidence.

## Blockers

- DEC-01 and DEC-02 are unapproved.
- No responsibility catalog exists in the active checkout.
- No effective actor composition exists in the active checkout.
- No `/me` capability or access-review surface exists in the active checkout.
