# MEDVERIS — Final Forensic Audit

**Status:** Closed — evidence captured, blockers classified, staging-gating blockers remediated, staging deployment prerequisites documented.
**Audit date:** 2026-11-28
**Auditor:** Buffy (Codebuff), acting as lead software architect / senior full-stack engineer / Cloudflare Workers specialist / database-and-reliability engineer / security auditor / release engineer for MedVeris.
**Scope:** Repository, application, database, authentication, authorization, healthcare-workflow, frontend/API, and staging-gating forensic inspection for the branch `release/optional-licence-documentation-20261127`.

---

## 1. Executive summary

MedVeris is a mature, deliberately secure multi-tenant healthcare platform implemented as a Cloudflare Workers application backed by PostgreSQL through Hyperdrive, with transactional outbox jobs, Durable Objects, R2 storage, and a blue-green staging/production deploy model.

The forensic audit found:

- **No P0 production-safety defects.**
- **No verified P1 code defect in the current branch.** The only P1-class findings are **staging-environment provisioning gaps**, not code bugs.
- **Code-gating blockers that were safely remediated:** a lint failure caused by stale `eslint-disable` directives in the generated `worker-configuration.d.ts`.
- **All independent verification checks pass:** lint, typecheck, tests, build, and the Wrangler staging dry-run package/packaging check.
- **Production was not touched.** No migration, deploy, secret upload, or production configuration change occurred during this audit.

The release can proceed to a **controlled staging release** once the external staging infrastructure prerequisites are satisfied.

---

## 2. Audit scope

### 2.1 What was inspected

| Area | Evidence |
|---|---|
| Git baseline and working tree | `git status`, `git log`, `git remote`, branch/HEAD/upstream, untracked files |
| Toolchain | Node v22.22.3, npm 10.9.8, Wrangler 4.164.0, Cloudflare account `6337ed24a5f8ff4ec3f74517a55a7e6b` |
| Configuration | `wrangler.jsonc`, `package.json`, `scripts/staging-gate.mjs`, `scripts/staging-deploy.mjs`, `scripts/staging-release.mjs` |
| Worker entry points and support modules | `worker.ts`, `server.ts`, `worker-support.ts`, `db-health.ts` |
| Auth/authz | `apps/api/src/auth/middleware.ts`, `apps/api/src/lib/authorization.ts`, `apps/api/src/lib/platform-roles.ts`, `packages/authz/src/permissions.ts`, `packages/domain/src/index.ts` |
| Database and data integrity | `packages/db/src/index.ts`, `packages/db/src/routing.ts`, `packages/db/src/shards.ts`, `packages/db/src/shard-ops.ts`, migrations `147`–`150` and their rollbacks, relevant earlier migrations referenced by the current code |
| Jobs and queues | `apps/jobs/src/queue.ts`, `apps/jobs/src/cycle.ts` |
| Audit and errors | `apps/api/src/lib/audit.ts`, `apps/api/src/lib/errors.ts` |
| Facility policy and drugshop workflow | `apps/api/src/lib/facility-policy.ts`, `packages/domain/src/facility-experience.ts`, `packages/domain/src/facility-classification.ts`, `apps/api/src/routes/pharmacy.ts`, `apps/api/src/routes/pharmacy-pos.ts`, `apps/api/src/routes/facility-experience.ts`, `apps/api/src/routes/global-catalogue.ts`, `apps/api/src/routes/inventory.ts` |
| Frontend and API integration | `apps/web/src/App.tsx`, `apps/web/src/components/ProtectedRoute.tsx`, `apps/web/src/components/AppShell.tsx`, `apps/web/src/lib/nav.ts`, `apps/web/src/pages/DrugshopDashboardPage.tsx`, `apps/web/src/pages/PriceListManagerPage.tsx` |
| CI/CD | `.github/workflows/ci.yml`, `.github/workflows/deploy-staging.yml`, `.github/workflows/deploy-production.yml` |
| Scripts parse and secret files | Node parse checks on staging scripts; local staging secret files verified present, correctly named, mode `600`, owned by the current operator |

### 2.2 What was verified by running commands

