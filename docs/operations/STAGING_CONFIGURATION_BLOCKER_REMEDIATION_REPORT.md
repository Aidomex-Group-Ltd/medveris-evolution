# Staging Configuration Blocker Remediation Report

**Date:** 2026-11-28  
**Verdict:** **STAGING BLOCKED — EXTERNAL PREREQUISITES REMAIN**  
**Branch / HEAD:** `release/optional-licence-documentation-20261127` / `676468de37fd910f0eea0b3069efc136cce3bf25`

## Executive verdict

Repository checks and the read-only Cloudflare staging gate pass. The staging account, Worker, configured bindings, queues, bucket, and all 12 declared Worker secrets were confirmed by name. The original `PGADMIN_URL` host mismatch has been corrected. Staging remains **blocked**: the Node PostgreSQL client's default per-address connection attempt expired before an observed IPv4 connection could finish; after a staging-only socket-selection fix, Neon returned SQLSTATE `53000` stating the account or project exceeded quota. PostgreSQL identity and migration state remain unverified, and the deployed Worker returns HTTP 503.

No staging deployment, secret upload, database migration, or other staging resource change was performed. Production configuration and resources were not modified; no production database, data, or secret values were accessed.

## Original blockers and root cause

| Classification | Finding |
|---|---|
| Repository configuration defect | `loadLocalEnv()` only loads the repository-root `.env`. `db-migrate.ts` and `db-setup.ts` did not independently load `~/.config/medveris/staging/db.env`, so selecting staging could leave the scripts using incomplete or unintended process configuration. |
| Repository configuration defect | The staging deployment gate required core secrets plus conditional secrets, but did not enforce every name in `env.staging.secrets.required`. It could therefore miss absent provider/payment secrets. |
| Repository configuration defect | The staging gate performed resource queries before verifying the authenticated account and the remote staging Worker identity. |
| Repository configuration defect | Node 22's default 250 ms per-address auto-selection timeout was shorter than the observed roughly 300 ms IPv4 TCP connect time to the staging endpoint. The PostgreSQL client exhausted the resolved candidates and returned `ETIMEDOUT` before connecting. Staging DB utilities now use a bounded 1,000 ms per-address attempt timeout; production behavior is unchanged. |
| Staging environment configuration defect — resolved | The original protected `PGADMIN_URL` identified `defaultdb` on an Aiven-class host, unlike the staging Neon URLs. It now identifies the authenticated Neon staging branch's `neondb_owner` endpoint on the same host, port, and database as the staging URLs. |
| External database prerequisite | After the socket timeout correction, the staging verifier reached the Neon server, which returned SQLSTATE `53000`: “Your account or project has exceeded the quota. Upgrade your plan to increase limits.” No SQL identity query or migration-ledger query could complete. Do not change plans or provision resources without the operator's authorization. |
| Application runtime configuration problem | The live staging Worker answered health and application requests with HTTP 503. `/api/health` reported unavailable; `/api/v1/health/live` and `/api/v1/health/ready` returned `service_misconfigured`. The response bodies contained no Error 1101 marker. Runtime recovery and initialization exceptions remain unverified. |

## Evidence collected

