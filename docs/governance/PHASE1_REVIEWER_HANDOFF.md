# Phase 1 RBAC — Reviewer Handoff and Governance Milestone Report

**Document:** docs/governance/PHASE1_REVIEWER_HANDOFF.md
**Prepared by:** Engineering (evidence coordinator)
**Prepared date:** 2026-12-05
**Status:** HANDOFF PREPARED — Phase 1 NOT accepted; all reviewer gates PENDING
**Implementation commit to review:** `92c05f49d07e65127ed2b9837dcfbda36d8d6c7d`
**Governance package commit (local):** `6dd65bf34a5d006bb8a809a07926501aa068a7fc`
**Branch:** `feat/enhancements-implementation`
**Enforcement status:** DISABLED (shadow-only; no route authorization or RLS decision consumes shadow state)

> This document is a coordination and verification artifact. It does not record,
> imply, or fabricate any approval, reviewer identity, signature, or date. Every
> RBAC-REV gate remains PENDING until an independent reviewer records a written
> response using `docs/governance/PHASE1_REVIEWER_RESPONSE_TEMPLATE.md`.

---

## 1. Verified Git baseline (Step 1)

| Item | Value |
|---|---|
| Branch | `feat/enhancements-implementation` |
| HEAD (local) | `6dd65bf34a5d006bb8a809a07926501aa068a7fc` |
| Working tree | Clean (nothing to commit) |
| Governance commit `6dd65bf` present | Yes (local) |
| Reviewed implementation commit `92c05f4…` is an ancestor of HEAD | Yes |
| `origin/feat/enhancements-implementation` | `92c05f4…` (governance commit is local-only; not yet pushed) |
| Migrations present | 162–174 (161 preserved unchanged; 172 authoritative for scope containment) |
| Enforcement | Disabled (verified: shadow context loaded only for `GET /me/capabilities`; no `app.has_permission`/`app.in_scope` enforcement in routes) |

**Approval-package files present (all 11):**

- docs/governance/PHASE1_SECURITY_APPROVAL.md
- docs/governance/PHASE1_PRODUCT_APPROVAL.md
- docs/governance/PHASE1_CLINICAL_APPROVAL.md
- docs/governance/PHASE1_OPERATIONS_APPROVAL.md
- docs/governance/PHASE1_REVIEWER_RESPONSE_TEMPLATE.md
- docs/governance/PHASE1_APPROVAL_TRACKER.md
- docs/governance/reviewer-invitations/{security,product,clinical,operations}.md
- docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md (updated with reviewer-decision-tracking section)

---

## 2. Phase 1 approval-package audit (Step 2)

### 2.1 Nine RBAC-REV gates — reviewer responsibility, evidence, questions, blank decision fields

| Gate | Scope | Required reviewer (governance packages) | Source/migration/test evidence referenced | Reviewer questions explicit | Identity/decision blank | Outcome |
|---|---|---|---|---|---|---|
| RBAC-REV-01 | Catalog and legacy-role mapping | Security | responsibilities.ts, legacy-role-responsibilities.ts, responsibility-shadow.ts; migrations 162–163; catalog/legacy/matrix tests | Yes (catalog acceptability) | Yes | Pending |
| RBAC-REV-02 | Permission-bundle parity | Security | responsibility-shadow.ts, authz.ts (see note); migration 162; shadow/composition tests | Yes (role-level parity sufficiency) | Yes | Pending |
| RBAC-REV-03 | Contextual actor/resource parity | Security, Clinical | responsibility-shadow.ts, me.ts; migrations 162,164; contextual-parity, composition tests; matrix in acceptance review | Yes (department-vs-unit semantics) | Yes | Pending |
| RBAC-REV-04 | Lifecycle and separation of duties | Product (see note) | content.ts, jobs/rbac.ts, responsibilities.ts; migrations 167–170; content, phase1a, authz tests | Yes (approver ceiling sufficiency) | Yes | Pending |
| RBAC-REV-05 | Tenant and scope boundaries | Security | responsibility-shadow.ts, rls (see note), content.ts; migrations 162,169,172; RLS + scope-containment tests | Yes (RLS + scope guard sufficiency) | Yes | Pending |
| RBAC-REV-06 | Capability and access-review isolation | Security, Product | session.ts, me.ts, content.ts; migrations 164–166; content, composition, route-coverage tests | Yes (read-only access review acceptability) | Yes | Pending |
| RBAC-REV-07 | Designation scope disposition | Product, Clinical | migrations 162, responsibilities.ts, me.ts; catalog/contextual tests; recorded deferral | Yes (designation deferral acceptability) | Yes | Pending |
| RBAC-REV-08 | Migration, job and enforcement boundary | Security, Operations | jobs/rbac.ts, department-escalation.ts, dispatch.ts; migrations 162–174; RLS + scope-containment + escalation tests | Yes (local-synthetic evidence acceptability) | Yes | Pending |
| RBAC-REV-09 | Database enforcement of target-membership scope | Security | migration 172, content.ts, responsibilities.ts; rbac-scope-containment tests | Yes (trigger-level vs policy-level) | Yes | Pending |

