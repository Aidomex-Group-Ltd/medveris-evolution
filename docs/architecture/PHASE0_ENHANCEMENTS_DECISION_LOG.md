# Phase 0 — Enhancement decision register

**Specification:** [`ENHANCEMENTS.md`](../../ENHANCEMENTS.md)
**Status date:** 2026-12-05
**Current status:** DEC-01–DEC-06 and DEC-08–DEC-10 are **approved by the project owner** on 2026-12-05 (engineering recommendations accepted; see *Owner decision record 2026-12-05*). DEC-07 remains **deferred**. Independent per-discipline sign-offs named in each brief are not separately evidenced.
**Scope:** The owner decision authorizes implementation of the dependent phases on the implementation branch and a pull request. It does not authorize hosted migrations/backfills, staging, production, deployment, release, or merge.

## Owner decision record 2026-12-05

The project owner (repository account `Aidomex-Group-Ltd`) instructed in an interactive Claude Code session on 2026-12-05 to *approve the engineering recommendations*, keep DEC-07 *deferred*, and ship as a *pull request only*. This record supersedes the pending status below for the listed decisions.

| ID | Approved option | Approved by | Date | Evidence reference |
|---|---|---|---|---|
| DEC-01 | C — hybrid bridge; legacy role bundles authoritative until a recorded cut-over | Project owner | 2026-12-05 | Owner session instruction; this record |
| DEC-02 | C — bounded combination: membership standing authority plus scoped, time-bound grants | Project owner | 2026-12-05 | Owner session instruction; this record |
| DEC-03 | C — authoritative `department_id`, `routing_code` compatibility metadata | Project owner | 2026-12-05 | Confirms the 2026-12-04 selection |
| DEC-04 | C — compatibility route strategy on the existing `public_id`; legacy patient and encounter links keep working and redirect | Project owner | 2026-12-05 | Owner session instruction; this record |
| DEC-05 | A — facility-care invoice terms and service periods; SaaS subscriptions stay separate | Project owner | 2026-12-05 | Owner session instruction; this record |
| DEC-06 | A — six areas, delivered in two steps (composed areas and redirects first, section retirement later) | Project owner | 2026-12-05 | Owner session instruction; this record |
| DEC-07 | **Deferred** — no identifier option approved; migration 161 is preserved unchanged | Project owner | 2026-12-05 | Owner session instruction; this record |
| DEC-08 | A — immutable `public_id` remains a resolvable legacy/system alias (no alias migration) | Project owner | 2026-12-05 | Owner session instruction; this record |
| DEC-09 | B — patient-only financial accounts, with a recorded extension path for corporate/insurer payers | Project owner | 2026-12-05 | Owner session instruction; this record |
| DEC-10 | A — a canonical invoice for every pharmacy sale | Project owner | 2026-12-05 | Owner session instruction; this record |

Consequences:

- Phase 3 work proceeds only where it needs no new identifier: workspace, discovery, visibility and merge redirects are keyed on the existing `public_id` and UUID. No identifier schema, generator, backfill or alias table is added.
- New behaviour reaches users only behind feature flags that default off (Phase 7 rule).
- Responsibility-based enforcement stays off by default (DEC-01 C: legacy remains authoritative until a recorded cut-over).

## Status reconciliation

The latest explicit user response selected **pending** for DEC-01–DEC-10 and **defer** for DEC-07. It supersedes the earlier version of this log, which stated that choices were approved per user direction and named Tom Developer as a delegated approver based on earlier user-reported delegation. That earlier statement is retained here only as a historical claim; it is not current approval evidence. No owner decision artifact is currently recorded, and the delegation claim is unverified.

The user's earlier preference for the MVS format is a proposed product preference, not authorization to retain or extend the existing architecture. Migration `161_patient_identification.sql` already implements MVS behavior on the current baseline. Its existence and local synthetic-database test evidence do not resolve DEC-07.

## Current decision register

The table below is the pre-2026-12-05 register and is retained for its option analysis; the owner decision record above is the current status.

