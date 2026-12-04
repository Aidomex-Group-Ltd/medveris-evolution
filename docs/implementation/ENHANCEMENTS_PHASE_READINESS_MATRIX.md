# Enhancements — phase readiness and dependency matrix

- **Specification:** [`ENHANCEMENTS.md`](../../ENHANCEMENTS.md)
- **Decision register:** [`PHASE0_ENHANCEMENTS_DECISION_LOG.md`](../architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md)
- **Phase 1 review record:** [`PHASE1_RBAC_ACCEPTANCE_REVIEW.md`](../security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md)
- **Implementation log:** [`ENHANCEMENTS_IMPLEMENTATION_LOG.md`](./ENHANCEMENTS_IMPLEMENTATION_LOG.md)
- **Prepared:** 2026-12-04
- **Scope:** Local evidence only. Nothing here authorizes a merge, push, hosted migration, backfill,
  deployment, staging or production operation.

Column definitions:

- **Engineering:** whether source, schema and migrations for the phase's documented scope exist.
- **Local tests:** local synthetic `medveris_test` runs on this branch. Focused suites only; the full
  repository/release suite was not run.
- **CI evidence:** a completed GitHub Actions run for this branch. None exists; see the note below.
- **Independent review:** Security/Product/Clinical sign-off. All pending.
- **Product decisions:** DEC-01–DEC-10. Only DEC-03 has an engineering direction with sign-off pending;
  DEC-07 is deferred.
- **Staging / Production:** not attempted and not authorized at any phase.

## 1. Readiness matrix

| Phase | Engineering | Local tests | CI evidence | Independent review | Product decisions | Staging | Production | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| 0 — Governance, approvals and baseline | Decision register, decision briefs and assumption crosswalk prepared | Documentation only; Phase 0 suite baseline recorded at `38841f9` (1 pre-existing integration failure) | Not evidenced for this branch | Not applicable until decisions are signed | **DEC-01–10 pending; DEC-07 deferred; DEC-03 engineering direction selected, role sign-off pending** | Not attempted | Not attempted | Named owner decisions, evidence per decision, unverified "Tom Developer" delegation claim |
| 1 — RBAC and responsibility foundation | Shadow catalog, mapping, projection, persistence, lifecycle, expiry, `/me` capabilities, access review, contextual parity and database scope containment implemented. Enforcement off | 8 unit files, 77 tests; `responsibility-shadow-rls` 2; `rbac-scope-containment` 3; `content` 7 — all passed | Not evidenced | **Pending for RBAC-REV-01–09** (reviewer package prepared) | Blocked by DEC-01/02; designation deferral accepted for Phase 1 scope | Not attempted | Not attempted | Independent reviewer names/outcomes; DEC-01/02; no enforcement conversion (Phase 6) |
| 2 — Departmental requests | Request model, API/lifecycle, authoritative `department_id` queues, legacy `/work-queues/:department` compatibility, escalation sweep, outbox dispatch, inbox delivery and recipient selection implemented; journey in `tests/e2e` | Integration 16 tests (3 + 10 + 1 + 2) and unit 8 tests passed; department journey passed locally in Chromium (1 test, 39.6s); discovery verified | Configured, not evidenced (no run on this branch) | Pending (Phase 1 review is its documented prerequisite) | DEC-03 engineering direction; Clinical/Operations/Security sign-off pending | Not attempted | Not attempted | Phase 1 formal acceptance; DEC-03 sign-off; hosted CI execution of the journey |
| 3 — Patient identity, discovery and workspace | Existing MVS identifier slice only (migration 161 unchanged). No patient workspace, `/patients/discover`, consent/proxy/break-glass, visibility matrix or merge redirects | Identifier slice tests exist elsewhere (`MVS_PATIENT_IDENTIFICATION.md`); no Phase 3 workspace/discovery tests | Not evidenced | Not started | **Blocked by DEC-07 (deferred) and DEC-08 (pending)** | Not attempted | Not attempted | DEC-07/08; identifier-dependent work is prohibited while deferred |
| 4 — Universal billing | Legacy invoices, invoice items, payments, refunds, pharmacy POS, claims, registration billing and separate SaaS subscriptions exist in migrations `019`–`157`. No invoice terms/service periods, financial accounts, payer scope, receipt snapshots, PDFs, expiring share links or document numbering | Legacy billing suites exist; no Phase 4 term/proration/ageing/reconciliation suites | Not evidenced | Not started | **Blocked by DEC-05, DEC-09, DEC-10** | Not attempted | Not attempted | Finance/Legal decisions; one canonical engine design |
| 5 — UI consolidation | Not started: `apps/web/src/lib/nav.ts` still defines 14 sections; no six-area model, composed workspaces or redirect matrix | Existing responsive/nav parity tests only | Not evidenced | Not started | **Blocked by DEC-06** (depends on DEC-04) | Not attempted | Not attempted | DEC-06 and DEC-04; Phases 2–4 stable |
| 6 — Authorization enforcement and interoperability | Not started: no `app.has_permission`, no `app.in_scope`, no RBAC enforcement flag; route/RLS conversion is explicitly disabled. FHIR mapping/router and DICOMweb surfaces exist | Existing FHIR/terminology integration tests; no enforcement-coverage suite | Not evidenced | Not started | Requires DEC-01/02 outcomes | Not attempted | Not attempted | Shadow parity approval, 100% protected-route coverage, RLS conversion, steward-approved terminology mappings |
| 7 — Staging and release readiness | Not started. Deploy/rollback/restore scripts and workflows exist but have not been exercised for this branch | Not started | Not evidenced | Not started | Requires Phases 1–6 exit evidence | **Not authorized** | **Not authorized** | Every earlier phase gate; separate staging and production authorization |