**Tracker accuracy:** `docs/governance/PHASE1_APPROVAL_TRACKER.md` lists all four reviewers and all nine gates as Pending, with no response received and no findings. It reports test results (typecheck/lint/diff-check PASS; 134 authz unit tests; 2 RLS; 3 scope-containment; 7 content). Consistent with the packages. Acceptance status: "PENDING APPROVAL". Enforcement: "DISABLED". No gate is marked approved without documented independent evidence. **Confirmed.**

**No gate is marked approved. Confirmed** — every RBAC-REV row and the four-role sign-off table remain blank/Pending.

### 2.2 Audit findings (documentation accuracy)

1. **Stale source-path references in governance docs.** The packages cite three paths that do not exist in the tree:
   - `packages/authz/src/authz.ts` → actual: `packages/authz/src/index.ts` (plus `policy.ts`, `matrix.ts`, `contract.ts`).
   - `apps/api/src/authz.ts` → actual: `apps/api/src/auth/session.ts`, `apps/api/src/routes/me.ts`, `apps/api/src/routes/content.ts`.
   - `packages/db/src/rls.ts` → actual: RLS policies live in `packages/db/migrations/*.sql` (e.g. 162, 169, 172).

   Reviewers should use the actual paths above; the cited migration and test paths were spot-checked and exist. This is a documentation-alignment item, not an engineering defect.

2. **Reviewer-role variance between documents.** `docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md` lists broader required-reviewer sets (e.g. RBAC-REV-01: Product, Security, Clinical; RBAC-REV-04: Security, Clinical, Product) than the governance packages/tracker (Security for 01; Product for 04). The packages/tracker are the operative handoff assignment (Security/Product/Clinical/Operations). **Recommend reconciling the acceptance-review reviewer column to the package assignment before invitations are issued**, so no gate is reviewed by an unintended role or skipped by an intended one. No change made here (evidence preservation).

3. **Hosted CI evidence gap.** The only hosted run for this branch (at the implementation commit) failed on an E2E test (see §6). Local unit/integration evidence is complete; hosted green run is outstanding.

---

## 3. Reviewer handoff checklist (Step 3)

### 3.1 Security reviewer — required gates
RBAC-REV-01, 02, 03, 05, 06, 08, 09.
Package: `docs/governance/PHASE1_SECURITY_APPROVAL.md`.
Required decisions: catalogue acceptability; legacy permission ceiling preserved; contextual composition correctness; tenant/department boundary protection; RLS + lifecycle containment; shadow-state isolation; absence of route enforcement appropriate for Phase 1.

### 3.2 Product reviewer — required gates
RBAC-REV-04, 06, 07.
Package: `docs/governance/PHASE1_PRODUCT_APPROVAL.md`.
Required decisions: responsibility assignment lifecycle; separation of duties; approval ceilings; expiry/revocation; read-only access-review sufficiency; staff-designation deferral acceptability.

### 3.3 Clinical reviewer — required gates
RBAC-REV-03, 07.
Package: `docs/governance/PHASE1_CLINICAL_APPROVAL.md`.
Required decisions: department-level inheritance into units clinically appropriate; unit-level exact matching; contextual parity safety; designations non-authoritative acceptable; responsibility model suitable for clinical operations.

### 3.4 Operations reviewer — required gates
RBAC-REV-08.
Package: `docs/governance/PHASE1_OPERATIONS_APPROVAL.md`.
Required decisions: migration boundaries appropriate; job privileges sufficiently restricted; local synthetic evidence acceptable for Phase 1; additional operational verification required before staging.

