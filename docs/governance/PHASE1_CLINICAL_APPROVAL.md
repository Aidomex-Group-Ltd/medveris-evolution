# Phase 1 RBAC — Clinical Approval Package

**Document:** docs/governance/PHASE1_CLINICAL_APPROVAL.md
**Prepared by:** Engineering (evidence coordinator)
**Prepared date:** 2026-12-05
**Status:** PENDING REVIEWER RESPONSE — no approval recorded
**Implementation commit:** 92c05f49d07e65127ed2b9837dcfbda36d8d6c7d
**Branch:** feat/enhancements-implementation
**Evidence record:** docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md
**Decision register:** docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md

## 1. Review purpose

Independent Clinical review of the Phase 1 contextual permission composition rules and
the staff designation deferral. The reviewer confirms whether department-level
responsibility inheritance into units is clinically appropriate, whether unit-level
responsibilities require exact unit matching, whether contextual parity rules are
safe, and whether keeping staff designations non-authoritative is acceptable for
clinical operations.

## 2. Review scope (Clinical)

RBAC-REV-03, 07.

## 3. Requirements

1. Is department-level responsibility inheritance into units clinically appropriate?
2. Should unit-level responsibilities require exact unit matching?
3. Are the contextual parity rules safe?
4. Is keeping staff designations non-authoritative acceptable?
5. Is the Phase 1 responsibility model suitable for clinical operations?

## 4. Source files

- packages/authz/src/responsibility-shadow.ts
- apps/api/src/routes/me.ts
- packages/authz/src/responsibilities.ts
- packages/authz/src/legacy-role-responsibilities.ts
- packages/db/migrations/162_rbac_responsibility_shadow.sql
- packages/db/migrations/164_rbac_scoped_access_review.sql
- tests/unit/authz-contextual-parity.test.ts
- tests/unit/authz-responsibility-shadow-composition.test.ts

## 5. Migration references

162, 164.

## 6. Contextual parity matrix (RBAC-REV-03)

Fixture: legacy nurse role (authoritative baseline), membership scope department A,
one department-scoped manual responsibility, one unit-scoped manual responsibility,
one department-scoped deny grant.

- No context (global): legacy unscoped only; scoped responsibilities reported as
  context-excluded; identical to legacy bundle.
- Department A (own): legacy + department-scoped; department-scoped deny removes
  clinical.record.read_authorized; unit-scoped reported as excluded.
- Department A / unit A1 (own): legacy + department-scoped + unit-scoped; full
  in-context composition; nothing excluded.
- Department B (foreign): legacy unscoped only; scoped records excluded; no
  violation because they remain inside the membership scope.

Every in-scope difference is attributable to a named deny or a responsibility clipped
by the legacy permission ceiling. Records outside the actor's membership scope are
reported as scopeViolations and never applied in any context.

## 7. Test evidence (executed 2026-12-05)

- typecheck: PASS (exit 0)
- lint (max-warnings 0): PASS (exit 0)
- git diff --check: PASS (exit 0)
- authz-contextual-parity.test.ts: 3 PASS
- authz-responsibility-shadow-composition.test.ts: 8 PASS
- authz-responsibility-shadow.test.ts: 4 PASS
- authz-legacy-role-responsibilities.test.ts: 2 PASS
- authz-responsibility-catalog.test.ts: 2 PASS
- responsibility-shadow-rls.test.ts: 2 PASS
- rbac-scope-containment.test.ts: 3 PASS

## 8. Known limitations

- Department-scoped assignment applies to unit-level context inside that department
  (implemented answer: yes); unit-scoped records require the exact unit. Reviewer
  confirmation of this semantic is required.
- Only GET /me/capabilities passes a context; other projections use the unscoped
  default; no route guard reads the composition.
- staff_designations has no write/verification lifecycle under Phase 1; designation
  records cannot be used to infer clinical authority.
- Any future designation workflow requires a separately approved clinical credential
  mapping and its own security/clinical review.

## 9. Outstanding questions

- Should a department-scoped assignment also apply to unit-level context inside that
  department (implemented: yes), or must unit context require a unit-scoped record
  exactly?
- Is keeping staff designations non-authoritative acceptable for Phase 1 exit?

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
END OF CLINICAL PACKAGE (pending reviewer response)
