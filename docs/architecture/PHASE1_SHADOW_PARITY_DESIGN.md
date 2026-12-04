# Phase 1 shadow parity design draft

- **Status:** Design only; DEC-01 and DEC-02 are unapproved.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Purpose

Define how the proposed responsibility model will be compared with the existing role-bundle model before any enforcement change.

## Comparison inputs

- actor identity
- tenant and facility context
- department and unit scope
- current role set
- implied roles
- permission bundle
- temporary grants
- scoped memberships
- resource and route context
- effective permission result

## Proposed parity checks

- same allow/deny result for protected routes
- same tenant isolation result
- same department/unit scope result
- same break-glass and platform-operator result
- same patient-facing and clinical workflow result
- no unexplained permission differences

## Required evidence

- named commit
- test run identifier
- actor sample set
- resource sample set
- route sample set
- difference report
- reviewer sign-off from Security, Product, and Clinical

## Failure handling

- Any unexplained difference blocks enforcement.
- Differences must be classified as expected compatibility behavior or a defect.
- No route or RLS policy may be converted until the report is reviewed.

## Blockers

- DEC-01 and DEC-02 are unapproved.
- No responsibility catalog exists in the active checkout.
- No effective actor composition exists in the active checkout.
- No shadow comparison implementation exists in the active checkout.
- `FEATURE_RBAC_ENFORCE` must remain false.
