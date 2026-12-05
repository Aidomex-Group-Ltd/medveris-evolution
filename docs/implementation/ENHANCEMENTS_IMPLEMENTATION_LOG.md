# Medveris Enhancement Implementation Log

## Repository readiness

| Field | Verified state |
|---|---|
| Branch | `feat/enhancements-implementation` |
| Base commit | `555808f097bf3010665bcff744b9060b947db02e` (`origin/master`) |
| Roadmap import | `331217b` (roadmap), `f71b2f5`, `93be0f2`, `bd01c8e` (reconciliation and initial log) |
| Roadmap commit | `e5643f9` |
| Original working tree | `tests/unit/e2e-env.test.ts` remains modified and preserved in the original worktree |
| PR #7 | Merged into `master` as `ee29c1f` |
| Branch divergence at worktree creation | 0 behind and 4 documentation commits ahead of `origin/master` |
| Latest migration in implementation base | `161_patient_identification.sql` |
| Phase 0 decision register | DEC-01–DEC-10 pending; DEC-07 deferred. Current register: `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md` |
| Production/staging authorization | No enhancement production or staging authorization |

## Phase 0 — Repository and implementation readiness

### Step PM-001 — Record controlled implementation baseline

| Field | Required information |
|---|---|
| Roadmap phase | Phase 0 |
| Step ID | PM-001 |
| Scope | Confirm branch, roadmap commit, migration baseline, working-tree boundaries and approval blockers |
| Files changed | `docs/implementation/ENHANCEMENTS_IMPLEMENTATION_LOG.md` |
| Migration | None |
| Tests | No application behavior changed; documentation diff validation only |
| Security | No authorization, RLS, identifier or tenant policy changed |
| Commit | `4d49b210dfc4d66170261513f70b0f7788bcd663` |
| Status | Complete |
| Blockers | Historical approval claim was superseded by the user's latest explicit selection: DEC-01–DEC-10 pending; DEC-07 deferred; prior delegation claim remains user-reported and unverified |
| Next step | Reconcile the current decision record before any further decision-dependent implementation |

### Step PM-002 — Record governance decisions on current implementation baseline

| Field | Required information |
|---|---|
| Roadmap phase | Phase 0 |
| Step ID | PM-002 |
| Scope | Record DEC-01–DEC-10 choices and reconcile MVS implementation facts against `origin/master` |
| Files changed | `ENHANCEMENTS.md`, `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`, `docs/implementation/ENHANCEMENTS_IMPLEMENTATION_LOG.md` |
| Migration | None; migration 161 already exists in the base |
| Tests | Documentation consistency and diff checks |
| Security | No runtime authorization or RLS behavior changed; no hosted migration/backfill |
| Commit | `6d4c9e2bd941b545dcb81068f33a7e3ec667e6b8` |
| Status | Historical decision entry; approval assertion superseded by the latest explicit user response |
| Blockers | DEC-01–DEC-10 pending; DEC-07 deferred; prior delegation claim remains user-reported and unverified |
| Next step | Record the current status and detailed decision register; stop decision-dependent work |

### Historical Phase 0 approval claim — superseded

- The prior record claimed DEC-01–DEC-06 and DEC-08–DEC-10 were approved per user direction and that MVS was selected for DEC-07.
- It named Tom Developer as a delegated approver based on a prior user-reported assertion.
- The latest explicit user response selected pending status for DEC-01–DEC-10 and deferred DEC-07. The previous claim is retained only as historical context and is not current approval evidence.

### Step PM-003 — Reconcile Phase 0 decision status and implementation blockers

| Field | Required information |
|---|---|
| Roadmap phase | Phase 0 |
| Step ID | PM-003 |
| Scope | Supersede the historical approval claim with the latest user-selected pending status; document DEC-01–DEC-10 options, affected implementation, consequences, blockers and evidence requirements; explicitly defer DEC-07 while preserving migration 161 unchanged |
| Files changed | `ENHANCEMENTS.md`, `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`, this log |
| Migration | None; migration 161 remains unchanged |
| Tests | Documentation consistency review; `git diff --check` passed |
| Security | Documentation only; no authorization, RLS or runtime behavior changed; no identifier schema/generator/backfill or hosted operation performed |
| Commit | `a657702e9c5889066bbfc15c367b754cbdcc7611` (`docs(enhancements): reconcile Phase 0 decision status`) |
| Status | Complete — decision status reconciled; no further implementation authorized while decisions remain pending |
| Blockers | DEC-01–DEC-10 pending; DEC-07 deferred; prior delegation claim remains user-reported and unverified; ASM-01/09/10/11 source text not found in inspected repository materials |
| Next step | Obtain recorded owner decisions and missing assumption source text before decision-dependent implementation |

