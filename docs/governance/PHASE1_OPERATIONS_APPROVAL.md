# Phase 1 RBAC — Operations Approval Package

**Document:** docs/governance/PHASE1_OPERATIONS_APPROVAL.md
**Prepared by:** Engineering (evidence coordinator)
**Prepared date:** 2026-12-05
**Status:** PENDING REVIEWER RESPONSE — no approval recorded
**Implementation commit:** 92c05f49d07e65127ed2b9837dcfbda36d8d6c7d
**Branch:** feat/enhancements-implementation
**Evidence record:** docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md
**Decision register:** docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md

## 1. Review purpose

Independent Operations review of Phase 1 migration boundaries, background job
privileges, and the acceptability of local synthetic database evidence. The reviewer
confirms whether migration boundaries are appropriate, whether job privileges are
sufficiently restricted, whether local synthetic evidence is acceptable for Phase 1,
and what additional operational verification is required before staging.

## 2. Review scope (Operations)

RBAC-REV-08.

## 3. Requirements

1. Are migration boundaries appropriate?
2. Are background job privileges sufficiently restricted?
3. Is the local synthetic database evidence acceptable for Phase 1?
4. What additional operational verification is required before staging?

## 4. Source files

- apps/jobs/src/rbac.ts
- apps/jobs/src/department-escalation.ts
- apps/jobs/src/dispatch.ts
- apps/jobs/src/index.ts
- packages/db/migrations/162_rbac_responsibility_shadow.sql
- packages/db/migrations/167_rbac_shadow_lifecycle.sql
- packages/db/migrations/168_rbac_expiry_job_boundary.sql
- packages/db/migrations/173_department_escalation_jobs.sql
- packages/db/migrations/174_department_escalation_notifications.sql

## 5. Migration references

162 through 174 (RBAC slices 162-170, 172; departmental request slices 171, 173,
174). Migration 161 (patient identification) is preserved unchanged and is not
part of Phase 1 RBAC.

## 6. Job privilege boundary

- Jobs role holds EXECUTE on app.expire_rbac_shadow_records().
- Jobs role holds read/append rights on departmental requests.
- No RBAC enforcement flag or shadow-based authorization path exists.
- Migrations applied only to local synthetic medveris_test; no hosted database read
  or written.

## 7. Test evidence (executed 2026-12-05)

- typecheck: PASS (exit 0)
- lint (max-warnings 0): PASS (exit 0)
- git diff --check: PASS (exit 0)
- responsibility-shadow-rls.test.ts: 2 PASS
- rbac-scope-containment.test.ts: 3 PASS
- department-escalation.test.ts: PASS (referenced in review record)
- department-escalation-notifications.test.ts: exists

## 8. Known limitations

- No hosted migration ledger was inspected.
- Staging and production remain unverified and require separate authorization.
- Local synthetic database only; prefix sizing belongs to DEC-07 and was not changed.
- Repeated runs against one long-lived synthetic database can exhaust the tri-letter
  facility prefix space; a guarded reset restores a green run.

## 9. Outstanding questions

- Is a local-synthetic-only migration record, with no hosted ledger inspection,
  acceptable Phase 1 evidence pending a separately authorised staging verification?
- What additional operational verification is required before staging?

## 10. Reviewer identity

Reviewer name:
Reviewer position:
Organization:
Review date:

## 11. Decision

[ ] APPROVED
[ ] REJECTED
[ ] CHANGES REQUESTED

## 12. Findings

## 13. Required corrective actions

## 14. Final acceptance statement

This approval, if granted, covers only the Phase 1 shadow RBAC scope identified above.
It does not authorize staging, production deployment, hosted migration, or Phase 6
enforcement. Enforcement remains disabled until a separate Phase 6 acceptance.

---
END OF OPERATIONS PACKAGE (pending reviewer response)