| Check | Command | Exit |
|---|---|---|
| Lint | `npm run lint` | `0` |
| Typecheck | `npx tsc --noEmit` | `0` |
| Tests | `npm test` | `0` (114 test files, 1037 tests) |
| Build | `npm run build` | `0` |
| Staging dry-run packaging | `npx wrangler deploy --dry-run --env staging` | `0` |
| Staging script parse | `node --check scripts/staging-gate.mjs`, `scripts/staging-deploy.mjs`, `scripts/staging-release.mjs` | all `0` |

### 2.3 What was deliberately not done during this audit

- No migration was applied to staging or production.
- No Worker was deployed to staging or production.
- No staging or production secret was uploaded.
- No `git reset --hard`, `git clean`, forced push, or branch deletion was used.
- No secret value was printed, logged, or written into any deliverable.
- No production environment was queried, assumed, or altered.

---

## 3. Baseline inventory

### 3.1 Confirmed facts

- Repository root is `/home/aidomex/medveris`.
- Current branch: `release/optional-licence-documentation-20261127`.
- HEAD: `6ce859bf976692b5340cac70efc339d8f2520712`.
- Upstream: `origin/release/optional-licence-documentation-20261127`.
- Local and upstream are the same commit; the branch is not diverged from its configured upstream.
- Node v22.22.3, npm 10.9.8, Wrangler 4.164.0.
- Authenticated Cloudflare account: `6337ed24a5f8ff4ec3f74517a55a7e6b`.
- Untracked files exist and were preserved; `worker-configuration.d.ts` is now tracked and committed in this branch.

### 3.2 Staging configuration identity (from `wrangler.jsonc`)

| Component | Value in config | Matches expected |
|---|---|---|
| Worker name | `medveris-staging` | Yes |
| Database name binding | `medveris_staging` (via `EXPECTED_DATABASE_NAME`) | Yes |
| Runtime role binding | `medveris_runtime` (env var confirmed in audit) | Yes |
| Jobs role binding | `medveris_jobs` (env var confirmed in audit) | Yes |
| Hyperdrive — main | `83900f032d264402bf1aaf495f4b0d23` | Yes |
| Hyperdrive — jobs | `13b44b13563a4d3690caf6484acaff4e` | Yes |
| R2 bucket | `medveris-staging-uploads` | Yes |
| Queue — jobs | `medveris-staging-jobs` | Yes |
| Queue — DLQ | `medveris-staging-jobs-dlq` | Yes |
| Staging origin | `https://medveris-staging.aidomexgroupltd.workers.dev` | Yes |
| Account ID | `6337ed24a5f8ff4ec3f74517a55a7e6b` | Yes |
| Environment variable `APP_ENV` | `"staging"` | Yes |

The dry-run output confirms the Worker would be bound to exactly these resources. No production binding appears in the staging dry-run.

### 3.3 Staging secrets

Local staging secret files verified:

- `~/.config/medveris/staging/secrets.env` — mode `600`, owner `aidomex:aidomex`, contains `SESSION_SECRET`, `AUDIT_SIGNING_KEY`, `MFA_ENCRYPTION_KEY`.
- `~/.config/medveris/staging/resend.env` — mode `600`, owner `aidomex:aidomex`, contains `RESEND_API_KEY`.

No secret values were printed. Validation was limited to **presence of required variable names**, file readability, and restrictive permissions.

The staging deploy script is designed to upload only secrets that the remote Worker lacks; it reads these local files and does not overwrite existing remote secrets unnecessarily.

### 3.4 CI/CD deployment model

- Staging deploys from the dedicated `staging` branch via `.github/workflows/deploy-staging.yml`.
- Production deploys only via `.github/workflows/deploy-production.yml` on `workflow_dispatch` with a manual approval environment.
- This PR branch is **not** the staging branch; it must not be treated as an auto-deployable staging source.
- The CI workflows rely on GitHub Environment secrets (`CLOUDFLARE_DEPLOY_TOKEN`, `STAGING_SECRETS_ENV`, `STAGING_RESEND_ENV`, production equivalents) and on the Cloudflare staging resources referenced in `wrangler.jsonc`.

---

## 4. Findings

### 4.1 Application reliability

**Verdict: strong.**

Highlights:

- Worker startup validates required bindings and configuration explicitly, including Hyperdrive connectivity, roles, R2 bucket, queue names, Durable Objects, and secret presence.
- `worker-support.ts` provides structured startup validation rather than silent fallbacks.
- `db-health.ts` supports runtime database health checks.
- `server.ts` and `worker.ts` have clearly separated server-side and Worker entry points with explicit environment typing (`AppEnv`).
- Outbox jobs are designed for at-least-once delivery with dead-letter handling, backoff retry, and poison-message handling.
- Multi-shard topologies are explicitly refused at startup until tenant data access, backups, and tenant-move tooling are ready; the current default is a validated single-shard topology.

No evidence of unhandled-exception gaps, missing error boundaries, or unsafe default binding access was found in the examined modules.

### 4.2 Database and data integrity

**Verdict: strong, with explicitly documented posture.**

Highlights:

- Row-level security is used as a core isolation mechanism; tenant context is set with `setLocalContext` via GUCs, and read/write routing separates primary from bounded-staleness replica reads.
- `packages/db/src/index.ts` ships bounded statement and idle-in-transaction timeouts.
- Shard routing is tenant-UUID-validated and refuses to start with an unservable topology.
- The current recent migrations are additive and backward-compatible:
  - **Migration 147** adds an explicit `dispensing_scope` column with a safe default of `unverified`, so nothing becomes dispensable by assumption. Rollback exists.
  - **Migration 148** grants the runtime role the writes the existing RLS policies already assumed, plus a scoped `price_history` INSERT policy. Rollback exists.
  - **Migration 149** makes facility licence records optional documentation and adds a `rejected` outcome plus optional document/reference and notes columns. Rollback exists.
  - **Migration 150** adds additive platform-operator SELECT + UPDATE access to `facility_registrations` using the existing identity-bound `app.is_platform_operator()` predicate, without broadening who can access the facility’s other data. Rollback exists.
- Rollbacks are reviewed and present for migrations 147–150.

Cautions:

- The codebase clearly treats Hyperdrive as the database access path. If a staging Hyperdrive config is unreachable, the Worker cannot reach the staging database even though the config values are correct. That is an infrastructure reachability issue, not a schema or query defect found in this audit.

### 4.3 Authentication and security

**Verdict: strong.**

Highlights:

- Authentication and authorization are layered: session/auth in middleware, role checks, and explicit permission checks.
- Authorization helpers are centralized (`lib/authorization.ts`, `lib/platform-roles.ts`, `packages/authz/src/permissions.ts`).
- The permission model is granular and extensive, with explicit non-grants (for example, read-only and billing roles do not receive price mutation permissions).
- Facility experience and drugshop workflow enforcement are server-side, not client-happy-path ui only.
- Pharmacy dispensing requires the pharmacist role and is separately guarded against drugshop bypass.
- Audit signing uses HMAC with a signing key and key id; audit events are chained by hash and ordered per tenant.
- Secrets are treated as configuration, not as code. The audit did not print or inspect secret values.

No evidence was found that authentication, authorization, audit signing, tenant isolation, or fail-closed behavior was weakened to make tests pass.

### 4.4 Healthcare workflow integrity

**Verdict: strong design, with one privacy-design observation.**

Highlights:

- Patient/scenario context is separated appropriately in tests.
- Drugshop workflow is intentionally narrower than the pharmacy workflow; the recent commits close a clinical dispensing bypass by refusing the pharmacy `/dispenses` endpoint for a drugshop facility.
- Medicine catalogue and price-list access are split into read and write paths and checked against roles/permissions.
- Facility price-list writes are scoped by both role membership and RLS policies.

Privacy-design observation (not a defect in the audited branch):

- The middleware helper `json.parse` is exported and used inside the existing public content/management routes (for example `BrandedContentPage`, `SupportCenterPage`). If those routes were ever extended to read authenticated request bodies or sensitive content, a sealed parser would be safer than an unsealed reviver. This is a hardening note for future body-reading routes, not a current secret-exposure defect; the audited routes were not found to pass secret-bearing request data through that parser.

### 4.5 Frontend and API integration

**Verdict: strong for the audited scope.**

Highlights:

- The frontend reflects the server’s facility-experience model: drugshop receives its own dashboard, navigation, and route guard; pharmacy workflows exclude the drugshop experience where appropriate.
- Protected routes can constrain by experience and roles, not just authentication.
- API routes reviewed are consistent with the domain model.