Migration 161 is part of the implementation base and has documented disposable local-test evidence. This does not constitute DEC-07 approval. Hosted migration state remains unverified and unauthorized.

### Step PM-004 — Cross-check supplementary platform-audit questions

| Field | Required information |
|---|---|
| Roadmap phase | Phase 0 |
| Step ID | PM-004 |
| Scope | Crosswalk the platform audit's ten unresolved questions against current repository evidence; distinguish historical audit claims from implemented code surfaces and unverified external/hosted state without adding approvals or expanding implementation scope |
| Files changed | `ENHANCEMENTS.md`, `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`, this log |
| Migration | None |
| Tests | Documentation consistency review; `git diff --check` passed |
| Security | Documentation only; no source, authorization, RLS, provider config, credential, hosted, staging or production behavior changed |
| Commit | `28c55fe32056010f642b193d2a34e1e6b916101a` (`docs(enhancements): crosswalk supplementary audit findings`) |
| Status | Complete — supplemental audit provenance recorded without changing implementation scope or approval status |
| Blockers | Owner dispositions and independent review remain pending; external provider and production status were not verified |
| Next step | Keep all audit follow-ups informational until the authorized owners decide scope and provide evidence |

## Phase 1 — Responsibility-based RBAC foundation

### Step RBAC-001 — Add legacy responsibility shadow projection and bundle comparison

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-001 |
| Scope | Project existing role bundles as shadow-only responsibility snapshots and compare permission bundles without enforcing them |
| Files changed | `packages/authz/src/index.ts`, `tests/unit/authz-responsibility-shadow.test.ts`, `ENHANCEMENTS.md`, this log |
| Migration | None |
| Tests | Focused authz suites (`authz.test.ts`, `authz-matrix.test.ts`, `authz-phase1a.test.ts`, `route-authz-coverage.test.ts`, `authz-responsibility-shadow.test.ts`): 5 files, 118 tests passed; `npm run typecheck`: passed; targeted ESLint: passed with 0 warnings |
| Security | No runtime authorization, route guards, RLS or permissions changed. Shadow projection is explicitly marked `shadowOnly`; comparator reports missing/additional permission strings but is not contextual/route parity. |
| Commit | `a875a6ce6bfacb65cd6bcbdc3bd4db4baf97bc5b` |
| Status | Complete |
| Blockers | Responsibility catalog, assignment lifecycle, context scope and broader parity remain |
| Next step | Add the versioned descriptive catalog without attaching permissions or using it for authorization |

### Step RBAC-002 — Add descriptive versioned responsibility catalog

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-002 |
| Scope | Add stable responsibility codes, descriptive definitions, clinical/scope metadata and catalog validation |
| Files changed | `packages/authz/src/responsibilities.ts`, `packages/authz/src/index.ts`, `tests/unit/authz-responsibility-catalog.test.ts`, `ENHANCEMENTS.md`, this log |
| Migration | None |
| Tests | `npm test -- --run tests/unit/authz-responsibility-catalog.test.ts tests/unit/authz-responsibility-shadow.test.ts`: 2 files, 6 tests passed; `npm run typecheck`: passed; targeted ESLint: passed with 0 warnings |
| Security | Catalog is descriptive only; no permission sets, role mapping, assignment or authorization path is introduced |
| Commit | `9d641f10341d6e314934e35d82f094dced15e21b` |
| Status | Complete |
| Blockers | Permission partitioning, assignment lifecycle, scope-aware composition, and contextual parity remain |
| Next step | Review exact permission partitioning without changing legacy role authority |

### Step RBAC-003 — Add shadow-only legacy role responsibility candidates

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-003 |
| Scope | Account for every legacy role with descriptive responsibility candidates or a documented compatibility exception; no permission assignment or composition |
| Files changed | `packages/authz/src/legacy-role-responsibilities.ts`, `packages/authz/src/index.ts`, `tests/unit/authz-legacy-role-responsibilities.test.ts`, `ENHANCEMENTS.md`, this log |
| Migration | None |
| Tests | At `dbaf277`: focused authz suite, 7 files / 122 tests passed; `npm run typecheck`: passed; targeted ESLint: passed with 0 warnings; `git diff --check`: passed |
| Security | Shadow metadata only; existing role bundles, authorization paths, routes and database policies are unchanged |
| Commit | `9aa6419fd127bce095c9cad34b8b6917db467e50` |
| Status | Complete |
| Blockers | Assignment persistence/lifecycle, scope-aware composition, contextual parity, and review of candidate permission partitions remain |
| Next step | Add the conservative shadow permission projection with exact legacy-bundle parity and deny/allow-ceiling composition |

