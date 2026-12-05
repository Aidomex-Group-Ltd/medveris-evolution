# Medveris — Project-Owner Decision Papers (DEC-01–DEC-10)

**Status:** PREPARED FOR OWNER DECISION — no decision recorded; no approval claimed.
**Source of truth:** `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`, `ENHANCEMENTS.md` (Rev 11).
**Prepared by:** Engineering (evidence coordinator), 2026-12-05.
**Branch:** `feat/enhancements-implementation` @ `3396b12`.

> These papers present options, implications and recommendations. They do **not** record,
> imply or fabricate any owner decision, signature or approval date. Each decision requires
> the named owner to record an explicit choice before implementation proceeds.

---

## DEC-01 — Unit of authority: role bundles vs responsibility-based vs hybrid

- **Current status:** Pending.
- **Decision owner:** Product (with Security, Clinical).
- **Required reviewers:** Product, Security, Clinical.
- **Description:** Whether legacy role bundles remain authoritative, responsibility-based
  permission assignments become authoritative, or a hybrid bridge is used during migration.
- **Technical implications:** Determines whether `packages/authz` shadow composition ever
  becomes authoritative; affects `responsibility-shadow.ts`, `legacy-role-responsibilities.ts`.
- **Affected workflows:** Phase 1 authority model, Phases 2–6 consumption of authority.
- **Dependencies:** None.
- **Recommended option:** Hybrid bridge with a documented cutover point: legacy bundles
  remain the enforcement ceiling while shadow composition is reported and reconciled.
- **Risks/trade-offs:** Pure responsibility-based risks regression in clinical access;
  pure legacy retains over-broad bundles.
- **Decision needed:** Owner records which source is authoritative during and after migration,
  plus the cutover evidence required.

## DEC-02 — Assignment and scope model

- **Current status:** Pending (depends on DEC-01).
- **Decision owner:** Product (with Security, Clinical).
- **Required reviewers:** Product, Security, Clinical.
- **Description:** Membership-only vs temporary/exception `permission_grants` vs a bounded
  combination with department/unit and time bounds.
- **Technical implications:** Determines expiry, revocation and SoD semantics already
  implemented in migrations 167–170.
- **Affected workflows:** Scoped authorization in Phases 2–6.
- **Dependencies:** DEC-01.
- **Recommended option:** Bounded combination: membership as baseline, time-boxed grants
  for exceptions, with independent approval and audit.
- **Decision needed:** Owner records the approved assignment/scope model and SoD rules.

## DEC-03 — Department queue identity

- **Current status:** Selected 2026-12-04 (compatibility mapping, authoritative `department_id`);
  named Clinical/Operations/Security sign-off outstanding.
- **Decision owner:** Clinical, Operations, Security (separate track).
- **Required reviewers:** Clinical, Operations, Security.
- **Description:** Legacy routing enum vs authoritative `department_id` vs compatibility
  mapping between both.
- **Authoritative routing contract (already implemented, pending sign-off):**
  - `department_requests.department_id` is authoritative, tenant-scoped, validated against
    an enabled department in the same facility; `unit_id` optional and must belong.
  - `routing_code` remains the queue-facing compatibility mapping for legacy
    `/work-queues/:department` links.
  - `/work-queues/:department` keeps returning `items` plus matching `requests`.
  - Deprecation policy: routing code derived from and must agree with the department
    catalogue; removing/renaming requires migration backfill + compatibility-map update.
- **Technical implications:** Migration 171, `department-requests.ts`, `workflow.ts`, UI.
- **Affected workflows:** Phase 2 routing, queues, escalation.
- **Dependencies:** DEC-01/02 (for production migration).
- **Decision needed:** Named Clinical/Operations/Security sign-off + approved production
  department catalogue. Production routing migration/backfill/deployment remain blocked
  until recorded.

## DEC-04 — Patient workspace route and identity key

- **Current status:** Pending (depends on DEC-07/08).
- **Decision owner:** Product (with Clinical, Privacy).
- **Required reviewers:** Product, Clinical, Privacy.
- **Description:** `/patients/:publicId` vs another stable key vs compatibility route strategy;
  preserve encounter deep links.
- **Technical implications:** Canonical patient context, redirect matrix.
- **Affected workflows:** Phase 3 workspace, Phase 5 route migration.
- **Dependencies:** DEC-07, DEC-08.
- **Decision needed:** Owner records the canonical route key and deep-link preservation policy.

## DEC-05 — Care billing terms

- **Current status:** Pending.
- **Decision owner:** Finance (with Product, Legal).
- **Required reviewers:** Finance, Product, Legal.
- **Description:** Facility-care invoice terms/service periods and recurring-care agreements
  vs per-service billing vs another approved model; keep SaaS billing separate unless decided.
- **Technical implications:** Phase 4 finance schema and workflows.
- **Affected workflows:** Phase 4 billing, terms, reconciliation.
- **Dependencies:** None.
- **Decision needed:** Owner records the approved accounting model and lifecycle policy.

