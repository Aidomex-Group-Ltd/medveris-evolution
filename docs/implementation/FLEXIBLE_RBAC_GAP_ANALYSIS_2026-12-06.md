# Flexible RBAC & departmental workflows: pre-implementation gap analysis

- **Date:** 2026-12-06
- **Spec:** Consolidated Technical Working Document (flexible RBAC, departmental workflows, patient services, billing, UX)
- **Baseline inspected:** `origin/master` @ `509934d` (contains all of `origin/staging` @ `f82bed5` plus 10 commits)
- **Status:** documentation only; no code, schema, configuration or deployment change

## 1. Headline finding

Most of this specification is **already the subject of the active enhancement programme** in `ENHANCEMENTS.md` (rev. 12). That programme is implemented through Phases 1–6 on `origin/master` behind switches that default off. Building it again on a new branch would create the parallel implementations the spec forbids (§11: "Do not create parallel data stores or duplicate resources").

The new branch should therefore **extend the existing programme**: fix the verified defects, add the genuinely new scope (flexible durations) and close the remaining phase gaps. It should not start a second RBAC model.

## 2. Branch and release-safety findings

| Item | Finding | Consequence |
|---|---|---|
| `feat/flexible-rbac-departmental-workflows` | Exists locally only (not on `origin`). It is cut from `a9d1634`, which is **120 commits behind `origin/master`** and predates Phases 1–6, migrations 161–177 and the MVS identifier. It carries only two `ENHANCEMENTS.md` spec commits, superseded by rev. 12 on master. | Not a usable baseline. Recreate the branch from `origin/master`. |
| `.worktree/enhancements` | Has the branch checked out with **uncommitted** drafts: `161_flexible_rbac.sql`, `162_departmental_requests.sql`, `163_patient_number_and_aliases.sql`, authz `composition.ts`/`responsibilities.ts`. | These collide with the real migrations 161–163. ENHANCEMENTS.md §O already says "do not copy the conflicting draft." Preserve them; don't apply them. |
| `origin/main` | Diverged (9 unique commits: hospital price-list loader). Merge base with master is old. | Not the production line. Needs owner clarification, but this work doesn't depend on it. |
| Local `staging` | 26 commits behind `origin/staging`. | Local checkout is stale; `git pull` is needed before any staging work. |
| CI deploy triggers | `deploy-production.yml` is `workflow_dispatch` only. `deploy-staging.yml` runs on push to `staging` only. `ci.yml` runs verification on all pushes and PRs. | Pushing the feature branch **cannot** deploy anywhere. §12's protection requirement is met by the existing workflows. |
| Production approval gate | The release record notes no required reviewer on the `production` environment and `can_admins_bypass=true`. | This is an existing open follow-up, not introduced here, but it weakens "explicit approval before release". |

## 3. Spec section → existing implementation

| Spec § | Requirement | Existing on `origin/master` | Gap |
|---|---|---|---|
| 2 | Designation / responsibilities / granular permissions; multiple, temporary, revocable, audited | Phase 1: responsibility and grant lifecycle, scope, expiry sweep, `/me` capabilities, access review, DB scope containment (shadow mode) | `staff_designations` has **no write or verification workflow** (user-deferred 2026-12-03). Admin UI for assigning responsibilities needs to be checked. Phase 1 independent sign-off pending. |
| 3 | Owner has full admin authority, not clinical authority | `facility_admin` plus migration 166 owner role; the authz matrix separates clinical permissions | Verify the owner→responsibility mapping covers reception and finance actions. Clinical actions must still need a designation, which is blocked by the deferred designation workflow above. |
| 4–5 | Non-clinician service initiation; configurable categories; departmental queues and lifecycles | Phase 2: departmental requests, standalone requests (no fabricated encounter), queues and UI, escalation sweep, DEC-03 routing (`department_id`) | The consultation, radiology, lab and pharmacy lifecycles listed in the spec need mapping to the implemented transitions. The finance "departmental clearance" state is not confirmed. |
| 6 | Departmental staff can't find reception-registered patients | Phase 3: `/patients/discover` (purpose-bound, role-aware, audited) and patient workspace | **Root cause verified (bug):** the shared `PatientPicker` (used by Diagnostics, Pharmacy, Finance, Theatre, Wards and 9 more pages) calls `GET /patients/recent`. That route requires `FRONT_DESK_ROLES` (`receptionist, nurse, midwife, clinician, specialist_clinician, facility_admin`), so **radiographer, lab, pharmacist and finance roles get 403**. Even when allowed, it returns only the last 25 linked patients, with no search. The fix is to make the picker a typeahead over `/patients/discover`. No new patient records and no MPI change are needed. |
| 7 | "Encounter (optional)" blocks invoice creation | `POST /invoices` treats the encounter as optional and validates patient/facility ownership. Contracts are optional. | **Root cause verified (bug):** `EncounterPicker` hardcodes `required` on its `<Select>`, so the browser refuses submit when the field is empty. It also sources from `/encounters/worklist`, which lists only arrived, triaged or in-progress encounters, so **completed encounters (the normal ones to bill) never appear**. Fix: an optional prop, plus a patient-scoped encounter list that includes completed encounters. Linking invoices to service requests is partly covered by Phase 4 `source_kind`. |
| 7 | Pay-before-service policy; partial payments | Phase 4 `facility_billing_settings`, terms, partial payments (behind `FEATURE_UNIVERSAL_BILLING`) | Confirm a pay-before-service gate exists on departmental request acceptance. |
| 8 | Arbitrary N × day/week/month/year durations | Subscriptions: fixed enum `daily/weekly/monthly/quarterly/annually`, **no quantity** (migrations 039, 156); price per interval in `subscription_plan_local_prices`. Care agreements: `weekly/monthly/quarterly` (175). | **New scope.** Needs `interval_unit` + `interval_count` (backward-compatible: the existing enum maps to unit×count), calendar-aware period arithmetic, and the pricing basis recorded on the payment. **A pricing rule decision is needed** (§5). |
| 9 | Unified dashboard, consolidated workspace, role-aware nav, mobile | Phase 5 step 1: six-area navigation behind `FEATURE_SIX_AREA_NAVIGATION`; Phase 3 patient workspace | Phase 5 step 2 (retire the 14 legacy sections, mobile tabs) is not started. Accessibility and responsive checks (ENH-013) are not started. |
| 10 | Backend enforcement, audit, break-glass, support access | Phase 6 canonical decision point with 100% route-to-matrix coverage, `AUTHZ_ENFORCEMENT=off` in prod and `shadow` in staging; hash-chained audit; platform-operator RBAC (command centre) | Shadow soak and promotion pending. RLS helper functions deferred. |
| 11 | FHIR / DICOM / devices compatibility | FHIR R4 facade, DICOMweb/PACS surfaces, devices flag | No conflict found. Departmental requests must keep mapping to `ServiceRequest`. |