### Step RBAC-004 — Add conservative responsibility permission projection

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-004 |
| Scope | Derive each candidate responsibility's common legacy permissions, preserve all remaining permissions in role-specific compatibility sets, and expose deny-precedence/allow-ceiling composition for shadow analysis |
| Files changed | `packages/authz/src/responsibility-shadow.ts`, `packages/authz/src/index.ts`, `tests/unit/authz-responsibility-shadow-composition.test.ts`, `ENHANCEMENTS.md`, this log |
| Migration | None |
| Tests | Focused authz suite: 8 files / 126 tests passed; `npm run typecheck`: passed; targeted ESLint: passed with 0 warnings; `git diff --check`: passed |
| Security | Shadow-only; unknown grants and allows outside the supplied ceiling are excluded; no request authorization consumes the result |
| Commit | `7cd3640b3061687ebd1ead60756c3b6159696dd5` |
| Status | Complete |
| Blockers | Persistence, assignment lifecycle, scope rules and contextual parity remain |
| Next step | Add tenant-scoped responsibility and grant persistence without enabling authorization |

### Step RBAC-005 — Persist and reconcile shadow responsibility assignments

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-005 |
| Scope | Persist responsibility/designation/grant metadata, expose tenant-scoped read policies and audit events, synchronize mapped legacy membership/role-grant candidates as shadow rows, and reconcile expected/actual counts |
| Files changed | `packages/db/migrations/162_rbac_responsibility_shadow.sql`, `163_rbac_responsibility_shadow_backfill.sql`, `164_rbac_scoped_access_review.sql`, `165_rbac_shadow_reconciliation.sql`, `166_rbac_shadow_sync_refresh.sql`, `tests/integration/responsibility-shadow-rls.test.ts`, `ENHANCEMENTS.md`, this log |
| Migration | `162`–`166` applied to the local synthetic `medveris_test` database only; no hosted database was accessed |
| Tests | `responsibility-shadow-rls.test.ts`: 1 integration test passed, covering reconciliation idempotence/count parity, tenant-filtered reads, membership role-change expiry/replacement, role-grant approval/revocation/role/expiry synchronization, audit events and department/unit scope helpers; focused authorization regression suite: 8 files / 126 tests passed; typecheck and targeted ESLint passed |
| Security | `medveris_runtime` has SELECT-only access to shadow records; synchronization functions are `SECURITY DEFINER` owned by `medveris_exchange`, revoked from `PUBLIC`; only `medveris_migrator` can execute full backfill/reconciliation; no request authorization consumes shadow records |
| Commit | `178d47e` |
| Status | Complete as a persistence/reconciliation slice; Phase 1 remains incomplete |
| Blockers | Manual assignment lifecycle, persisted runtime composition, `/me` shadow capabilities, access-review API/UI and full Phase 1 acceptance remain |
| Next step | Implement controlled assignment lifecycle and read-only shadow reporting without enabling enforcement |

### Step RBAC-006 — Expose read-only capability and access-review evidence

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-006 |
| Scope | Add self-scoped `/me/capabilities`, extend the existing read-only `/admin/access-review` response, and display shadow assignments, permission-grant records and audit evidence in the Security and Content governance screens |
| Files changed | `apps/api/src/routes/me.ts`, `apps/api/src/routes/content.ts`, `apps/web/src/pages/SecurityPage.tsx`, `apps/web/src/pages/ContentPage.tsx`, `tests/integration/content.test.ts`, `ENHANCEMENTS.md`, this log |
| Migration | None |
| Tests | At RBAC-006, the full `content.test.ts` run had 5 passing tests and one care-team fixture failure (`formatPatientNumber is not a function`). This historical result is superseded by RBAC-008, where the full file passed all 7 tests on commit `7ceaf17512e52c8c83ec518f19edc97b33a200fc`. |
| Security | `/me/capabilities` requires an active staff context and returns only the caller's membership rows; admin review requires existing `audit.read` permission and database RLS; audit output omits before/after snapshots; all new capability data is explicitly labeled shadow-only |
| Commit | `f1567b6` |
| Status | Complete as a read-only reporting slice; full Phase 1 remains incomplete |
| Blockers | Manual responsibility assignment lifecycle, effective actor composition, persisted scopes, broad parity review and enforcement acceptance remain |
| Next step | Implement lifecycle APIs with independent approval and negative authorization tests; keep enforcement disabled |