### 3.5 Exact implementation commit to review
`92c05f49d07e65127ed2b9837dcfbda36d8d6c7d` on `feat/enhancements-implementation`.
The governance commit `6dd65bf` adds only documentation; the reviewed code/migrations/tests are at `92c05f4`.

### 3.6 Evidence and test results reviewers should inspect
- `docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md` (full evidence record, contextual-parity matrix, designation deferral).
- `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md` (DEC register).
- `ENHANCEMENTS.md` (roadmap/governance status).
- Baseline verification (re-run 2026-12-05): typecheck PASS; lint (max-warnings 0) PASS; git diff --check PASS.
- Targeted RBAC tests (local synthetic `medveris_test`): 9 authz unit files 134 tests PASS; responsibility-shadow-rls 2 PASS; rbac-scope-containment 3 PASS; content 7 PASS.
- Historical full suite: 136 test files / 1,162 tests passing on synthetic DB at `92c05f4` (recorded).

### 3.7 How reviewers record findings and request corrections
1. Complete `docs/governance/PHASE1_REVIEWER_RESPONSE_TEMPLATE.md` (name, organization, role, date, commit reviewed, scope, questions examined, findings, required changes, decision, conditions).
2. Decision: APPROVED / REJECTED / CHANGES REQUESTED.
3. For changes requested: list required corrective actions; engineering implements and re-runs verification; affected rows return to implementation; re-review required.

### 3.8 How final decisions will be recorded
- Transcribe the reviewer's name, role, date, scope, outcome and findings into the RBAC-REV rows and the four-role sign-off table in `docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md`.
- Update the corresponding governance package and `docs/governance/PHASE1_APPROVAL_TRACKER.md`.
- Only after all four independent sign-offs are recorded may Phase 1 be reported as accepted. No acceptance is recorded until then.

### 3.9 Independence requirement
The developer (evidence coordinator) prepared the evidence and tests; independent reviewers must make their own decisions. Approval does not authorize staging, production deployment, hosted migration, or Phase 6 enforcement. Reviewers must declare conflicts of interest.

---

## 4. DEC-03 audit (Step 4)

**Status:** Selected 2026-12-04 by user direction — compatibility mapping with authoritative `department_id` (Option C). Named Clinical/Operations/Security sign-off still pending.

**Authoritative routing contract (do not alter):**
- Authoritative key: `department_requests.department_id`, tenant-scoped, validated against an enabled department in the same facility; `unit_id` optional and must belong to that department.
- Compatibility key: `routing_code` (`nursing`, `maternity`, `laboratory`, `imaging`, `pharmacy`, `theatre`, `procedure`, `finance`, `records`, `other`) remains the queue-facing compatibility mapping for legacy `/work-queues/:department` links and routing without a department row.
- `/work-queues/:department` keeps returning `items` and additionally returns matching `requests`.
- Deprecation policy: routing code derived from and must agree with the department catalogue for new requests; removing/renaming a routing code requires a migration backfilling affected requests and updating the compatibility map. No request routed by enum alone when a department row exists.
- Queue contract: `GET /department-queues` and `GET /department-queues/:departmentId` are authoritative; legacy path is a compatibility surface.

**Evidence:** migration `171_department_requests.sql`; `apps/api/src/routes/department-requests.ts`; `apps/api/src/routes/workflow.ts`; `tests/integration/department-requests-api.test.ts` (cross-tenant isolation, wrong-department denial, compatibility queue); `tests/e2e/department-requests.spec.ts` (cross-department journey).

**Outstanding decisions needed to close DEC-03:**
1. Named Clinical sign-off.
2. Named Operations sign-off.
3. Named Security sign-off.
4. Approved department catalogue for the production facility set.

**What DEC-03 authorizes today:** the implemented engineering contract only — not a production routing migration, department backfill, or hosted deployment. Production routing migration remains blocked until sign-off is recorded.

---

## 5. Governance decision register — DEC-01 through DEC-10 (Step 5)

