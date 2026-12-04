# Phase 7 staging readiness checklist draft

- **Status:** Design only; no staging or production operation is authorized.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Purpose

Define the staging and release-readiness evidence required before any production authorization.

## Staging requirements

- deploy accepted branch to staging
- keep enhancement feature flags off initially
- progressive enablement with owner approval
- smoke and E2E verification
- rollback rehearsal
- backup and restore rehearsal
- monitoring and alerting
- release record

## Required gate evidence

- synthetic staging environment is healthy
- required test suites pass on the release commit
- rollback and restore are rehearsed and measured
- feature flags default off and are explicitly enabled per phase
- security, clinical, finance, and operations review records are complete
- separate production authorization issued by a production owner

## Production-readiness items to reconcile

- real-data launch prerequisites
- clean working tree before deploy-gate release
- recurring backup restore drill schedule
- error-tracking vendor decision
- secret rotation automation and drills
- missing `.env.example` entries
- cookie-consent capture
- email deliverability verification

## Blockers

- Phases 1-6 exit criteria are not evidenced.
- No flags-off staging deployment exists for the enhancement scope.
- No rollback or restore rehearsal exists for the enhancement scope.
- No separate production authorization exists.
- Production and staging operations remain unauthorized by this document.