### Step RBAC-007 — Compose persisted shadow state and report parity

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-007 |
| Scope | Compose persisted active responsibility assignments and approved permission grants as shadow data; compare assignment drift and permission parity against the current legacy permission ceiling |
| Files changed | `packages/authz/src/responsibility-shadow.ts`, `apps/api/src/routes/me.ts`, `apps/web/src/pages/SecurityPage.tsx`, `tests/unit/authz-responsibility-shadow-composition.test.ts`, `tests/integration/content.test.ts`, `ENHANCEMENTS.md`, this log |
| Migration | None |
| Tests | Persisted composition unit suite: 7 tests passed, including parity across every current role, missing/expired assignment detection, deny precedence, future grant exclusion and ceiling protection; targeted capability integration passed; typecheck and web build passed |
| Security | Composition is explicitly `shadowOnly`; only approved time-valid grants are considered; unknown/out-of-ceiling allows are rejected; legacy permissions remain returned and authoritative; no request guard consumes the composition |
| Commit | `c6a18cd` |
| Status | Complete as a shadow-composition slice; full Phase 1 remains incomplete |
| Blockers | Assignment request/approval/revoke/expiry lifecycle, actor/session integration, broad role/contextual parity review and enforcement acceptance remain |
| Next step | Implement assignment lifecycle with database-enforced separation of duties and negative authorization tests |

### Step RBAC-008 — Complete shadow lifecycle, scope guards and capability context

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-008 |
| Scope | Add controlled manual responsibility and permission-grant request/decision/revocation APIs; enforce independent review, immutable lifecycle transitions, active membership and scope constraints; expire due shadow records through a restricted jobs function; attach scope-aware persisted composition only to `GET /me/capabilities` |
| Files changed | `apps/api/src/auth/middleware.ts`, `apps/api/src/auth/session.ts`, `apps/api/src/routes/content.ts`, `apps/api/src/routes/me.ts`, `apps/api/src/types.ts`, `apps/jobs/src/cycle.ts`, `apps/jobs/src/rbac.ts`, `apps/web/src/pages/SecurityPage.tsx`, `packages/authz/src/responsibility-shadow.ts`, `packages/contracts/src/index.ts`, migrations `167`–`170`, and focused tests |
| Migration | `167`–`170` applied to the local synthetic `medveris_test` database only; no hosted database, staging or production was accessed |
| Tests | On commit `7ceaf17512e52c8c83ec518f19edc97b33a200fc`: 8 authorization/responsibility unit files, 130 tests passed; `responsibility-shadow-rls.test.ts`, 2 tests passed; `content.test.ts`, 7 tests passed; `npm run typecheck`, targeted ESLint, `npm run build:web`, `npm run build:api` and `git diff --check` passed |
| Security | Lifecycle records remain shadow-only. Existing role permissions remain authoritative. The scope-aware composition is loaded only for `GET /me/capabilities` and is not consumed by route authorization or RLS. For this lifecycle, `medveris_jobs` receives execution only on `app.expire_rbac_shadow_records()`; migrations 167–170 do not enable protected-route enforcement |
| Commit | `7ceaf17512e52c8c83ec518f19edc97b33a200fc` |
| Status | Shadow-mode engineering implementation complete; formal Phase 1 acceptance and independent Security/Product/Clinical review remain pending |
| Blockers | Contextual actor/resource parity and responsibility permission partitioning require review. `matchesLegacyBundle` is role-bundle equality; scoped responsibility candidates remain in the aggregate shadow composition and are not evaluated per resource. The user explicitly deferred a manual or credential-synchronized `staff_designations` workflow on 2026-12-03; designation records remain non-authoritative and table-only |
| Next step | Complete `ENHANCEMENTS.md#phase-1-acceptance-review-checklist`, resolve the contextual-scope reporting finding, record reviewer outcomes and keep enforcement disabled. The user explicitly authorized a schema-only Phase 2 foundation; Phase 2 API authorization and queue work remain gated on Phase 1 review |

### Step RBAC-009 — Close contextual parity and database scope-containment gaps