| ID | Exact decision and available options | Existing implementation affected | Consequences and implementation block | Required approver(s) | Required evidence | Dependencies | Current status |
|---|---|---|---|---|---|---|---|
| DEC-01 | Choose the authority model: retain legacy role bundles as authoritative; transition to responsibility-based permission assignments; or use a defined hybrid bridge and sunset plan. | Existing 47-role permission bundles; shadow responsibility catalog, mapping and composition in migrations 162–170 and RBAC implementation commits. | Determines source of truth, permission partitioning and parity. Blocks further Phase 1 authority-model changes and formal acceptance; does not retroactively invalidate committed shadow-only work. | Product, Security, Clinical | Named owner decision; reviewed catalog, role mapping, compatibility exceptions and permission parity evidence. | None | Pending |
| DEC-02 | Choose responsibility assignment and scope: membership-only; temporary/exception `permission_grants`; or an explicitly bounded combination with tenant, department/unit and time scopes. | Existing memberships and role grants; shadow assignment/grant tables and lifecycle APIs in migrations 162–170. | Determines posting authority, separation of duties and how scopes compose. Blocks further Phase 1 authority-model changes and acceptance. | Product, Security, Clinical | Named owner decision; lifecycle, scope, expiry and negative authorization evidence. | DEC-01 | Pending |
| DEC-03 | Choose department routing: legacy routing enum; authoritative `department_id`; or a compatibility mapping between both with an explicit deprecation policy. | Existing `care_recommendations.target_department`; migration 171 request model with routing code and tenant-scoped department/unit references. | Determines canonical queue routing and migration compatibility. | Clinical, Operations, Security | Approved department catalog and routing contract; compatibility and tenant-isolation tests. | DEC-01/02 | **Selected 2026-12-04: compatibility mapping with authoritative `department_id`** — named Clinical/Operations/Security sign-off pending |
| DEC-04 | Choose patient workspace route/key: `/patients/:publicId`; another stable key; or a compatibility strategy with redirects and preserved encounter deep links. | Existing patient routes, legacy `public_id`, MVS patient-number display and FHIR mapping. | Affects route stability, alias resolution and merge redirects. Blocks Phase 3 workspace and Phase 5 route migration. | Product, Clinical, Privacy | Named route/identity decision; route, deep-link and merge compatibility tests. | DEC-07/08 | Pending |
| DEC-05 | Choose care billing terms: facility-care invoice terms/service periods and recurring-care agreements; per-service billing; or another approved model. Keep SaaS subscriptions separate unless explicitly decided otherwise. | Existing invoices, payments, refunds, claims, registration billing and separate SaaS subscription services. | Determines invoice lifecycle, service agreements, receivables and accounting behavior. Blocks Phase 4 schema and workflows. | Finance, Product, Legal | Approved accounting examples, terms, service-period and agreement lifecycle policy. | None | Pending |
| DEC-06 | Choose primary navigation: six areas (Home, Patients, Care, Departments, Finance, Administration); retain the current 14-section model; or another approved information architecture. | Current 14 desktop sections, 5 mobile tabs, routes and role/module filtering. | Determines navigation migration, home/workspace composition and redirects. Blocks Phase 5 consolidation. | Product, UX, Clinical/Operations | Approved information architecture, route inventory, parity and accessibility plan. | DEC-04 | Pending |
| DEC-07 | Choose the patient identifier and namespace: Option A MVS facility-sequential; Option B platform-wide MV; Option C an approved hybrid; or defer pending evidence. | Migration 161 already implements MVS-style tenant sequence allocation, prefix protection, backfill, duplicate prevention, UI display and FHIR identifier mapping; legacy UUID and `public_id` also exist. | Controls identifier privacy, allocation, interoperability and migration compatibility. Blocks any new identifier schema/generator, backfill, alias migration, replacement, and identifier-dependent Phase 3 feature. Do not modify migration 161 or perform backfill while unresolved. | Product Owner, Clinical Safety, Security/Privacy, MPI/Interop | Explicit recorded owner decision plus privacy, migration, compatibility, usability and interoperability assessment. | DEC-08 | Deferred; no option approved |
| DEC-08 | Choose alias policy: keep immutable `patients.public_id` as a resolvable legacy/system alias; replace it; or adopt another versioned alias policy. | Existing UUID/public ID lookup, FHIR identifier exposure, merge behavior and migration 161. | Determines old-card/link resolution, FHIR compatibility and patient merge redirects. Blocks Phase 3 alias, route and merge work. | Product, MPI/Interop, Privacy | Named alias policy; resolution, collision, FHIR and merge tests. | DEC-07 | Pending |
| DEC-09 | Choose financial account scope: patient, corporate and insurer accounts; patient-only accounts; or another explicitly bounded customer/payer model. | Existing invoices, claims, payments and mobile-money handling; no canonical cross-payer account model is established. | Determines account ownership, payer liability and reconciliation. Blocks Phase 4 financial-account schema and workflows. | Finance, Product, Legal | Approved account ownership and payer rules; reconciled accounting examples. | DEC-05 | Pending |
| DEC-10 | Choose anonymous pharmacy sale policy: require a canonical invoice for every sale; permit a facility-policy exception with a traceable sale document; or adopt another legally approved model. | Existing pharmacy POS sales and current invoice/payment foundations. | Determines patient attribution, receipt obligations, audit records and POS integration. Blocks Phase 4 pharmacy billing policy and related workflow. | Finance, Legal/Compliance, Clinical | Approved facility policy, sale-document, receipt and audit requirements; test cases. | DEC-09 | Pending |

