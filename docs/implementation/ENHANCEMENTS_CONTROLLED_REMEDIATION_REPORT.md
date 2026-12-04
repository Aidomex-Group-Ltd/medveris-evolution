# Enhancements — controlled remediation report

- **Specification:** [`ENHANCEMENTS.md`](../../ENHANCEMENTS.md)
- **Worktree:** `/home/aidomex/medveris/.worktree/enhancements-implementation`
- **Branch:** `feat/enhancements-implementation`
- **Starting commit:** `141ccd5f8ea6125cc3d7d56760eff63577180e46`
- **Final commit:** the latest commit on this branch — `test(e2e): let Playwright discovery run without E2E secrets and reconcile evidence`. Its exact hash is reported at hand-off: a commit cannot embed its own hash without changing it.
- **Date:** 2026-12-04
- **Scope:** Investigation, safe engineering fixes and reviewer-ready evidence. No merge, push, deploy,
  hosted migration, backfill or production/staging data change was performed.

## 1. Safety constraints honoured

| Constraint | Status |
|---|---|
| Merge / push / pull request | Not performed |
| Staging or production deployment | Not performed |
| Hosted migration or backfill | Not performed |
| Production/staging data change | Not performed |
| Patient identifier generation / migration 161 / identifier backfill | Untouched |
| Route authorization or RLS enforcement from shadow state | Still disabled |
| Invented approvals or sign-offs | None; every approval field is blank and `Pending` |
| Real patient data or production credentials in tests | None; synthetic data only |
| Removed or weakened database safety checks | None; `assertTestDatabase` unchanged |
| Pre-existing modification in the main worktree (`tests/unit/e2e-env.test.ts`) | Preserved, untouched |

## 2. Technical remediation

### Blocker A — Playwright discovery required database credentials

- **Original problem:** `npx playwright test --list --project chromium` exited `1` before listing a
  single test with `Error: No .env.test file found and required E2E variables are not fully provided …
  Missing: APP_ORIGIN, DATABASE_URL, MIGRATION_DATABASE_URL, JOBS_DATABASE_URL, SESSION_SECRET,
  MFA_ENCRYPTION_KEY, AUDIT_SIGNING_KEY, AUDIT_SIGNING_KEY_ID, TERMINOLOGY_MODE`.
- **Root cause:** `playwright.config.ts` called `await loadE2eEnv()` at module import. Playwright loads
  and evaluates the config for every command, including `--list`, and `loadE2eEnv` both requires every
  variable and runs `assertTestDatabase` for all three database URLs. Discovery therefore demanded a
  database and secrets even though it starts no server and opens no connection.
- **Files changed:** `playwright.config.ts`, `tests/e2e/env.ts`,
  `tests/unit/e2e-env-discovery.test.ts` (new).
- **Fix:** `loadE2eEnv` gained an explicit `LoadE2eEnvOptions { validate?: boolean }` whose default is
  `true`, so existing callers keep the strict behaviour. When `validate` is `false` it still loads
  `.env.test`, still sets the test-only defaults (`APP_ENV=test`, `DEV_SHOW_TOTP_SECRETS=true`,
  `API_PORT`) and still returns `loadedEnvFile`, but it returns instead of throwing on missing
  variables and does not run `assertTestDatabase`. The config passes
  `{ validate: !process.argv.includes("--list") }`; `--list` is Playwright's only report-only
  command, and `program.js` confirms it is the only such flag.
- **What was deliberately not done:** `loadE2eEnv` is not disabled, `assertTestDatabase` is not
  bypassed or weakened, and no fake production-like credentials were added.
- **Tests executed:**
  - `npx playwright test --list --project chromium` → 49 tests in 12 files, exit `0` (was exit `1`).
  - `npx playwright test tests/e2e/department-requests.spec.ts --list --project chromium` → 1 test in
    1 file, exit `0`.
  - `npx vitest run --config vitest.config.ts tests/unit/e2e-env.test.ts tests/unit/e2e-env-discovery.test.ts`
    → 2 files, 7 tests passed (`e2e-env.test.ts` unchanged: 4; new discovery file: 3).
  - Strict path re-checked with `.env.test` moved aside: `npx playwright test --project chromium
    tests/e2e/smoke.spec.ts` exited `1` at config load with the full `Missing: …` list, so a real run
    still requires every variable.
  - `npm run typecheck`, targeted ESLint, `git diff --check` → passed.