| Field | Required information |
|---|---|
| Roadmap phase | Phase 1 |
| Step ID | RBAC-009 |
| Scope | Evaluate scoped shadow responsibilities and grants against the department/unit context instead of aggregating them globally; enforce target-membership scope containment in PostgreSQL on insert and at approval; record the acceptance-review evidence handoff, contextual parity matrix and designation deferral acceptance |
| Files changed | `packages/authz/src/responsibility-shadow.ts`, `packages/db/migrations/172_rbac_scope_containment.sql` (new), `tests/unit/authz-contextual-parity.test.ts` (new), `tests/unit/authz-responsibility-shadow-composition.test.ts`, `tests/integration/rbac-scope-containment.test.ts` (new), `tests/integration/responsibility-shadow-rls.test.ts`, `docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md` (new), `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`, `ENHANCEMENTS.md`, this log |
| Migration | `172_rbac_scope_containment.sql` applied only to the local synthetic `medveris_test` database; no hosted, staging or production database was accessed |
| Tests | Authorization/responsibility unit files including the new matrix: 7 files, 69 tests passed; `responsibility-shadow-rls.test.ts`: 2 passed; `rbac-scope-containment.test.ts`: 3 passed; `npm run typecheck`, targeted ESLint and `git diff --check` passed |
| Security | Composition remains `shadowOnly` and non-enforcing; legacy role bundles stay authoritative. Scoped records apply only inside their department/unit, unit-scoped records never apply to department-wide context, and excluded or out-of-membership records are reported rather than applied. The database trigger repeats the API containment rule on insert and at approval, with direct-write negatives proving the writer boundary |
| Commit | `3f698cf` |
| Status | Engineering gaps closed; review evidence recorded. Independent Security/Product/Clinical sign-off and formal Phase 1 acceptance remain pending, and enforcement stays disabled |
| Blockers | Named reviewers must record outcome per RBAC-REV-01–09; DEC-01/02 remain pending |
| Next step | Record reviewer outcomes against the named commit; keep enforcement off until Phase 6 authorization |

## Phase 2 — Departmental request foundation

### Step DEPT-001 — Add canonical departmental request persistence

| Field | Required information |
|---|---|
| Roadmap phase | Phase 2 |
| Step ID | DEPT-001 |
| Scope | Add a tenant-scoped patient request model that permits no encounter for standalone work, requires canonical records for clinical request kinds, and records append-only request events |
| Files changed | `packages/db/migrations/171_department_requests.sql`, `tests/integration/department-requests.test.ts`, `ENHANCEMENTS.md`, this log |
| Migration | `171_department_requests.sql` applied only to the local synthetic `medveris_test` database |
| Tests | `tests/integration/department-requests.test.ts`: 3 passed; `npm run typecheck`, targeted ESLint and `git diff --check` passed |
| Security | Tenant RLS and narrow runtime grants; database guards require a tenant patient link and validate department, unit, encounter and typed canonical references against tenant/patient; request identity is immutable; legacy role authorization remains unchanged and authoritative |
| Commit | `c0e65ef` |
| Status | Persistence foundation complete; no API, transition/reassignment lifecycle, queue, escalation runner or UI yet |
| Blockers | Department request API, negative route-authorization coverage, ownership/transition rules, due/escalation behavior, and department queue integration remain; Phase 1 formal acceptance is pending |
| Next step | Implement the request API and department-scoped authorization using existing legacy roles; preserve `/work-queues/:department` compatibility and do not enable RBAC enforcement |

### Step DEPT-002 — Add request API, lifecycle and department queues

| Field | Required information |
|---|---|
| Roadmap phase | Phase 2 |
| Step ID | DEPT-002 |
| Scope | Expose the migrated request model through create/read/update/assign/transition APIs, enforce department/requester separation of duties, add idempotency and optimistic concurrency, add authoritative department queues and `department_id` routing while preserving `/work-queues/:department`, and render requests in the department work-queue page |
| Files changed | `apps/api/src/routes/department-requests.ts` (new), `apps/api/src/app.ts`, `apps/api/src/routes/workflow.ts`, `apps/web/src/pages/WorkQueuePage.tsx`, `apps/web/src/lib/types.ts`, `packages/contracts/src/index.ts`, `packages/domain/src/workflow.ts`, `tests/integration/department-requests-api.test.ts` (new), `ENHANCEMENTS.md`, this log |
| Migration | None new. Migration 171 already present; applied only to local synthetic `medveris_test` |
| Tests | `tests/integration/department-requests-api.test.ts`: 10 passed; `tests/integration/workflow-payments.test.ts`: 13 passed; `tests/integration/department-requests.test.ts`: 3 passed; `npm run typecheck`: passed; targeted ESLint on changed files: passed; `git diff --check`: passed |
| Security | Existing legacy role checks remain authoritative; no shadow responsibility or RBAC enforcement path is consumed. Clinical request kinds require a clinician actor and exactly one canonical record. Reads and transitions are restricted by routing code; assignment requires active staff membership; tenant RLS still filters rows. Due/escalation flags are computed from status and `due_at`, not stored. No hosted migration, backfill, deployment or staging change |
| Commit | `8e7cb63` |
| Status | API, lifecycle, queues and work-queue UI implemented. DEC-03 routing authority remains pending; no escalation background runner and no cross-department E2E journey |
| Blockers | DEC-03 decision; Phase 1 formal review; escalation runner; department queue E2E; independent authorization review of routing/queue semantics |
| Next step | Record DEC-03 and Phase 1 review outcomes, then add the escalation runner and department-queue E2E journey before claiming Phase 2 exit criteria |