### DEC-07 options

#### Option A — `MVS-{FACILITY_INITIALS}-{SEQUENCE}`

Examples: `MVS-FMC-001`, `MVS-FMC-002`, `MVS-KMC-001`.

- Facility-specific sequential numbering.
- The first registering facility determines the permanent visible identifier.
- Sequence begins at `001` independently for each tenant.
- The patient retains the original identifier when visiting another facility.
- This is the current migration 161 behavior, not an approved product choice.

#### Option B — `MV-XXXX-XXXX`

- Platform-wide identifier.
- Random or collision-resistant allocation.
- Does not reveal the registering facility.
- Independent of tenant numbering.
- Would require an explicitly designed migration and compatibility strategy; it is not implemented by migration 161.

#### Option C — Hybrid

A hybrid may combine a human-friendly public identifier with an internal or facility namespace only if stakeholders explicitly approve a single canonical architecture, resolution rules and migration strategy. It must not create two competing public standards.

#### Migration 161 governance

Migration 161 is part of the current code baseline and implements Option A behavior, including allocation/backfill logic. Do not modify it, add another identifier schema or generator, run a backfill, create an alias migration, or implement dependent identity features while DEC-07 remains deferred. If stakeholders choose to retain or replace MVS, first record the choice and assess existing identifiers, references, FHIR mapping, merge behavior, uniqueness and rollback implications. Any hosted migration/backfill requires separate environment authorization.

## DEC-03 — Department routing authority

**Selected by user direction recorded 2026-12-04.** The selection is the option already exercised
by the Phase 2 implementation, so no schema rework is implied:

- **Authoritative routing key:** `department_requests.department_id`, tenant-scoped and validated
  against an enabled department in the same facility; `unit_id` is optional and must belong to that
  department.
- **Compatibility key:** `routing_code` (`nursing`, `maternity`, `laboratory`, `imaging`,
  `pharmacy`, `theatre`, `procedure`, `finance`, `records`, `other`) remains the queue-facing
  compatibility mapping for legacy `/work-queues/:department` links and for routing that has no
  department row yet. `/work-queues/:department` keeps returning its existing `items` and
  additionally returns the matching `requests`.
- **Deprecation policy:** the routing code is derived from, and must agree with, the department
  catalogue for new requests; removing or renaming a routing code requires a migration that
  backfills affected requests and updates the compatibility map. No request is routed by enum
  alone when a department row exists.
- **Queue contract:** `GET /department-queues` and `GET /department-queues/:departmentId` are the
  authoritative queues; the legacy path is a compatibility surface, not a second source of truth.

**Evidence:** migration `171_department_requests.sql`; `apps/api/src/routes/department-requests.ts`;
`apps/api/src/routes/workflow.ts`; `tests/integration/department-requests-api.test.ts`
(cross-tenant isolation, wrong-department denial, compatibility queue) and
`tests/e2e/department-requests.spec.ts` (cross-department journey).