- **Remaining limitations:** discovery is verified, but no browser run and no hosted CI run was
  performed in this step. `--project` is variadic, so `--project chromium <spec>` misreads the spec as
  a project name; the spec must precede `--project`.

### Blocker B — Phase 2 CI evidence

- **Finding:** the department journey is discoverable (`department-requests.spec.ts:85`) and part of the
  full suite (49 tests / 12 files). The CI workflow already covers it: PostgreSQL 14 service, every
  required E2E variable, `db:setup`/`db:migrate`/`db:seed`, `lint`, `typecheck`, `npm test`,
  `smoke:workers`, Chromium install, `npm run test:e2e`, `build`, and `test-results/` upload with
  `if: always()`. `testDir` is `tests/e2e` with a single `chromium` project and there is no
  `testIgnore`, tag or grep exclusion.
- **No unnecessary workflow steps were added.**
- **Genuine configuration issue found:** none proven. `APP_ORIGIN` (`http://localhost:5173`) differs
  from the Playwright `baseURL` default (`http://127.0.0.1:5174`); both are loopback, so the database
  safety guard is unaffected. This is pre-existing and is not changed without a failed run proving a
  defect.
- **CI execution status:** `gh run list --workflow=ci.yml` shows runs for `master` and
  `fix/ci-plan-name-test`; there is **no run for `feat/enhancements-implementation`**. Hosted CI
  evidence for this branch is **pending**. CI was not triggered, because pushing is out of scope.

### Blocker C — Roadmap and evidence reconciliation

- `ENHANCEMENTS.md` no longer claims the department journey was not executed: the Phase 2 exit criterion
  now records the local Chromium pass (1 journey, 39.6s, 2026-12-04), verified discovery, and pending
  hosted CI and staging verification.
- The "CI wiring for the journey is still required" statement became "CI is configured and runs the full
  suite; discovery is verified; no hosted CI run against this branch is evidenced".
- The Phase 2 API-step note now says the UI was not yet rendered *at that step*, pointing to the later
  `DEPT-004` execution rather than implying it never ran.
- "Missing tests" and "Tests not yet executed" now distinguish local pass from hosted CI and staging.
- A new verification block records the exact discovery commands, counts and exit codes, including the
  variadic `--project` pitfall.
- The implementation log's `DEPT-004` commit placeholder (`DEPT-004`) became the real commit
  `141ccd5`; its "CI scheduling of the journey" blocker became "hosted CI execution", because CI
  scheduling already exists; `DEPT-003` cross-references the later local execution.
- Counts and dates: Phase 1 unit evidence was re-run on 2026-12-04 and now records 8 files / 77 tests
  (superseding the 69-test figure measured at `3f698cf`), with 2 + 3 integration and 7 `content`
  tests. The Phase 0 baseline at `38841f9` and its known `subscription-checkout` failure are unchanged
  and explicitly historical.

### Blocker D — Phase 1 independent RBAC review

- `docs/security/PHASE1_RBAC_ACCEPTANCE_REVIEW.md` now carries a reviewer-ready evidence package for
  RBAC-REV-01–09 with, per criterion: criterion, implemented behaviour, source files, migrations,
  tests, existing local results, known limitations, the exact question needing reviewer confirmation,
  required reviewer role, blank name, blank date, `Outcome: Pending`, and blank findings, plus a blank
  sign-off table per role.
- No reviewer name, role-holder, date or outcome was invented. Enforcement stays disabled; no shadow
  record authorizes or denies a clinical route.

### Blocker E — Outstanding product and architecture decisions

- `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md` now includes a decision brief for
  DEC-01–DEC-10 with the statement, why it matters, options, advantages/disadvantages, clinical/
  security/privacy/financial/operational consequences, implementation consequences per option, an
  explicitly-labelled engineering recommendation, required approving roles, blank approval fields and
  whether it blocks a later phase.
- DEC-03 keeps the selected engineering direction (`department_id` authoritative, `routing_code`
  compatibility metadata) and is explicitly **not** represented as fully approved.
- DEC-07 stays deferred; migration 161 and identifier backfills are untouched.

### Blocker F — Phase 2 engineering completeness

- Audited the request API/lifecycle, authoritative routing, department queue authorization,
  department-only transitions, escalation sweep, outbox dispatch, recipient selection, notification
  privacy and migrations `171`–`174`.
- **One genuine gap:** the documented exit criterion "Due/overdue/escalation behavior is
  deterministic" and the department-only transition rule had integration and E2E coverage but no unit
  coverage of the pure domain helpers.