### Step DEPT-003 — Add escalation sweep, cross-department journey and DEC-03 selection

| Field | Required information |
|---|---|
| Roadmap phase | Phase 2 |
| Step ID | DEPT-003 |
| Scope | Add a scheduled escalation sweep for overdue open requests; grant the jobs role the narrow read/append access it needs; add a cross-department browser journey; record the DEC-03 routing selection |
| Files changed | `apps/jobs/src/department-escalation.ts` (new), `apps/jobs/src/cycle.ts`, `packages/db/migrations/173_department_escalation_jobs.sql` (new), `tests/integration/department-escalation.test.ts` (new), `tests/e2e/department-requests.spec.ts` (new), `ENHANCEMENTS.md`, `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`, this log |
| Migration | `173_department_escalation_jobs.sql` applied only to the local synthetic `medveris_test` database |
| Tests | `department-escalation.test.ts`: 1 test passed (idempotent per due date, ignores future and completed requests, new due date re-escalates, outbox notification written); `npm run typecheck`, targeted ESLint and `git diff --check` passed. `tests/e2e/department-requests.spec.ts` was typechecked and linted but not executed because this environment has no Playwright browser |
| Security | The sweep runs as the `system` actor, appends one `escalated` event and outbox row per request/due date, and never updates the request or its version. The jobs role receives `SELECT` on requests and `SELECT`/`INSERT` on events only; RLS and the append-only trigger still apply. No hosted migration, deployment or staging change |
| Commit | `88079f8` |
| Status | Escalation runner, journey spec and DEC-03 selection complete. The journey is not yet browser-verified here; DEC-03 named role sign-off is outstanding; formal Phase 1 acceptance is pending |
| Blockers | Playwright execution in CI; Clinical/Operations/Security sign-off of DEC-03; Phase 1 reviewer sign-off |
| Next step | Run the department journey in CI, then record remaining Phase 1 review outcomes before Phase 3 decisions. Superseded by DEPT-004, which executed the journey locally in Chromium; a hosted CI run is still outstanding |

### Step DEPT-004 — Deliver escalations to the inbox and execute the cross-department journey

| Field | Required information |
|---|---|
| Roadmap phase | Phase 2 |
| Step ID | DEPT-004 |
| Scope | Turn `department.request.escalated` into durable inbox notifications through the outbox consumer; compose a dispatcher that handles both AI and escalation work; fix the journey's legal-acceptance gate and execute it in Chromium |
| Files changed | `apps/jobs/src/department-escalation.ts`, `apps/jobs/src/dispatch.ts` (new), `apps/jobs/src/ai.ts`, `apps/jobs/src/index.ts`, `apps/api/src/worker.ts`, `packages/db/migrations/174_department_escalation_notifications.sql` (new), `tests/integration/department-escalation-notifications.test.ts` (new), `tests/integration/ai-jobs.test.ts`, `tests/e2e/department-requests.spec.ts`, `ENHANCEMENTS.md`, this log |
| Migration | `174_department_escalation_notifications.sql` adds the `department-escalation` notification kind, the SECURITY DEFINER helper `app.enqueue_department_escalation_notification`, and read access for its owner. Applied only to the local synthetic `medveris_test` database |
| Tests | `department-escalation-notifications.test.ts`: 2 passed (lead-only delivery, admin fallback, RLS visibility, consumer dedupe, replayed-event dedupe); `ai-jobs.test.ts` and `department-escalation.test.ts`: 4 passed after the dispatcher change; `tests/e2e/department-requests.spec.ts`: 1 journey passed in Chromium (39.6s); `npm run typecheck`: passed |
| Security | Recipients are the department's active leads via `staff_persons`/`engagements`/`department_assignments`, falling back to facility administrators only when no lead is assigned. The helper is owned by `medveris_exchange` and `EXECUTE` is granted to the jobs and runtime roles, so the jobs role gains no workforce-table access. Notification text contains routing code, priority and due time only. The dedupe key is the request/due-date pair, so redelivery and replay cannot notify twice. No hosted migration, deployment or staging change; legacy role authorization is unchanged |
| Commit | `141ccd5` |
| Status | Escalation delivery is exercised end to end through the real queue consumer and the journey is browser-verified locally. Phase 1 formal acceptance and DEC-03 named sign-off remain outstanding |
| Blockers | Independent Phase 1 reviewer outcomes; DEC-03 Clinical/Operations/Security sign-off; hosted CI execution of the journey (CI is configured and runs the full suite; no run against this branch is evidenced) |
| Next step | Record reviewer and DEC-03 sign-offs, then obtain a hosted CI run for the branch |

### Step DEPT-005 — Make Playwright discovery run without E2E secrets and package reviewer evidence