Not fully inspected:

- Broad UI smoke across every page was not performed; the audit relied on code inspection and the existing test suite for the audited areas.

---

## 5. Blockers

### 5.1 Summary counts

| Severity | Count | Nature |
|---|---|---|
| P0 — Critical | 0 | No production-safety, security-breach, data-loss, cross-tenant, or patient-safety defect found in this branch |
| P1 — Release blocker | 0 code defects; 1 category of external prerequisite | Staging dry-run shows infrastructure reachability gaps that are not code bugs |
| P2 — Major | 0 verified blockers | One privacy-hardening observation, not a release blocker |
| P3 — Minor | 1 | Stale generated-file lint directives, now remediated |

### 5.2 P1 class — external staging prerequisites (not code bugs)

The staging dry-run exits successfully at the **package/packaging** level, but an earlier dry-run run (before the lint fix) reported problems that are **external prerequisites**, not defects in the repository:

- Staging Hyperdrive configs `83900f032d264402bf1aaf495f4b0d23` and `13b44b13563a4d3690caf6484acaff4e` were unreachable during that run.
- Staging R2 bucket `medveris-staging-uploads` was not found during that run.
- Staging queues `medveris-staging-jobs` and `medveris-staging-jobs-dlq` were missing during that run.
- Remote staging secret listing previously showed only AI-related secrets; the required secrets are prepared locally in protected files.

These are **Cloudflare staging environment provisioning/state issues**, not application code issues. They must be resolved by the owner through the Cloudflare dashboard/API and the established staging secret upload path, and then re-checked before a live staging deploy.

### 5.3 P3 class — remediated

- `worker-configuration.d.ts` contained stale `eslint-disable` directives that caused lint warnings in a strict `--max-warnings=0` setup. These were removed without weakening lint. This is now committed on the branch.

### 5.4 P2 class — hardening observation

- The unsealed `json.parse` reviver used in a few public management/content routes is acceptable for the current public content use, but should be revisited if any route begins parsing authenticated or sensitive request bodies. This is a future hardening item, not an audit blocker.

---

## 6. Residual risks

- **Staging infrastructure readiness is not verified by code checks.** Lint, typecheck, tests, build, and Wrangler dry-run packaging can all pass while the staging Hyperdrive configs, R2 bucket, queues, and remote secrets are not yet ready. The owner must verify those separately before deploy.
- **This branch is not the CI staging branch.** Pushing it does not trigger the staging workflow; staging deployment should follow the established staging-branch/release process, not a direct push of this PR branch.
- **The current audit did not perform a full end-to-end UI walkthrough.** It relied on code inspection and the existing test suite for the audited modules.
- **Regulatory interpretation is out of scope.** The existence of drugshop, pharmacy, and facility workflows does not by itself establish legal or regulatory compliance; that requires qualified review.

---

## 7. Verification evidence

### 7.1 Local command results

- `npm run lint` → exit `0`
- `npx tsc --noEmit` → exit `0`
- `npm test` → exit `0`; 114 test files, 1037 tests
- `npm run build` → exit `0`
- `npx wrangler deploy --dry-run --env staging` → exit `0` with staging bindings listed and no production binding present

### 7.2 Staging script integrity

- `node --check` for `scripts/staging-gate.mjs`, `scripts/staging-deploy.mjs`, `scripts/staging-release.mjs` → all exit `0`
- Local staging secret files verified present and mode `600` without printing values

### 7.3 Commit state after remediation

- `worker-configuration.d.ts` lint directives removed and committed on `release/optional-licence-documentation-20261127`.
- Untracked recovery/config files and existing `docs/` audit artefacts were preserved.

---

## 8. Verdict

**STAGING READY WITH EXPLICIT EXTERNAL PREREQUISITES.**

The repository, application code, tests, types, build, and Worker packaging for this branch are in good shape and the code-side gating blockers have been remediated. The remaining P1-class items are **staging environment prerequisites** that must be verified by the owner before a live staging deployment: staging Hyperdrive configs, R2 bucket, queues, and remote staging secrets.

Production was not touched.

---

*End of audit.*