- **Fix:** `tests/unit/department-requests-domain.test.ts` (new, 8 tests) covers the transition matrix,
  terminal immutability, department-vs-requester authority, the in-progress cancellation refusal,
  overdue evaluation (open/terminal, missing and invalid due dates, string and `Date` inputs) and the
  escalation window including the default and an explicit window.
- **Privacy:** notification title/body carry routing code, priority and due time only — no patient
  identifier, name or free-text clinical content.
- **Results:** the new unit file 8 tests passed; `department-requests` 3, `department-requests-api` 10,
  `department-escalation` 1 and `department-escalation-notifications` 2 integration tests passed.
- No duplicate implementation was added and no notification payload was widened.

### Blocker G — Phases 3–7 readiness

- `docs/implementation/ENHANCEMENTS_PHASE_READINESS_MATRIX.md` (new) classifies every phase requirement
  as implemented and locally verified, implemented but unverified, not implemented, blocked by a pending
  decision, or requiring staging/production authorization, with an explicit dependency map.
- Verified against the codebase: `apps/web/src/lib/nav.ts` still defines 14 sections (Phase 5 not
  started); no `/patients/:publicId/workspace` or `/patients/discover` route exists (Phase 3 not
  started); no invoice-term, service-period or financial-account schema exists (Phase 4 not started);
  `app.has_permission` and `app.in_scope` do not exist and no RBAC enforcement flag exists (Phase 6 not
  started); the billing enforcement flag is unrelated and defaults to `notify`.
- No phase was marked complete because its source exists, and nothing was deployed, migrated or
  backfilled.

## 3. Human approval register

Every row below needs an authorized person. All fields are blank or `Pending`; nothing is approved.

| Item | Required approving role(s) | Evidence they need to inspect | Status |
|---|---|---|---|
| DEC-01 authority model | Product, Security, Clinical | Decision brief DEC-01; RBAC-REV-01/02 evidence | Pending |
| DEC-02 assignment and scope model | Product, Security, Clinical | Decision brief DEC-02; RBAC-REV-03/04/09 | Pending |
| DEC-03 department routing (engineering direction selected) | Clinical, Operations, Security | Decision brief DEC-03; migration 171; `department-requests-api.test.ts`; `department-requests.spec.ts`; approved production department catalogue | Role sign-off Pending |
| DEC-04 patient workspace route/key | Product, Clinical, Privacy | Decision brief DEC-04; route inventory | Pending |
| DEC-05 care billing terms | Finance, Product, Legal | Decision brief DEC-05; accounting examples | Pending |
| DEC-06 primary navigation | Product, UX, Clinical/Operations | Decision brief DEC-06; route inventory and parity plan | Pending |
| DEC-07 patient identifier format | Product Owner, Clinical Safety, Security/Privacy, MPI/Interop | Decision brief DEC-07; privacy/migration/interop assessment | Deferred |
| DEC-08 identifier alias policy | Product, MPI/Interop, Privacy | Decision brief DEC-08; alias/merge tests | Pending |
| DEC-09 financial account scope | Finance, Product, Legal | Decision brief DEC-09; reconciled examples | Pending |
| DEC-10 anonymous pharmacy sale policy | Finance, Legal/Compliance, Clinical | Decision brief DEC-10; facility policy and audit requirements | Pending |
| RBAC-REV-01–09 Phase 1 acceptance | Security (01,02,03,05,06,08,09), Product (04,06,07), Clinical (03,07), Operations (08) | Reviewer package in `PHASE1_RBAC_ACCEPTANCE_REVIEW.md` and the cited tests | Pending |
| Hosted CI run for this branch | Repository/CI owner | GitHub Actions run for `feat/enhancements-implementation` | Pending |
| Staging verification | Release owner, Operations | Phase 7 evidence on synthetic staging | Not authorized |
| Production authorization | Production owner | Phase 7 release record | Not authorized |

## 4. Verification summary