| Field | Required information |
|---|---|
| Roadmap phase | 0–2 (verification infrastructure and evidence records) |
| Step ID | DEPT-005 |
| Scope | Let Playwright list tests without E2E secrets while keeping a real run strict; verify discovery for the department journey; reconcile the roadmap with the executed local evidence; prepare the Phase 1 reviewer package, the DEC-01–10 decision briefs and the Phase 2 audit |
| Files changed | `playwright.config.ts`, `tests/e2e/env.ts`, `tests/unit/e2e-env-discovery.test.ts` (new), `tests/unit/department-requests-domain.test.ts` (new), `ENHANCEMENTS.md`, `docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md`, `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md`, `docs/implementation/ENHANCEMENTS_PHASE_READINESS_MATRIX.md` (new), `docs/implementation/ENHANCEMENTS_CONTROLLED_REMEDIATION_REPORT.md` (new), this log |
| Migration | None. No schema change; migrations `171`–`174` remain applied only to the local synthetic `medveris_test` database |
| Tests | `npx playwright test --list --project chromium`: 49 tests in 12 files, exit `0`; `npx playwright test tests/e2e/department-requests.spec.ts --list --project chromium`: 1 test in 1 file, exit `0`; `npx vitest run --config vitest.config.ts tests/unit/e2e-env.test.ts tests/unit/e2e-env-discovery.test.ts`: 7 tests passed; `tests/unit/department-requests-domain.test.ts`: 8 tests passed; Phase 1 unit suites: 8 files, 77 tests passed; `tests/integration/responsibility-shadow-rls.test.ts` 2 and `tests/integration/rbac-scope-containment.test.ts` 3 passed; `tests/integration/content.test.ts` 7 passed; Phase 2 integration suites: 16 tests passed; `npm run typecheck`, targeted ESLint on changed files and `git diff --check` passed |
| Security | `loadE2eEnv` gained an explicit `{ validate }` option (default `true`). Only `playwright test --list` passes `false`; every real run still requires all mandatory variables and still runs `assertTestDatabase` for all three database URLs, so no non-local or non-`*_test` target can pass. No secret, patient data, production credential or enforcement flag was added; no shadow state authorizes a route |
| Commit | The `test(e2e): let Playwright discovery run without E2E secrets and reconcile evidence` commit on this branch; its hash is reported at hand-off |
| Status | Discovery and the department journey are verified as discoverable; the roadmap reflects the executed local Chromium journey and marks hosted CI execution pending; the Phase 1 reviewer package, decision briefs and the phase readiness matrix are prepared with every approval field blank |
| Blockers | Hosted CI run; independent Phase 1 reviewer sign-off; DEC-01, DEC-02 and DEC-04–DEC-10 decisions; staging and production authorization |
| Next step | Obtain a hosted CI run for the branch and start the independent Phase 1 review, then record DEC-03 role sign-off |

### Step DEPT-006 — Root-cause the suite failures and fix test isolation

| Field | Required information |
|---|---|
| Roadmap phase | Verification infrastructure only; no phase behaviour changed |
| Step ID | DEPT-006 |
| Scope | Trace the full-suite failures to their origin commit and fix only test-isolation defects, without weakening a product rule, schema, migration or database safety check |
| Files changed | `tests/integration/data-exchange.test.ts`, `tests/integration/pacs.test.ts`, `tests/integration/support.ts`, `tests/integration/billing.test.ts`, `ENHANCEMENTS.md`, this log, `docs/implementation/ENHANCEMENTS_CONTROLLED_REMEDIATION_REPORT.md`, `docs/implementation/ENHANCEMENTS_PHASE_READINESS_MATRIX.md` |
| Migration | None. No schema change; the local synthetic `medveris_test` database was reset with the guarded `db:reset:synthetic -- --yes` to obtain a clean baseline |
| Origin | Commit `0b3bc72` added the `patientNumber` export column and the hard stop on registering a patient with identical identity details. Test fixtures that reused one identity, or a millisecond-resolution name, then failed: `data-exchange` (1, stale header), `pacs` (12, cascading from one reused family name), and `reliability` (1, concurrent `Date.now()` names). Separately, `billing.test.ts` approved a plan version renaming shared code `advanced` to `Advanced`, which the immutable plan catalogue then served to `subscription-checkout` (the documented baseline failure) |
| Tests | With the working tree stashed, the same files failed identically at `141ccd5`, proving the failures pre-dated this work. After the fixes: `npm test` 136 files, 1,162 tests passed, exit `0`, from a freshly seeded synthetic database; `npm run typecheck`, `npm run lint` and `git diff --check` passed |
| Security | No product rule, schema, migration, RLS policy or database safety check was changed to make a test pass. The duplicate-registration hard stop and the immutable plan catalogue stay intact; only fixtures and expectations changed. No secret, patient data or enforcement flag was added |
| Commit | The `test(integration)` commit on this branch; its hash is reported at hand-off |
| Status | Every full-suite failure is fixed at its origin, and the suite passes locally on a fresh synthetic database |
| Blockers | Hosted CI evidence; repeated runs on one long-lived synthetic database still exhaust the migration 161 prefix space and drift seat-capacity expectations, which is a test-isolation limit rather than a phase result |
| Next step | Obtain a hosted CI run on a fresh database; treat prefix sizing as part of DEC-07 rather than a test fix |

