# Phase 2 department queue routing draft

- **Status:** Design only; DEC-03 is unapproved.
- **Branch:** `fix/ci-plan-name-test`
- **Date:** 2026-12-04

## Purpose

Define routing, ownership, and escalation behavior for department queues before implementation.

## Routing key

- Authoritative `department_id` is the routing key.
- Legacy routing enums remain compatible during migration.
- Cross-tenant routing must be rejected.
- A request must not route to a department outside its tenant or clinical scope.

## Ownership

- Every queued request has one accountable owner or an explicitly unassigned state.
- Ownership changes must be audited.
- Reassignment must preserve prior owner history.
- Queue visibility must be limited by responsibility and scope.

## Priority and due dates

- Each request has a priority and due date where applicable.
- Overdue state must be deterministic.
- Escalation policy must be explicit and auditable.
- Escalation must not bypass authorization.

## Queue surfaces (draft)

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
- Add department routing by authoritative `department_id`.
- Do not remove legacy route behavior until parity is demonstrated.

## Required tests (draft)

- queue visibility by role and scope
- ownership assignment and reassignment
- due date and overdue behavior
- escalation behavior
- cross-tenant and wrong-department rejection
- canonical record preservation

## Blockers

- DEC-03 is unapproved.
- No department request entity exists in the active checkout.
- No queue E2E exists in the active checkout.
- Enforcement must remain disabled.