| Check | Command | Result |
|---|---|---|
| Playwright discovery, full project | `npx playwright test --list --project chromium` | 49 tests in 12 files, exit `0` |
| Playwright discovery, journey | `npx playwright test tests/e2e/department-requests.spec.ts --list --project chromium` | 1 test in 1 file, exit `0` |
| Discovery regression | `npx vitest run --config vitest.config.ts tests/unit/e2e-env.test.ts tests/unit/e2e-env-discovery.test.ts` | 2 files, 7 tests passed |
| Phase 2 domain unit | `npx vitest run --config vitest.config.ts tests/unit/department-requests-domain.test.ts` | 8 tests passed |
| Phase 1 unit evidence | 8 authz/responsibility unit files | 8 files, 77 tests passed |
| Phase 1 integration | `responsibility-shadow-rls`, `rbac-scope-containment`, `content` | 2 + 3 + 7 tests passed |
| Phase 2 integration | `department-requests`, `department-requests-api`, `department-escalation`, `department-escalation-notifications` | 3 + 10 + 1 + 2 tests passed |
| Full local suite | `npm test` | **136 files, 1,162 tests passed, exit `0`** — from a freshly seeded synthetic `medveris_test` |
| Typecheck | `npm run typecheck` | Passed |
| Lint | `npm run lint` (full) plus targeted ESLint on changed files | Passed |
| Whitespace | `git diff --check` | Passed |

### Full-suite failures: origin review and fixes

The first full run on the untouched branch reported 13 failures in two files. With this task's
changes stashed (`git stash push -u`), the same files failed identically at `141ccd5`, proving they
predated the remediation. Their origin was then traced to commit `0b3bc72`
(`feat(patients): add tenant-scoped MVS patient identifier`), which added both the `patientNumber`
export column and the hard stop on registering a second patient with identical identity details.

| Failure | Origin | Fix |
|---|---|---|
| `data-exchange.test.ts`: CSV header expected `patientId,givenName,…` | The header gained `patientNumber` in `0b3bc72`; the test was last changed in `56ce052` | Expected header updated to the real column order. The formula-injection patient now carries a unique suffix (`=2+2 <uuid8>`) so a repeated run on the same synthetic database does not trip the duplicate guard, while the leading `=` and the `'=2+2` escaping assertion are unchanged |
| `pacs.test.ts`: 12 failures — `409 possible_duplicate_patient`, then `Endpoint not found` | The journey reused one family name for three separate patients, which `0b3bc72` now correctly refuses; the cascading `404`s hit `/studies//…` because `studyId` stayed empty | Each independent study now gets its own patient identity. The “same PACS study to a second Medveris study” case builds a second study for the **same** patient, so it reaches the unique-link guard instead of failing on demographics |
| `reliability.test.ts`: concurrent admission got `409` | `support.ts`'s default patient name used `Synthetic${Date.now()}`, so two registrations in the same tick produced identical identity details | Default name now uses `crypto.randomUUID()`, so concurrent registrations are distinct |
| `subscription-checkout.test.ts`: expected plan name `Professional`, received `Advanced` (the documented Phase 0 baseline failure) | `billing.test.ts` drafts and approves a plan version for the shared internal code `advanced` under the display name `Advanced`; the latest approved version is what every later file is served, and approved versions are immutable (`subscription_plans_guard`), so the fixture permanently renamed the shared catalogue for the rest of the run | The fixture now uses the approved catalogue name `Professional` (migrations 035/102), and its disclosure assertion follows |

Two further properties were observed and are **not** treated as product defects:

- The remaining failures narrowed to one as each fix landed, so the changes were kept test-only; no
  product behaviour, schema, migration or safety check was altered to make a test pass.
- Running the full suite repeatedly against one synthetic database eventually exhausts the tri-letter
  facility prefix space in migration 161 (`No unique facility prefix is available for …`), and seat
  capacity expectations drift. Both are test-isolation limits of a long-lived synthetic database, not
  regressions: `npm run db:reset:synthetic -- --yes` (guarded to `medveris_dev`/`medveris_test`,
  disabled in production) restores a green run. Namespace sizing is DEC-07 territory and was not touched.

Not run, and not claimed: any browser E2E execution in this session (the department journey's local
Chromium pass happened before this commit), hosted CI, staging or production verification, hosted
migrations and backfills.

## 5. Git report

| Field | Value |
|---|---|
| Branch | `feat/enhancements-implementation` |
| Starting commit | `141ccd5f8ea6125cc3d7d56760eff63577180e46` |
| Final commit | Latest commit on this branch, `test(e2e): let Playwright discovery run without E2E secrets and reconcile evidence` (hash reported at hand-off) |
| Commits ahead of `origin/master` | 38 (was 37 at start) |
| Files changed | 10 (6 modified, 4 added) |
| Worktree state | Clean after the commit; the untracked local `.env.test` created for verification is gitignored |
| Push / merge / deploy / migration | None — no push, merge, hosted migration, backfill or deployment occurred |