| ID | Status | Required approver(s) | Required decision | Implementation dependency blocked while pending |
|---|---|---|---|---|
| DEC-01 | Pending | Product, Security, Clinical | Authority model: legacy bundles vs responsibility-based vs hybrid bridge | Further Phase 1 authority-model changes and formal acceptance; Phases 2–6 consume outcome |
| DEC-02 | Pending (depends DEC-01) | Product, Security, Clinical | Assignment/scope model: membership-only vs temporary grants vs bounded combination | Scoped authorization in Phases 2–6 |
| DEC-03 | Selected 2026-12-04; sign-off pending | Clinical, Operations, Security | Department routing: compatibility mapping (selected) | Production routing migration, department backfill, hosted deployment |
| DEC-04 | Pending (depends DEC-07/08) | Product, Clinical, Privacy | Patient workspace route/key | Phase 3 workspace and Phase 5 route migration |
| DEC-05 | Pending | Finance, Product, Legal | Care billing terms | Phase 4 finance schema and workflows |
| DEC-06 | Pending (depends DEC-04) | Product, UX, Clinical/Operations | Primary navigation (six areas vs 14 sections) | Phase 5 consolidation |
| DEC-07 | Deferred — no option approved | Product Owner, Clinical Safety, Security/Privacy, MPI/Interop | Patient identifier format/namespace | All new identifier schema/generator/backfill/alias migration and identifier-dependent Phase 3 work; migration 161 untouched |
| DEC-08 | Pending (depends DEC-07) | Product, MPI/Interop, Privacy | Alias policy | Phase 3 alias, route and merge work |
| DEC-09 | Pending (depends DEC-05) | Finance, Product, Legal | Financial account scope | Phase 4 financial-account schema and workflows |
| DEC-10 | Pending (depends DEC-09) | Finance, Legal/Compliance, Clinical | Anonymous pharmacy sale policy | Phase 4 pharmacy POS billing policy |

**Preservation of DEC-07 deferred status:** confirmed. Migration 161 implements MVS facility-sequential identifiers and remains unmodified; no identifier schema/generator/backfill/alias migration may be added while deferred. No decision owner has been invented; all owners are as recorded in the decision log.

---

## 6. Hosted CI readiness (Step 6)

### 6.1 Workflows that run for `feat/enhancements-implementation`
- `.github/workflows/ci.yml` — triggers on `push` and `pull_request` (all branches). Two jobs:
  - **verify** (mandatory for a green run): postgres:14 service; `npm ci`; `npm run audit:runtime`; `npm run db:setup`; `npm run db:migrate`; `npm run db:seed`; `npm run lint`; `npm run typecheck`; `npm test`; `npm run smoke:workers`; Playwright Chromium install; `npm run test:e2e`; `npm run build`; artifact upload.
  - **secrets** (Secret scan): gitleaks full-history scan.
- `.github/workflows/deploy-staging.yml` and `.github/workflows/deploy-production.yml` are separate deployment workflows (staging branch / production with manual approval). **Not triggered by this task; out of scope.**

### 6.2 Mandatory jobs / included-excluded suites
- The `verify` job runs the full configured suite (unit + integration + E2E) plus build. No suite is excluded by configuration; Playwright discovery covers 49 tests in 12 files (per recorded evidence).
- No branch protection is configured on `master`, `staging`, or `feat/enhancements-implementation` (GitHub reports "Branch not protected"). Therefore no required checks are enforced by branch protection; CI runs automatically on push.

### 6.3 Latest hosted run for this branch
- Run `47293004010` (CI) at commit `92c05f4` (the reviewed implementation commit), triggered ~2026-12-04, ~20h before this report.
- Result: **verify FAILED** at step "Run npm run test:e2e" (exit code 1); all prior steps (lint, typecheck, `npm test`, smoke:workers) passed; secret scan passed.
- Failing test: `tests/e2e/departments.spec.ts:40` — "laboratory and radiology accounts reach diagnostics" — timeout waiting for `getByRole('button', { name: 'Open navigation' })` (`tests/e2e/nav.ts:12`). This is a UI-navigation/E2E issue, not an RBAC governance issue. It is recorded as an outstanding verification gap, not a Phase 1 evidence failure.
- The governance commit `6dd65bf` has **no** hosted CI run: `origin/feat/enhancements-implementation` is at `92c05f4`; the governance commit is local-only.

### 6.4 Exact authorized action needed to run hosted CI
An authorized maintainer must push `feat/enhancements-implementation` (including `6dd65bf`) to `origin` or open a pull request against `master`/`staging`. That push/PR triggers `.github/workflows/ci.yml` (both `verify` and `secrets` jobs). No push, deploy, or GitHub-settings change is performed by this task. Deployment workflows remain separate and require their own authorization.

---

## 7. Safety boundaries preserved (Step 7)