- **Git baseline:** branch `release/optional-licence-documentation-20261127`, HEAD `676468de37fd910f0eea0b3069efc136cce3bf25`; the worktree was already dirty on entry and ahead of its upstream by two commits. Existing untracked user files and Wrangler backups were preserved.
- **Staging Worker:** `env.staging`, Worker `medveris-staging`. Wrangler’s authenticated account list included the configured Cloudflare staging account (`6337ed24a5f8ff4ec3f74517a55a7e6b`); the account’s Worker inventory contained `medveris-staging`.
- **Static staging identity:** `APP_ENV=staging`, expected database `medveris_staging`, origin `https://medveris-staging.aidomexgroupltd.workers.dev`. `REALTIME_ALLOWED_ORIGINS` is unset; application configuration defaults the allowlist to `APP_ORIGIN`.
- **Protected staging files:** `~/.config/medveris/staging/` is mode `0700`; `db.env`, `secrets.env`, `resend.env`, `seed.env`, `seed-totp.json`, and `aiven-ca.pem` were mode `0600`. The follow-up confirmed `db.env` remains mode `0600`. Contents and secret values were not printed.
- **Variable names only:** `db.env` contains the documented database URL, role-password, and `APP_ENV` variable names. `secrets.env` contains `SESSION_SECRET`, `AUDIT_SIGNING_KEY`, and `MFA_ENCRYPTION_KEY`; `resend.env` contains `RESEND_API_KEY`. `seed.env` labels identify staging and the staging origin/database; its password and TOTP export values were not displayed.
- **Cloudflare remote checks:** the staging gate confirmed both Hyperdrive bindings target the configured staging database and roles with caching disabled; the staging R2 bucket and both staging queues exist; and the staging Worker is present with one live 100% version. It found all 12 required secret names on that Worker. No values were retrieved or displayed.
- **Database endpoint identity:** Neon management metadata maps `ep-curly-cloud-b5ahch5v.c-7.us-east-2.aws.neon.tech:5432` to project `medveris`, branch `medveris-staging`, and database `medveris_staging`. The protected verifier selects `MIGRATION_DATABASE_URL`, role `medveris_migrator`; all three application URLs and `PGADMIN_URL` match this host/database. This is configured-target identity only, not a successful SQL identity check.
- **Database connectivity:** system DNS, TCP, and `pg_isready` checks passed. Node's default auto-selection diagnostic showed each candidate was abandoned at 250 ms; an explicit IPv4 socket connected in about 300 ms. With the 1,000 ms per-address staging setting, the verifier progressed past TCP and received Neon SQLSTATE `53000` with an account/project quota message. No `current_database()` result, authenticated role, schema ledger, applied/pending migration comparison, or schema integrity result is available. The repository has 101 migration files (latest `150`), which does not establish staging's migration state.
- **SSL warning:** `pg@8.16.3` uses `pg-connection-string@2.14.1`. That parser warns that `sslmode=require` is currently treated as `verify-full` unless libpq compatibility is requested. The warning is not the timeout cause: the original failure occurred during TCP address selection, before TLS; the corrected diagnostic reached the PostgreSQL server. The protected URL's SSL settings were preserved and certificate verification was not weakened.
- **Runtime:** read-only GETs to `/api/health`, `/api/v1/health/live`, `/api/v1/health/ready`, `/api/v1/public/config`, `/api/v1/me`, and an unknown API route all returned 503. `x-medveris-version` matched between live and ready probes. The staging CORS response could not be validated because the service returned 503 without an `Access-Control-Allow-Origin` header.
- **Log review:** a short filtered Wrangler tail attempt yielded no log records. This does not establish that historical or unobserved logs contain no sensitive data. The staging verifier logs only an error code and a fixed quota classification; it does not log the raw error message, connection URL, or credentials.

## Repository changes

- Added a staging-only protected database loader. It requires explicit staging selection for setup/migration scripts, enforces protected-file permissions, validates staging database names and roles, rejects production-like hosts, and prevents environment overrides from silently replacing protected staging values.
- Added a read-only `npm run verify:staging:db` check for live database identity, migration ledger drift, and schema integrity. It performs no DDL or data writes.
- Added staging-boundary refusal checks to database setup/migration and prevented migrations from crossing into or out of `medveris_staging`.
- Updated the staging secret gate to enforce every secret declared in the staging Wrangler environment.
- Added Cloudflare account and remote Worker identity checks before other staging resource queries.
- Added staging-only Node socket-address selection timing to the staging DB verifier, setup, and migration CLI paths, with a regression test. The 1,000 ms candidate timeout is bounded and based on measured staging TCP connection time; production paths do not call it.
- Made the staging DB verifier report a sanitized, actionable Neon quota message for this SQLSTATE without logging connection strings or credentials.
- Added regression tests and corrected the operations document’s stale statement that the staging workflow runs from a non-staging branch.
- No Wrangler, production configuration, workflow secret values, or production scripts were changed.

## Checks and unresolved prerequisites

Repository lint, typecheck, unit/integration tests, build, runtime dependency audit, and the no-deploy staging gate passed. The staging gate’s Wrangler packaging dry run passed and explicitly reported that nothing was created, uploaded, migrated, or deployed. The database check now reaches Neon but is blocked by its account/project quota response.

Outstanding external prerequisites:

1. The `PGADMIN_URL` mismatch is resolved. An operator must address the Neon account/project quota using the Neon Console or account owner. No billing or plan changes were made.
2. After quota access is restored, rerun `APP_ENV=staging npm run verify:staging:db` to establish authenticated database identity, role permissions, migration ledger, and schema state. **Do not apply migrations without separate explicit authorization.**
3. Repeat staging health, route, CORS, and log verification after the service returns healthy responses. No deployment is authorized or required by this report.

## Isolation confirmation

All Cloudflare resource checks and runtime probes targeted `env.staging` / `medveris-staging`; the gate's account-wide Worker inventory request was read-only and used only to identify the staging Worker. The local test suite used only the separately verified local `medveris_test` database. Staging resources were not modified. No file under `~/.config/medveris/production/` was read. The combined `wrangler.jsonc` was inspected read-only to validate staging; no production stanza or production resource was modified. No production credentials, database, data, secret values, DNS, routes, or Worker deployment were accessed or changed.

**Next human action:** have the Neon account/project owner resolve the quota block, then rerun `APP_ENV=staging npm run verify:staging:db`. Do not deploy or migrate until authenticated database identity, migration state, and runtime health are verified.