## 2. Evidence status vocabulary

| Term | Meaning in this document |
|---|---|
| Configured | The workflow or script exists and would run the check (for example `.github/workflows/ci.yml` runs `npm run test:e2e` over `tests/e2e`). |
| Executed locally | A command was run in this worktree against the local synthetic `medveris_test` database, with its exit code recorded. |
| Discovered | `playwright test --list` collected the test without executing it. 49 tests in 12 files on 2026-12-04. |
| Pending | No evidence exists yet, and only an authorized person or environment can produce it. |

Local execution, discovery and configuration are never reported as CI, staging or production evidence.

## 3. CI evidence note (Block 2)

- **Configured:** `.github/workflows/ci.yml` runs on `push` and `pull_request` with a PostgreSQL 14
  service, defines every required E2E variable (`APP_ENV`, `APP_ORIGIN`, `DEV_SHOW_TOTP_SECRETS`,
  `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `JOBS_DATABASE_URL`, `SESSION_SECRET`,
  `MFA_ENCRYPTION_KEY`, `AUDIT_SIGNING_KEY`, `AUDIT_SIGNING_KEY_ID`, `TERMINOLOGY_MODE`), runs
  `npm ci`, `db:setup`, `db:migrate`, `db:seed`, `lint`, `typecheck`, `npm test`, `smoke:workers`,
  installs Chromium, runs `npm run test:e2e`, then `npm run build`, and uploads `test-results/` with
  `if: always()`.
- **Coverage:** `testDir` is `tests/e2e` and the project list is `chromium`, so
  `tests/e2e/department-requests.spec.ts` is part of `npm run test:e2e`; no `testIgnore`, tag or grep
  filter excludes it. The workflow needs no extra step for this journey.
- **Run evidence:** `gh run list --workflow=ci.yml` shows runs for `master` and
  `fix/ci-plan-name-test` only. **No run exists for `feat/enhancements-implementation`.** CI execution
  for this branch is therefore **pending external evidence**, not passed. It was not triggered from
  here, because pushing is out of scope.
- **Known CI-side risks to watch on the first run:** `APP_ORIGIN` in the workflow is
  `http://localhost:5173`, while the Playwright `baseURL` defaults to `http://127.0.0.1:5174`; both are
  loopback so `assertTestDatabase` accepts them, but the API origin header and the web origin differ.
  This is pre-existing and is not changed here, because no failed run proves a defect.

## 4. Dependency map

Arrows read "must complete before":

```
Phase 0 decisions (DEC-01..DEC-10, DEC-03 role sign-off)
        │
        ├── DEC-01/02 ──▶ Phase 1 independent review sign-off ──▶ Phase 1 formal acceptance
        │                                    │
        │                                    └──▶ (Phase 1 formal acceptance) ──▶ Phase 2 acceptance
        ├── DEC-03 sign-off + approved department catalogue ──▶ hosted routing/department migration (not Phase 2 engineering)
        ├── DEC-04 ──▶ DEC-06 ──▶ Phase 5
        ├── DEC-07 (deferred) + DEC-08 ──▶ Phase 3 identifier/workspace/alias work
        ├── DEC-05/09/10 ──▶ Phase 4 finance schema and workflows
        └── Phases 1–6 exit evidence ──▶ Phase 7 staging rehearsal ──▶ separate production authorization
```

| Gate | Must be complete before | Why |
|---|---|---|
| DEC-01 and DEC-02 | Phase 1 formal acceptance; any further authority-model change | The authority source of truth is undecided; only shadow data exists |
| Phase 1 independent review (RBAC-REV-01–09) | Phase 1 formal acceptance; Phase 2 acceptance beyond engineering | Review is the documented prerequisite for Phase 2 authorization work |
| DEC-03 Clinical/Operations/Security sign-off with an approved catalogue | Any hosted department routing or catalogue migration | Engineering direction exists, but production routing is not approved |
| DEC-04 then DEC-06 | Phase 5 navigation migration | The workspace route and primary IA must be fixed first |
| DEC-07 and DEC-08 | Any new identifier schema, generator, backfill, alias migration, or identifier-dependent Phase 3 work | DEC-07 is deferred; migration 161 must stay unchanged |
| DEC-05, DEC-09 and DEC-10 | Phase 4 finance schema, accounts, terms and POS policy | Billing terms, payer scope and anonymous-sale policy are undecided |
| DEC-01/02 outcomes and approved parity evidence | Phase 6 route/RLS enforcement | Enforcement must never run on unreviewed shadow state |
| Phases 1–6 exit evidence and a release record | Phase 7 staging rehearsal, then production authorization | Phase 7 authorizes no production change by itself |

## 5. Full-suite result on this branch

`npm test` on 2026-12-04 from a freshly seeded synthetic `medveris_test`: **136 files, 1,162 tests
passed, exit `0`**.

The first run reported 13 failures in two files, reproduced identically at `141ccd5` with the working
tree stashed. Their origin was commit `0b3bc72` (tenant-scoped MVS patient identifier, which also added
the duplicate-registration hard stop), so every fix is test-only:

| File | Failures | Nature and fix |
|---|---|---|
| `tests/integration/data-exchange.test.ts` | 1 | Stale CSV header (gained `patientNumber` in `0b3bc72`); expected header updated, and the formula-injection patient gets a unique suffix so a repeated run does not trip the duplicate guard |
| `tests/integration/pacs.test.ts` | 12 | One family name reused for three patients, now refused; each study gets its own patient, and the second-study case reuses the linked patient |
| `tests/integration/reliability.test.ts` | 1 | `support.ts` default name used `Date.now()`; concurrent registrations now use a UUID suffix |
| `tests/integration/subscription-checkout.test.ts` | 1 | `billing.test.ts` approved a plan version renaming shared code `advanced` to `Advanced`; the fixture now uses the approved `Professional` name |

Repeated runs against one long-lived synthetic database eventually exhaust the tri-letter facility
prefix space from migration 161 and drift seat-capacity expectations. That is a test-isolation limit of
the disposable database, not a phase result: a guarded `npm run db:reset:synthetic -- --yes` restores a
green run. Prefix sizing belongs to DEC-07 and was not changed.

## 6. Items deliberately outside this roadmap

Historical production-readiness findings (hosted CI never executed for older branches, PITR/restore
rehearsals, staging credential gaps, provider live-access questions, and the pre-existing phase 0
`subscription-checkout` "Advanced"/"Professional" failure) are recorded in their own reports and are
**not** counted as ENHANCEMENTS phase results. They are tracked where they belong — for example
`docs/implementation/GAP_MATRIX.md`, `docs/operations/`, and `docs/refactor/` — and are excluded here
unless the roadmap explicitly names them.