Confirmed NOT performed and NOT authorized by this task:
- RBAC shadow enforcement: NOT enabled.
- Shadow-based route authorization: NOT introduced.
- RLS policies consuming shadow state: NOT converted.
- Clinical privileges via shadow responsibilities: NOT granted.
- staff_designations as authoritative credentials: NOT treated (remains non-authoritative; workflow deferred).
- Migrations applied to staging/production: NOT performed (local synthetic `medveris_test` only).
- Cloudflare deployment: NOT performed.
- Merge into master: NOT performed.
- Git history rewrite: NOT performed.
- Fabricated approvals: NONE.
- Pending reviewer gates marked approved: NONE.

Phase 6 enforcement remains a separate implementation and approval activity.

---

## 8. Final handoff report (Step 8)

1. **Verified Git baseline.** Branch `feat/enhancements-implementation`; HEAD `6dd65bf` (local); working tree clean; implementation commit `92c05f4` is an ancestor; governance commit present locally; origin at `92c05f4`. Migrations 162–174 present; 161 preserved.

2. **Phase 1 approval-package completeness.** All 11 governance files present. Four reviewer packages (Security/Product/Clinical/Operations), response template, tracker, four invitations, acceptance-review update. Status PENDING REVIEWER RESPONSE. No approval recorded.

3. **Status of all nine RBAC-REV gates.** RBAC-REV-01..09 all Pending, with identifiable reviewer responsibility, referenced source/migration/test evidence, explicit reviewer questions, and blank identity/decision fields. Tracker accurate. No gate approved.

4. **Four independent reviewer responsibilities.** Security (01,02,03,05,06,08,09); Product (04,06,07); Clinical (03,07); Operations (08). Independence requirement stated; reviewers must declare conflicts.

5. **Outstanding DEC-03 approvals.** Selected 2026-12-04 (compatibility mapping, authoritative `department_id`); named Clinical/Operations/Security sign-off and an approved production department catalogue still required. Production routing migration/backfill/deployment not authorized.

6. **DEC-01–DEC-10 decision status.** DEC-03 selected (sign-off pending); DEC-07 deferred (no option approved, migration 161 untouched); DEC-01,02,04,05,06,08,09,10 pending. Owners and blocked implementation work recorded; no decisions invented.

7. **Hosted CI readiness and missing verification.** CI workflow runs `verify` + `secrets` on push/PR; no branch protection configured. Latest run (at `92c05f4`) failed on `tests/e2e/departments.spec.ts` (UI navigation timeout); lint/typecheck/unit/integration passed. Governance commit has no hosted run. Authorized action to run CI: push branch / open PR (not performed here).

8. **Exact human actions required next.**
   - Issue the four reviewer invitations (drafts in `docs/governance/reviewer-invitations/`) to independent Security/Product/Clinical/Operations reviewers.
   - Reconcile the acceptance-review reviewer column to the governance-package assignment (finding 2.2) and the three stale source paths (finding 2.2 item 1) before invitations are sent.
   - Reviewers inspect evidence at commit `92c05f4` and return completed response templates.
   - Obtain named Clinical/Operations/Security sign-off and an approved production department catalogue to close DEC-03.
   - Route DEC-01–DEC-10 to their named owners for recorded decisions.
   - An authorized maintainer pushes the branch / opens a PR to obtain a hosted CI run and resolve the E2E navigation failure.

9. **Exact developer actions required after reviewer responses.**
   - Transcribe reviewer name/role/date/scope/outcome/findings into RBAC-REV rows and the sign-off table in `docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md`, the governance packages, and the tracker.
   - For CHANGES REQUESTED: implement corrections, re-run typecheck/lint/tests, and return affected gates to review.
   - Update `ENHANCEMENTS.md` phase status only after recorded sign-offs.
   - Do not enable enforcement, apply hosted migrations, deploy, or merge without separate authorization.

10. **Explicit confirmation that enforcement remains disabled.** Confirmed. Shadow state is observational; `auth.shadowAuthorization` is loaded only for `GET /me/capabilities`; no route guard or RLS policy reads the composition; no RBAC enforcement flag exists. Phase 6 enforcement remains a separate implementation and approval activity.

---

## Completion status

This handoff is complete: Medveris has a verified, accurate, and actionable handoff for independent Phase 1 review, DEC-03 approval, outstanding governance decisions, and hosted CI. **Phase 1 is NOT accepted** — no independent approvals have been received or recorded. All reviewer gates remain PENDING.

---

END OF HANDOFF REPORT