**Still required:** the named Clinical, Operations and Security sign-off with an approved department
catalogue for the production facility set. Until it is recorded, this selection authorizes the
implemented engineering contract only — not a production routing migration, department backfill or
hosted deployment.

## Phase 1 disposition — designation workflow deferral

The `staff_designations` manual/credential-synchronized write and verification workflow is
**accepted as deferred for Phase 1 scope** by user direction recorded 2026-12-04, completing the
2026-12-03 deferral. Designation rows remain non-authoritative, no write or verification endpoint is
added, and any future workflow needs a separately approved clinical credential mapping. The review
row RBAC-REV-07 and the conditions of acceptance are recorded in
[`docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md`](../security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md#designation-deferral-acceptance-rbac-rev-07).
Named clinical sign-off of the disposition is still outstanding.

## Supplemental audit follow-ups

These are questions from `docs/architecture/medveris-platform-enhancement-audit.md`, not new DEC approvals. The audit's production incident timestamp is 2026-11-07; its report date is not stated. Audit findings are historical until verified. Current-code references below establish repository surfaces only, not hosted behavior, external provider readiness, or stakeholder acceptance. No production/staging checks or live transactions were performed.

| ID | Audit-reported question | Current repository evidence | Current status and safe next step |
|---|---|---|---|
| AUD-01 | Production database authentication failure and authorized credential-recovery procedure. | The audit reports a Neon authentication failure after a compute restart. This repository inspection did not contact or query production. | Historical/unverified; production operation remains out of scope. An authorized operator must verify current status and use the approved recovery procedure. |
| AUD-02 | Whether the organization `owner` role has excessive facility-wide authority. | `packages/authz/src/index.ts` maps `owner` to `facility_admin`; the existing role bundle remains authoritative while Phase 1 is shadow-only. | Review with DEC-01/02 owners and the independent Phase 1 reviewers. Do not alter the legacy implication or enable enforcement without approval. |
| AUD-03 | LivePay API access, endpoint behavior and credential readiness. | LivePay adapter, integration registry and integration tests exist in the current branch. No provider credential or external endpoint was checked. | Repository support exists; operational readiness remains unverified. Use mocks or an explicitly verified non-transactional test method; no live charge or credential change. |
| AUD-04 | Whether and when Yo! Payments should be enabled as fallback. | Yo! adapter, configuration and tests exist; code describes production access as requiring separate verification. | No activation decision or external readiness evidence is recorded here. Keep changes and real collections disabled absent separate approval. |
| AUD-05 | Whether facility-wide administration should be split into unit-level administrative boundaries. | Scoped membership/role infrastructure exists, but `facility_admin` is a broad legacy role and shadow responsibility data is not authoritative. | Overlaps DEC-01/02 and Phase 1 contextual-scope review. Owner disposition and negative scope evidence are required before changing role behavior. |
| AUD-06 | Sensitive-data exclusions and approval thresholds for import/export. | Data-exchange routes, migrations 109/113 and integration tests exist in the current branch. | The audit's assertion that this capability was absent is not current; specific field exclusions, approval thresholds and complete unit/tenant coverage remain unverified. Review with Privacy/Security and add explicit acceptance criteria before any expansion. |
| AUD-07 | Whether Turnstile applies to login, registration, both or neither. | No Turnstile implementation was found in the inspected application code; references were limited to the audit report. | Scope and owner decision are unresolved. Keep out of implementation until an owner confirms need and accessibility/abuse requirements. |
| AUD-08 | Whether LivePay supports recurring/tokenized charges and how renewals should work if it does not. | Subscription checkout/services and provider integration tests exist. No external provider capability was independently verified. | External capability and finance policy remain unverified. Do not implement automatic recurring charges or issue real transactions without explicit approval. |
| AUD-09 | When a policy change is material and which users must re-accept. | Migration 108, legal acceptance APIs, re-acceptance UI and tests implement versioned append-only acceptance. | The audit's claim that re-acceptance was absent is stale for this branch. Legal/product criteria for material changes and re-acceptance remain an owner decision. |
| AUD-10 | The authorized model for cross-organization patient linking, consent and record exchange. | `canReceiveExchange` enforces clinical-read permission, matching tenant ID and MFA; data-exchange schema/routes/tests exist. This does not establish a cross-organization patient-linking or consent policy. | Policy and end-to-end authorization remain unverified. Resolve with Clinical/Privacy/Interop owners before changing sharing or identity-linking behavior. |

This register is a provenance and gap crosswalk only. It does not expand the approved implementation scope, add DEC-11–DEC-20, resolve any question, or authorize production/staging access.

## Assumption references

ASM-01, ASM-09, ASM-10 and ASM-11 were not found in the inspected tracked roadmap, decision register or available audit material. Their source text and owner must be identified before assigning an option, status, consequence or implementation dependency. Do not infer or approve assumptions from identifier labels alone.

## Decision briefs (engineering-prepared; not approvals)

Each brief states the decision, why it matters, the options with advantages, disadvantages and
clinical/security/privacy/financial/operational consequences, the implementation consequences of each
option, and the approval fields. Every recommendation is an **engineering recommendation only** — it is
not an approved decision, and no approval field below is filled in.

Approval fields are identical for every brief and deliberately blank:

| Field | Value |
|---|---|
| Approved option | |
| Approved by (name) | |
| Role | |
| Date | |
| Evidence reference | |

### DEC-01 — Unit of authority

**Decision statement.** Choose whether legacy role bundles stay authoritative, responsibility-based
permission assignments become authoritative, or a defined hybrid bridge is authoritative during and after
migration.

**Why it matters.** It decides the source of truth for every authorization decision, so it controls
permission partitioning, role-mapping compatibility and whether the shadow implementation can ever become
authoritative.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. Legacy role bundles authoritative | No behavioural change; zero migration risk; all existing tests stay valid | Job titles remain coarse capability grants; no department/unit scoping; the shadow work cannot progress | Security: unchanged broad roles. Privacy: no scope narrowing possible. Operational: no change | Shadow tables stay observational; no enforcement conversion; Phase 1 stays permanently shadow-only |
| B. Responsibility-based assignments authoritative | Scoped, least-privilege capability; 47-role catalogue maps to candidate responsibilities; department/unit scope is enforceable | Requires full parity proof, route/RLS conversion and a role-to-responsibility mapping review; every unidentified permission must deny | Security: narrower by default. Clinical: authority follows responsibility, not title. Operational: requires approval workflows and expiry jobs | Enables Phase 6 enforcement; needs the Phase 1 parity gates and an approved catalogue before conversion |
| C. Hybrid bridge with sunset plan | Incremental cut-over; legacy compatibility retained while responsibilities are introduced | Two sources of truth until sunset; must define precedence explicitly; parity drift risk persists longer | Security: transitional double model. Operational: needs a dated sunset and monitoring | Keeps the current shadow-only state during the bridge and requires a recorded sunset trigger before enforcement |

**Engineering recommendation (not an approved decision).** Option C with an explicit precedence rule
(legacy authoritative until a recorded cut-over) matches the implemented shadow-only state and defers
irreversible conversion.

**Required approving roles.** Product, Security, Clinical.

**Blocks later phases.** Yes — Phase 1 acceptance and any further authority-model change; Phases 2–6
consume its outcome.

### DEC-02 — Assignment and scope model

**Decision statement.** Choose membership-only authority, temporary/exception `permission_grants`, or a
definitely bounded combination with tenant, department/unit and time scopes.

**Why it matters.** It defines how posting authority, exceptional access and separation of duties compose,
which determines whether scoped responsibility data can be enforced safely.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. Membership-only | Simplest mental model; no extra tables; audit trail small | No temporary or exceptional access; every exception becomes a permanent membership edit | Security: minimal but blunt. Operational: slow exception handling | Existing grant tables stay shadow-only; no lifecycle APIs needed |
| B. Temporary/exception grants only | Time- and scope-bounded access; supports cover, locum and audit needs | Requires expiry, revocation and approval workflow; more audit volume | Security: strong expiry control. Operational: requires approval routing and job sweeps | Lifecycle, expiry job and audit paths already exist in shadow form and would need enforcement conversion |
| C. Bounded combination | Membership carries standing authority; grants carry exceptions with explicit scope and expiry | Most complex to reason about; requires precedence and conflict rules | Security: strongest least privilege. Clinical: designation/cover covered. Operational: adds conflict-resolution and review burden | Requires the parity, scope-containment and lifecycle evidence already prepared for RBAC-REV-03/04/09 |

**Engineering recommendation (not an approved decision).** Option C, because the implemented lifecycle,
expiry and scope-containment guards already model bounded membership plus time/scope-bound grants.

**Required approving roles.** Product, Security, Clinical.

**Blocks later phases.** Yes — Phase 1 acceptance and all scoped authorization in Phases 2–6.

### DEC-03 — Authoritative department routing

**Decision statement.** Choose the legacy routing enum, authoritative `department_id`, or a compatibility
mapping between both.

**Why it matters.** It decides whether requests route to real department rows and stay auditable without
duplicating a second source of truth.

**Selected engineering direction (2026-12-04, user direction).** This is the option the Phase 2
implementation already exercises: `department_id` is authoritative and `routing_code` remains
compatibility metadata derived from, and required to agree with, the department catalogue.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. Legacy routing enum | No schema change; existing `/work-queues/:department` links keep working | No per-facility departments, no department-level ownership or queue membership; routing by enum alone | Operational: routing limited to ten fixed codes. Clinical: no department catalogue | Migration 171 request model keeps `routing_code` only and the department tables stay unused |
| B. Authoritative `department_id` only | Single source of truth; per-facility departments; queue ownership by real rows | Legacy links need a mapping or break; routing-code consumers must migrate | Operational: requires a catalogue rollout and backfill planning | Needs the routing-code compatibility surface retained or explicitly retired within one migration |
| C. Compatibility mapping: `department_id` authoritative, `routing_code` compatibility metadata | Real departments with unchanged legacy links; one source of truth | Two keys must not disagree; deprecation policy needed | Operational: safe cut-over. Clinical: catalogue must be approved per facility | Matches the implemented contract: `/department-queues/:departmentId` is authoritative, `/work-queues/:department` returns matching requests, and routing codes are derived from the catalogue |

**Engineering recommendation (not an approved decision).** Option C — already selected as engineering
direction. It remains **not fully approved**: Clinical, Operations and Security sign-off and an approved
production department catalogue are still required.

**Required approving roles.** Clinical, Operations, Security.

**Blocks later phases.** Yes for production routing and department backfill; the implemented engineering
contract can be reviewed meanwhile.

### DEC-04 — Patient workspace route and key

**Decision statement.** Choose `/patients/:publicId`, another stable key, or a compatibility route strategy
that preserves encounter deep links.

**Why it matters.** It creates one canonical patient context without breaking bookmarks, queues, invoices
and FHIR references.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. `/patients/:publicId` | Human-readable, already resolved today; no new key | Public ID is an identifier with privacy/immutability constraints (DEC-07/08) | Privacy: identifier exposed in URLs. Operational: simplest deployment | Phase 3/5 routes consume `public_id` directly; depends on DEC-07/08 outcome |
| B. Another stable key (internal UUID) | No identifier exposure; stable under identifier changes | Opaque links; requires a resolution layer and redirects | Privacy: lower exposure. Operational: needs alias resolution everywhere | Requires a resolver and redirect map before Phase 3 workspace routes |
| C. Compatibility route strategy | Preserves every existing deep link; allows a canonical successor | Long-lived dual routes; must maintain redirect and merge behaviour | Operational: safest migration. Privacy: depends on the target key | Requires redirect and merge tests across encounters, queues, invoices and bookmarks |

**Engineering recommendation (not an approved decision).** Option C until DEC-07/08 settles the key, so no
workspace route is built on an undecided identifier.

**Required approving roles.** Product, Clinical, Privacy.

**Blocks later phases.** Yes — Phase 3 workspace and Phase 5 route migration.

### DEC-05 — Care billing terms

**Decision statement.** Choose facility-care invoice terms/service periods and recurring-care agreements,
per-service billing, or another approved model, keeping SaaS subscriptions separate unless explicitly
decided.

**Why it matters.** It fixes the invoice lifecycle, service periods, receivables and reconciliation rules
that the finance schema depends on.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. Invoice terms/service periods with recurring-care agreements | Matches care delivery; supports deposits and instalments; one receivable per care episode | Needs term, service-period and proration logic | Financial: predictable receivables; requires accounting sign-off. Operational: new dunning/renewal work | Phase 4 schema gains terms, service periods and agreements; requires proration tests |
| B. Per-service billing | Simple, itemised, fits existing invoice items | No episode-level terms or agreements; care episodes become many invoices | Financial: higher invoice volume; harder reconciliation | Smallest schema change; extends existing invoice items only |
| C. Another approved financial model | Finance can fit existing accounting practice | Unknown until specified | Depends entirely on the approved model | Blocks Phase 4 until the model is written down |

**Engineering recommendation (not an approved decision).** Option A, because existing invoice items and
payments already support service periods and instalments while leaving SaaS subscriptions separate.

**Required approving roles.** Finance, Product, Legal.

**Blocks later phases.** Yes — Phase 4 finance schema and workflows.

### DEC-06 — Primary navigation

**Decision statement.** Choose six areas (Home, Patients, Care, Departments, Finance, Administration),
retain the current 14-section model, or another approved information architecture.

**Why it matters.** It defines the UI migration, composed workspaces, route inventory and redirect plan.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. Six areas | Department-aligned mental model; matches Phase 2 queues | Requires every route to find a home; large redirect surface | Operational: retraining and bookmark churn. Clinical: department-first flow | Needs a full route inventory, redirects and parity tests before removal of the 14-section shell |
| B. Retain 14 sections | No UI migration; no redirects | Does not scale with department queues; duplicated workspaces | Operational: no change, growing inconsistency | No Phase 5 work; Phase 2 queues remain reachable only from existing sections |
| C. Another approved IA | Fits product direction | Unknown until specified | Depends on the approved IA | Blocks Phase 5 until written down |

**Engineering recommendation (not an approved decision).** Option A, in two steps (add composed
workspaces and redirects, then retire sections) so no route becomes a dead end.

**Required approving roles.** Product, UX, Clinical/Operations.

**Blocks later phases.** Yes — Phase 5 consolidation; Phase 6 route enforcement depends on the final route map.

### DEC-07 — Patient identifier format and namespace

**Decision statement.** Choose Option A (`MVS-{FACILITY_INITIALS}-{SEQUENCE}`), Option B
(`MV-XXXX-XXXX`), Option C (an approved hybrid), or defer pending evidence.

**Why it matters.** It determines allocation, usability, privacy, interoperability and migration safety.

**Current status: deferred. No option is approved.** Migration 161 already implements Option A behaviour
and must not be modified, re-generated, backfilled, aliased or built upon while this decision is deferred.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. MVS facility-sequential | Human-friendly; facility-scoped uniqueness; already implemented in migration 161 | Reveals facility; sequential numbers are enumerable; duplicates across facilities | Privacy: inferable facility and volume. Interop: FHIR identifier shape fixed | No code change needed; requires only an owner decision and privacy sign-off |
| B. Platform-wide MV | No facility leakage; random allocation | Migration and compatibility design required; not implemented | Privacy: lower leakage. Operability: new allocation service | Requires a new generator, migration strategy and compatibility tests — all currently forbidden |
| C. Approved hybrid | Can combine human-friendly display with internal namespace | Two competing standards if not tightly specified | Privacy/operability: depends on canonical rules | Requires an approved canonical architecture before any implementation |
| D. Defer pending evidence | No irreversible step; keeps 161 intact | Blocks all identifier-dependent Phase 3 work | Privacy/interop: unchanged baseline | Preserves migration 161; blocks Phase 3 identity, alias and workspace work |

**Engineering recommendation (not an approved decision).** Keep the deferral until privacy,
interoperability and migration evidence is assembled; do not modify migration 161 or run identifier
backfills in the meantime.

**Required approving roles.** Product Owner, Clinical Safety, Security/Privacy, MPI/Interop.

**Blocks later phases.** Yes — every new identifier schema, generator, backfill, alias migration and
identifier-dependent Phase 3 feature.

### DEC-08 — Patient identifier alias policy

**Decision statement.** Choose keeping immutable `patients.public_id` as a resolvable legacy/system alias,
replacing it, or another versioned alias policy.

**Why it matters.** It preserves old cards, links and FHIR identifiers across merges.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. Keep `public_id` as a resolvable alias | No breakage of cards, links or FHIR references; zero data migration | Permanent dual identifier vocabulary; alias table must never be pruned | Interop: stable. Operational: alias lookup everywhere | Requires resolution and merge-redirect tests in Phase 3 |
| B. Replace `public_id` | Single identifier vocabulary | Breaks every existing card, link and external reference | Interop: breaking change requiring coordinated external notice | Requires a migration and external compatibility plan — currently forbidden |
| C. Another versioned alias policy | Can be designed to fit both | Unknown until specified | Depends on the approved policy | Blocks Phase 3 alias, route and merge work until written down |

**Engineering recommendation (not an approved decision).** Option A, because it is the only option that
needs no identifier migration and keeps DEC-07 open.

**Required approving roles.** Product, MPI/Interop, Privacy.

**Blocks later phases.** Yes — Phase 3 alias, route and merge work; depends on DEC-07.

### DEC-09 — Financial account scope

**Decision statement.** Choose patient, corporate and insurer accounts, patient-only accounts, or another
explicitly bounded customer/payer model.

**Why it matters.** It determines account ownership, payer liability and reconciliation.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. Patient, corporate and insurer accounts | Fits real payer arrangements; supports corporate contracts | New account schema, payer rules and reconciliation burden | Financial: split liability. Legal: contract terms required | Phase 4 needs an account model plus payer attribution on invoices |
| B. Patient-only accounts | Smallest schema; every invoice has one owner | No corporate or insurer billing; contracts handled outside the system | Financial: limited. Operational: manual payer handling | Minimal Phase 4 schema change; invoices stay patient-attributed |
| C. Another bounded model | Can fit an approved partner arrangement | Unknown until specified | Depends on the approved model | Blocks Phase 4 |

**Engineering recommendation (not an approved decision).** Option B for Phase 4 start, with a recorded
extension path if corporate/insurer billing is approved later.

**Required approving roles.** Finance, Product, Legal.

**Blocks later phases.** Yes — Phase 4 financial-account schema and workflows.

### DEC-10 — Anonymous pharmacy sale policy

**Decision statement.** Choose requiring a canonical invoice for every sale, permitting a
facility-policy exception with a traceable sale document, or another legally approved model.

**Why it matters.** It decides whether a traceable invoice or receipt is mandatory for every pharmacy
sale.

| Option | Advantages | Disadvantages | Consequences | Implementation consequences |
|---|---|---|---|---|
| A. Canonical invoice for every sale | Uniform audit trail; one billing engine; simple reconciliation | Blocks walk-in anonymous sales; may not fit facility practice | Legal: strongest traceability. Operational: slower counter flow | Phase 4 reuses the canonical invoice engine for POS; no exception path |
| B. Facility-policy exception with a traceable sale document | Supports walk-in sales while keeping a trace | Second document type; facility policy must be stored and audited | Legal: policy-dependent. Operational: counter flow preserved | Requires a sale-document model, facility policy storage and audit tests |
| C. Another legally approved model | Can match local regulation | Unknown until specified | Depends on the approved model | Blocks Phase 4 POS policy until written down |

**Engineering recommendation (not an approved decision).** Option A unless a facility policy is
approved, because it keeps one invoice engine and one audit trail.

**Required approving roles.** Finance, Legal/Compliance, Clinical.

**Blocks later phases.** Yes — Phase 4 pharmacy POS billing policy; depends on DEC-09.

## Historical record (superseded)

The previous version of this document recorded DEC-01–DEC-10 as approved per user direction, said the user identified Tom Developer as a delegated approver, and treated MVS as the selected DEC-07 option. The user later explicitly selected pending status for all ten decisions and deferred DEC-07. The previous statement is preserved here for audit history only and must not be used as approval evidence.

No staging or production operations, hosted migrations, backfills, deployment, release or merge are authorized by this decision register.
