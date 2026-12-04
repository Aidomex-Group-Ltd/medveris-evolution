# Phase 6 protected route inventory draft

- **Status:** Design only; enforcement remains disabled.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Purpose

Prepare the inventory needed before introducing one canonical authorization decision point.

## Required decision point

Every protected mutating route must evaluate:

- permission
- scope
- tenant context
- resource context where applicable

Existing role arrays are compatibility inputs only, not the new enforcement authority.

## Required conversions

- route enforcement coverage
- RLS helper conversion
- `app.has_permission`
- `app.in_scope`
- protected-route coverage
- FHIR and DICOMweb authorization
- terminology mappings
- tenant isolation
- access-review reporting

## Required tests

- every protected mutating route has a canonical decision test
- RLS isolation and direct-SQL negative tests
- FHIR, DICOMweb, and terminology suites
- access review identifies no unresolved critical grant or scope leak
- shadow parity shows zero unexplained permission differences

## Current state

- 47 roles and existing permission bundles in `packages/authz/src/index.ts`
- implied roles, scoped memberships, and role grants
- session, CSRF, and MFA controls
- forced RLS and transaction actor context
- existing authorization matrix and unit tests
- platform operator and break-glass flows

## Blockers

- Phase 1 shadow parity is not evidenced.
- Phases 2-5 are not stable.
- No canonical authorization decision point exists in the active checkout.
- `FEATURE_RBAC_ENFORCE` must remain false.
- Interoperability access-review policy is incomplete.
