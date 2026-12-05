# Phase 1 RBAC — Product Approval Package

**Document:** docs/governance/PHASE1_PRODUCT_APPROVAL.md
**Prepared by:** Engineering (evidence coordinator)
**Prepared date:** 2026-12-05
**Status:** PENDING REVIEWER RESPONSE — no approval recorded
**Implementation commit:** 92c05f49d07e65127ed2b9837dcfbda36d8d6c7d
**Branch:** feat/enhancements-implementation
**Evidence record:** docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md
**Decision register:** docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md

## 1. Review purpose

Independent Product review of the Phase 1 responsibility assignment lifecycle, read-only
access review, and the staff designation deferral. The reviewer confirms whether the
request/approve/reject/revoke flow, separation of duties, approval ceilings, expiry
and revocation, and the read-only access-review surface are acceptable for Phase 1,
and whether deferring the staff_designations write/verification workflow is
acceptable.

## 2. Review scope (Product)

RBAC-REV-04, 06, 07.

## 3. Requirements

1. Is the responsibility assignment lifecycle acceptable?
2. Is separation of duties adequate?
3. Are approval ceilings appropriate?
4. Are expiry and revocation acceptable?
5. Is the read-only access-review implementation sufficient?
6. Is the staff designation deferral acceptable?

## 4. Source files

- apps/api/src/routes/content.ts
- apps/api/src/routes/me.ts
- apps/api/src/auth/session.ts
- apps/jobs/src/rbac.ts
- packages/authz/src/responsibilities.ts
- packages/authz/src/responsibility-shadow.ts
- packages/db/migrations/162_rbac_responsibility_shadow.sql
- packages/db/migrations/164_rbac_scoped_access_review.sql
- packages/db/migrations/165_rbac_shadow_reconciliation.sql
- packages/db/migrations/166_rbac_shadow_sync_refresh.sql
- packages/db/migrations/167_rbac_shadow_lifecycle.sql
- packages/db/migrations/168_rbac_expiry_job_boundary.sql
- packages/db/migrations/169_rbac_scope_guards.sql
- packages/db/migrations/170_rbac_sync_lifecycle_compat.sql

## 5. Migration references

162, 164, 165, 166, 167, 168, 169, 170.

## 6. Test evidence (executed 2026-12-05)

- typecheck: PASS (exit 0)
- lint (max-warnings 0): PASS (exit 0)
- git diff --check: PASS (exit 0)
- content.test.ts: 7 PASS (includes shadow-only capability projection and scoped
  access-review evidence)
- authz unit files covering lifecycle: 16 + 12 tests PASS
  - authz-phase1a.test.ts (16)
  - authz.test.ts (12)
- responsibility-shadow-rls.test.ts: 2 PASS
- rbac-scope-containment.test.ts: 3 PASS

## 7. Known limitations

- Approvals are shadow records only and grant no authority.
- Concurrent approval/revocation races are covered by tests but not load-tested.
- staff_designations has no write or verification endpoint under Phase 1; designation
  records remain non-authoritative.
- Any future designation workflow needs a separately approved clinical credential mapping.
- No route guard or RLS policy reads the composition.

## 8. Outstanding questions

- Is an approver permission ceiling enforced by comparison against the approver's own
  legacy bundle sufficient, or must a separate approved ceiling policy exist before
  Phase 1 acceptance?
- Is a read-only access review with no enforcement path acceptable for Phase 1, given
  enforcement is deferred to Phase 6 behind explicit approval?
- Is deferring the designation write/verification workflow — with designations
  remaining non-authoritative — acceptable for Phase 1 exit?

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
END OF PRODUCT PACKAGE (pending reviewer response)
