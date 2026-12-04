# Phase 2 departmental request model draft

- **Status:** Design only; DEC-03 is unapproved.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Purpose

Define the request model required before departmental queue implementation.

## Request kinds

- standalone administrative request
- clinician-authorised order
- prescription
- referral
- clinical service result follow-up

## Required fields

- patient reference where clinically applicable
- canonical encounter reference where clinically applicable
- request kind
- routing code
- authoritative department identifier
- department/unit scope
- authorising clinician
- authorisation basis
- prescription, referral, or order reference
- assignee or owner
- priority
- due date
- escalation policy
- source
- idempotency key
- audit history
- terminal result

## Encounter rule

Existing `care_recommendations.encounter_id` is `NOT NULL`. A request model that supports standalone requests must not fabricate encounters. Either encounter linkage must become nullable where clinically safe, or a separate request entity must reference encounters optionally.

## Transition rules (draft)

- request
- accept
- progress
- complete
- cancel
- reassign

Invalid transitions must be rejected and audited.

## Queue requirements

- nursing
- maternity
- laboratory
- imaging/radiology
- pharmacy
- theatre/procedure
- finance
- records
- other approved departments

## Compatibility

- Preserve `/work-queues/:department`.
- Route by authoritative `department_id`.
- Retain routing enum compatibility during migration.

## Blockers

- DEC-03 is unapproved.
- No canonical departmental request entity exists in the active checkout.
- No standalone request support exists in the active checkout.
- No queue E2E exists in the active checkout.
