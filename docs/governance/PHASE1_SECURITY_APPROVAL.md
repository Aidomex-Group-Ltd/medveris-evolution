# Phase 1 RBAC — Security Approval Package

**Document:** docs/governance/PHASE1_SECURITY_APPROVAL.md
**Prepared by:** Engineering (evidence coordinator)
**Prepared date:** 2026-12-05
**Status:** PENDING REVIEWER RESPONSE — no approval recorded
**Implementation commit:** 92c05f49d07e65127ed2b9837dcfbda36d8d6c7d
**Branch:** feat/enhancements-implementation
**Evidence record:** docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md
**Decision register:** docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md

## 1. Review purpose

Independent Security review of the shadow-only Phase 1 RBAC foundation. The reviewer
confirms whether the responsibility catalogue, permission-bundle parity, contextual
composition, tenant and scope containment, capability/access-review isolation,
migration and job boundaries, and database scope enforcement are acceptable for
Phase 1, while route enforcement stays disabled.

## 2. Review scope (Security)

RBAC-REV-01, 02, 03, 05, 06, 08, 09.

## 3. Requirements

1. Is the responsibility catalogue acceptable?
2. Does the permission mapping preserve the legacy permission ceiling?
3. Is contextual permission composition correct?
4. Are tenant and department boundaries sufficiently protected?
5. Are RLS and lifecycle containment sufficient?
6. Is shadow-state isolation maintained?
7. Is the absence of route enforcement appropriate for Phase 1?

## 4. Source files

- packages/authz/src/index.ts (plus policy.ts, matrix.ts, contract.ts)
- packages/authz/src/responsibilities.ts
- packages/authz/src/legacy-role-responsibilities.ts
- packages/authz/src/responsibility-shadow.ts
- apps/api/src/auth/session.ts
- apps/api/src/routes/me.ts
- apps/api/src/routes/content.ts
- packages/db/migrations/*.sql (RLS policies; e.g. 162, 169, 172)
- apps/jobs/src/rbac.ts
- apps/jobs/src/department-escalation.ts
- apps/jobs/src/dispatch.ts

## 5. Migration references

162_rbac_responsibility_shadow.sql, 163_rbac_responsibility_shadow_backfill.sql,
164_rbac_scoped_access_review.sql, 165_rbac_shadow_reconciliation.sql,
166_rbac_shadow_sync_refresh.sql, 167_rbac_shadow_lifecycle.sql,
168_rbac_expiry_job_boundary.sql, 169_rbac_scope_guards.sql,
170_rbac_sync_lifecycle_compat.sql, 172_rbac_scope_containment.sql,
173_department_escalation_jobs.sql, 174_department_escalation_notifications.sql.

## 6. Test evidence (executed 2026-12-05)

- typecheck: PASS (exit 0)
- lint (max-warnings 0): PASS (exit 0)
- git diff --check: PASS (exit 0)
- 9 authorization unit files: 134 tests PASS
  - authz-contextual-parity.test.ts (3)
  - authz-legacy-role-responsibilities.test.ts (2)
  - authz-matrix.test.ts (30)
  - authz-phase1a.test.ts (16)
  - authz-responsibility-catalog.test.ts (2)
  - authz-responsibility-shadow-composition.test.ts (8)
  - authz-responsibility-shadow.test.ts (4)
  - authz.test.ts (12)
  - route-authz-coverage.test.ts (57)
- responsibility-shadow-rls.test.ts: 2 PASS
- rbac-scope-containment.test.ts: 3 PASS
- content.test.ts: 7 PASS

Historical results (recorded 2026-12-04) are superseded by the freshly executed run
above; both runs pass.

## 7. Known limitations

- Bundle parity is role-level only; route- and resource-level parity are RBAC-REV-03/05/06.
- Shadow state is observational; no route guard or RLS policy reads the composition.
- Migrations applied only to local synthetic medveris_test; no hosted ledger inspected.
- Enforcement remains disabled; Phase 6 is separate.
- staff_designations workflow deferred for Phase 1 scope (RBAC-REV-07).

## 8. Outstanding questions

- Is a candidate responsibility bundle carrying only the shared permission ceiling of its
  mapped roles acceptable, or must any role split into narrower responsibilities?
- Does role-level bundle parity suffice, given route/resource parity are reviewed separately?
- Should a department-scoped assignment apply to unit-level context inside that department
  (implemented answer: yes)?
- Are shadow-table RLS and the lifecycle scope guard sufficient containment evidence while
  route enforcement stays off?
- Is a local-synthetic-only migration record acceptable pending separately authorised
  staging verification?
- Does a trigger-level scope guard on the two lifecycle tables satisfy Phase 1 database
  containment, or is a policy-level check also required?

## 9. Reviewer identity

Reviewer name:
Reviewer position:
Organization:
Review date:

## 10. Decision

[ ] APPROVED
[ ] REJECTED
[ ] CHANGES REQUESTED

## 11. Findings

## 12. Required corrective actions

## 13. Final acceptance statement

This approval, if granted, covers only the Phase 1 shadow RBAC scope identified above.
It does not authorize staging, production deployment, hosted migration, or Phase 6
enforcement. Enforcement remains disabled until a separate Phase 6 acceptance.

---
END OF SECURITY PACKAGE (pending reviewer response)