### Step ENH-000 — Record owner decisions

| Field | Required information |
|---|---|
| Roadmap phase | 0 |
| Scope | Record the project owner's 2026-12-05 approval of DEC-01–06 and DEC-08–10 recommendations; DEC-07 deferred; ship as pull request only |
| Files changed | `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md` |
| Commit | `d564476` |
| Status | Recorded; role-specific sign-off fields remain open; no hosted operation authorized |

### Step ENH-003 — Patient workspace and discovery (Phase 3)

| Field | Required information |
|---|---|
| Scope | Purpose-bound discovery with role-checked purposes, projection, rate limit and audit; key resolution through the merge chain; role-composed workspace with merged-key redirect; web pages |
| Migration | None. No identifier schema, generator, backfill or alias migration (DEC-07 deferred) |
| Tests | `tests/unit/patient-workspace-domain.test.ts` 11, `tests/integration/patient-workspace.test.ts` 10 passed |
| Commit | `143c609` |

### Step ENH-004 — Universal facility-care billing (Phase 4)

| Field | Required information |
|---|---|
| Scope | DEC-05 A terms and service periods, DEC-10 A canonical invoice per pharmacy sale, document sequences, immutable receipt/invoice snapshots, expiring share links, ageing/statement/reconciliation, recurring-care agreements and overdue reminders in jobs |
| Migration | `175_universal_care_billing.sql`, additive, applied to local `medveris_test` only |
| Switch | `FEATURE_UNIVERSAL_BILLING`, default off; a flags-off control harness proves legacy behaviour |
| Tests | `tests/unit/care-billing-examples.test.ts` 20, `tests/integration/universal-billing.test.ts` 11 passed; billing regression suites 43 passed |
| Commit | `00f17b4` |

### Step ENH-005 — Six-area navigation step 1 (Phase 5)

| Field | Required information |
|---|---|
| Scope | DEC-06 A step 1: six areas composed over unchanged destinations, `/areas/:area` landings, `/home` alias, route matrix |
| Switch | `FEATURE_SIX_AREA_NAVIGATION`, default off |
| Tests | `tests/unit/nav-six-area-parity.test.ts` 17 passed; Playwright `tests/e2e/enhancement-surfaces.spec.ts` 3 passed (Chromium, local); `npm run build:web` passed |
| Commit | `837ebb6` |

### Step ENH-006 — Canonical authorization decision point (Phase 6)

| Field | Required information |
|---|---|
| Scope | Route resolver over the existing matrix, 17 legacy bindings and 3 exemptions for 100% route coverage, off/shadow/enforce middleware |
| Switch | `AUTHZ_ENFORCEMENT`, default `off`; responsibility enforcement untouched and off |
| Tests | `tests/unit/authz-route-coverage.test.ts` 10, `tests/unit/authz-matrix.test.ts` 30, `tests/integration/authz-enforcement.test.ts` 4 passed |
| Deferred | `app.has_permission` / `app.in_scope` SQL helpers (no consuming RLS policy yet) |
| Commit | `18fac2f` |

### Step ENH-007 — Release-readiness record (Phase 7)

| Field | Required information |
|---|---|
| Scope | Release record, roadmap status, this log; no deployment |
| Tests | Fresh synthetic DB: `npm test` 143 files / 1,247 tests passed; `npm run typecheck` and `npm run lint` exit 0. The first run on the long-lived DB failed 11 tests with migration 161 prefix exhaustion (see DEPT-006); the guarded local reset cleared it |
| Status | Not released. Blocked on hosted CI, synthetic staging, monitoring, shadow soak, finance sign-off and named role sign-offs |

## Implementation rules

- Preserve `tests/unit/e2e-env.test.ts` unchanged in implementation commits.
- Use one commit per completed implementation step.
- Do not run or prepare migrations outside the active checkout without an explicit step authorization.
- Do not apply patient identifier backfills or modify identifier generation.
- Do not enable route authorization enforcement without shadow parity and recorded approval.
- Do not deploy, merge, or perform production/staging operations.