## 4. Governance constraints already on record

- DEC-01–06 and DEC-08–10 were approved by the owner on 2026-12-05. **DEC-07 (patient identifier format) is deferred.** Nothing in this spec needs an identifier change, and it must not introduce one.
- Phase 1 enforcement stays off until independent Security, Product and Clinical sign-off is recorded. This spec's §10 ("enforced by the backend") **conflicts with that recorded gate** if read as "turn enforcement on in this release". Recommendation: deliver shadow parity evidence on this branch and leave enforcement as a separate owner-authorized switch.
- DEC-05 keeps SaaS subscription billing separate from care billing. §8 should be treated as subscription billing unless the owner says otherwise.

## 5. Decisions needed before implementation

1. **Baseline:** recreate the branch from `origin/master` @ `509934d`. The old tip and the worktree drafts are preserved, not deleted.
2. **§8 pricing rule** for N × unit durations. Options:
   - (a) Configured price per unit × N (one daily, weekly, monthly or annual rate per plan).
   - (b) Price per unit × N with volume tiers or discounts.
   - (c) Derive from the nearest configured interval, then prorate by days.
   Also needed: rounding (UGX rounding is already configurable in 156), and whether the existing `quarterly` maps to 3 × month.
3. **§8 scope:** subscription billing only, or care-billing agreements too.
4. **§10 enforcement:** confirm enforcement stays off and shadow evidence is the deliverable.

## 6. Proposed delivery order on the new branch

1. Fix `EncounterPicker` (optional mode, patient-scoped list including completed encounters), with UI and API tests.
2. Fix `PatientPicker` (typeahead over `/patients/discover` with role purpose), with role-matrix tests covering radiographer, lab, pharmacist and finance.
3. Owner capability audit: test owner reception and finance actions, and confirm no clinical authority without a designation.
4. Flexible durations: backward-compatible migration (next free number after 177), a pure period/price calculator with property tests (month-end, leap year, DST-free UTC dates), checkout summary UI, and payment records storing unit, count and basis.
5. Map the spec's lifecycles to Phase 2 transitions; add any missing states, such as the finance clearance and pay-before-service gate.
6. Phase 5 step 2 and responsive/accessibility checks (ENH-012/013).
7. Release report and outstanding-issues list, then staging and UAT only under separate authorization.

## 7. Owner decisions recorded 2026-12-06

1. Baseline: branch recreated from `origin/master` @ `509934d`. The old tip is kept as tag `backup/flexible-rbac-pre-20261206`. The uncommitted drafts remain untouched in `.worktree/enhancements` (now on a detached HEAD).
2. §8 pricing rule: **configured unit rate × N**, then the existing currency rounding. `quarterly` maps to 3 × month.
3. §8 scope: **facility subscriptions only**. Care-billing agreements are unchanged (DEC-05).
4. §10: enforcement remains governed by the recorded Phase 1/6 gates. No switch is turned on by this branch.
