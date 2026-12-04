# Phase 1 role-to-responsibility mapping draft

- **Status:** Draft only; DEC-01 and DEC-02 are unapproved.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Current role inventory

Source: `packages/authz/src/index.ts` (`ROLES`).

- patient
- proxy
- receptionist
- nurse
- midwife
- clinician
- specialist_clinician
- diagnostic_practitioner
- department_lead
- facility_admin
- finance
- auditor
- credential_reviewer
- pharmacist
- laboratory
- radiology
- radiographer
- radiologist
- lab_validator
- ward_manager
- privacy_officer
- public_health
- hr
- records
- theatre
- housekeeping
- porter
- mortuary
- cssd
- biomedical
- quality
- it_admin
- research
- content_editor
- content_reviewer
- opportunity_moderator
- owner
- department_admin
- unit_lead
- staff
- report_viewer
- global_system_administrator
- global_price_manager
- country_price_administrator
- facility_view_only
- facility_finance_manager
- billing_officer

## Mapping rules (draft)

- Role bundles remain the migration bridge until DEC-01 is approved.
- Professional designation, operational responsibility, primary membership posting, department/unit scope, temporary grants, and effective composed permissions must be represented separately.
- No role may be treated as an overbroad or unreviewed capability.
- Clinical authority must not be inferred from job title alone.
- Responsibility catalog and assignment lifecycle remain shadow-only until parity and approval.

## Required follow-up

- Map every role to a reviewed responsibility bundle or documented compatibility exception.
- Define permission ceilings and exceptions.
- Add assignment/approve/reject/revoke/expire lifecycle tests.
- Produce a shadow parity report before any enforcement change.
- Keep `FEATURE_RBAC_ENFORCE=false`.

## Blockers

- DEC-01 and DEC-02 are unapproved.
- No shadow parity evidence exists.
- No `/me` capability or access-review implementation exists in the active checkout.