## DEC-06 — Primary navigation

- **Current status:** Pending (depends on DEC-04).
- **Decision owner:** Product (with UX, Clinical/Operations).
- **Required reviewers:** Product, UX, Clinical/Operations.
- **Description:** Six areas (Home, Patients, Care, Departments, Finance, Administration)
  vs retaining the current 14-section model vs another IA.
- **Technical implications:** Phase 5 navigation migration, composed workspaces, redirects.
- **Affected workflows:** Phase 5 UI consolidation.
- **Dependencies:** DEC-04.
- **Decision needed:** Owner records the approved information architecture and parity plan.

## DEC-07 — Patient identifier format and namespace

- **Current status:** DEFERRED — no option approved (must be preserved as deferred).
- **Decision owner:** Product Owner, Clinical Safety, Security/Privacy, MPI/Interop.
- **Required reviewers:** Product Owner, Clinical Safety, Security/Privacy, MPI/Interop.
- **Description:** Option A MVS facility-sequential (`MVS-{FACILITY_INITIALS}-{SEQUENCE}`),
  Option B platform-wide `MV-XXXX-XXXX`, Option C approved hybrid, or defer.
- **Technical implications:** Migration 161 implements Option A in the baseline; its presence
  is not authorization to retain/replace/extend/backfill. No new identifier schema, generator,
  backfill, alias migration or dependent identity feature may be added while deferred.
- **Affected workflows:** All new identifier-dependent Phase 3 work.
- **Dependencies:** DEC-08.
- **Decision needed:** Explicit owner decision (or continued deferral). Preserve deferred status
  unless the owner explicitly changes it.

## DEC-08 — Patient identity aliases

- **Current status:** Pending (depends on DEC-07).
- **Decision owner:** Product (with MPI/Interop, Privacy).
- **Required reviewers:** Product, MPI/Interop, Privacy.
- **Description:** Keep immutable `public_id` as resolvable legacy/system alias, replace it,
  or define another versioned alias policy.
- **Technical implications:** Alias resolution, merge policy, compatibility tests.
- **Affected workflows:** Phase 3 alias, route and merge work.
- **Dependencies:** DEC-07.
- **Decision needed:** Owner records the alias policy.

## DEC-09 — Customer/payer account scope

- **Current status:** Pending (depends on DEC-05).
- **Decision owner:** Finance (with Product, Legal).
- **Required reviewers:** Finance, Product, Legal.
- **Description:** Patient, corporate and insurer accounts vs patient-only vs another bounded
  account model.
- **Technical implications:** Phase 4 financial-account schema and workflows.
- **Affected workflows:** Phase 4 account scope, reconciliation.
- **Dependencies:** DEC-05.
- **Decision needed:** Owner records the approved account ownership/payer model.

## DEC-10 — Anonymous pharmacy sale policy

- **Current status:** Pending (depends on DEC-09).
- **Decision owner:** Finance (with Legal/Compliance, Clinical).
- **Required reviewers:** Finance, Legal/Compliance, Clinical.
- **Description:** Require canonical invoice for all sales vs permit a facility-policy exception
  with a traceable sale document vs another legally approved model.
- **Technical implications:** Phase 4 pharmacy POS billing policy.
- **Affected workflows:** Phase 4 pharmacy billing, receipts.
- **Dependencies:** DEC-09.
- **Decision needed:** Owner records the approved pharmacy sale policy and document/audit
  requirements.

---

## Summary table

| ID | Status | Owner | Blocks |
|---|---|---|---|
| DEC-01 | Pending | Product/Security/Clinical | Phase 1 authority-model changes, acceptance |
| DEC-02 | Pending (dep. DEC-01) | Product/Security/Clinical | Scoped authorization Phases 2–6 |
| DEC-03 | Selected 2026-12-04; sign-off pending | Clinical/Operations/Security | Production routing migration, backfill, deployment |
| DEC-04 | Pending (dep. DEC-07/08) | Product/Clinical/Privacy | Phase 3/5 patient workspace and routes |
| DEC-05 | Pending | Finance/Product/Legal | Phase 4 finance schema and workflows |
| DEC-06 | Pending (dep. DEC-04) | Product/UX/Clinical-Operations | Phase 5 navigation migration |
| DEC-07 | DEFERRED | Product Owner/Clinical Safety/Security-Privacy/MPI-Interop | New identifier schema/generator/backfill/alias |
| DEC-08 | Pending (dep. DEC-07) | Product/MPI-Interop/Privacy | Phase 3 alias, route, merge work |
| DEC-09 | Pending (dep. DEC-05) | Finance/Product/Legal | Phase 4 financial-account schema and workflows |
| DEC-10 | Pending (dep. DEC-09) | Finance/Legal-Compliance/Clinical | Phase 4 pharmacy POS billing policy |

**No decision above is recorded as approved.** Owners must record explicit choices.
EOF
