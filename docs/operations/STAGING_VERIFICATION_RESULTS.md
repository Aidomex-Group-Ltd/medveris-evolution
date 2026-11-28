# Staging Verification Results

**Date:** 2026-11-28  
**Verdict:** **STAGING BLOCKED — EXTERNAL PREREQUISITES REMAIN**  
**Target:** Cloudflare account `6337ed24a5f8ff4ec3f74517a55a7e6b`, Worker `medveris-staging`, Wrangler environment `staging`

“Pass” means the stated check completed successfully; it does not imply that the overall staging environment is ready. No command in this table deployed a Worker or applied migrations.

| Result | Check | Exact command | Exit | Evidence |
|---|---|---|---:|---|
| PASS | Branch and worktree baseline | `git status --short --branch && git rev-parse HEAD` | 0 | Branch `release/optional-licence-documentation-20261127`, HEAD `676468de37fd910f0eea0b3069efc136cce3bf25`; worktree was not clean before edits. |
| PASS | Wrangler account identity | `node --input-type=module -e 'import {spawnSync} from "node:child_process"; const r=spawnSync("./node_modules/.bin/wrangler",["whoami","--json"],{encoding:"utf8"}); const a=JSON.parse(r.stdout||"{}").accounts??[]; const ok=r.status===0&&a.some(x=>x.id==="6337ed24a5f8ff4ec3f74517a55a7e6b"); console.log(ok?"expected staging account: present":"expected staging account: absent"); process.exit(ok?0:1);'` | 0 | Expected configured account was present in the authenticated Wrangler identity. |
| PASS | Staging identity, bindings, secrets, and Worker dry-run package | `npm run deploy:staging:check` | 0 | The script verified the remote Worker identity before other resource queries; Hyperdrive roles/database/cache settings, staging bucket, queues, all 12 required secret names, and the live version passed. Wrangler dry-run packaging passed. Script output stated nothing was created, uploaded, migrated, or deployed. |
| PASS | TypeScript | `npm run typecheck` | 0 | Type checking passed after the final code changes. |
| PASS | Lint | `npm run lint` | 0 | ESLint passed after the final code changes. |
| PASS | Focused staging/database regression tests | `APP_ENV=test MIGRATION_DATABASE_URL= DATABASE_URL= JOBS_DATABASE_URL= npm test -- tests/unit/staging-gate.test.ts tests/unit/db-provisioning.test.ts` | 0 | 2 files, 36 tests passed; the test setup verified and used the isolated local test database. |
| PASS | Full unit and PostgreSQL integration suite | `npm test` | 0 | 114 test files and 1,041 tests passed using local `medveris_test`; the test DB identity was independently checked as local, role `medveris_migrator`, read-only before the suite. |
| PASS | Build | `npm run build` | 0 | Web and API builds completed. Existing third-party Rollup annotation warnings were non-fatal. |
| PASS | Runtime dependency audit | `npm run audit:runtime` | 0 | 0 findings, 0 blocking. |
| PASS | Static staging Wrangler configuration validation | `node --input-type=module -e 'import {readFile} from "node:fs/promises"; import {parseWranglerConfig,checkStagingConfig,requiredSecrets} from "./scripts/staging-gate.mjs"; const c=parseWranglerConfig(await readFile("wrangler.jsonc","utf8")); const problems=checkStagingConfig(c); console.log(JSON.stringify({config_valid:problems.length===0,problems,worker:c.env.staging.name,env:c.env.staging.vars.APP_ENV,origin_is_staging:c.env.staging.vars.APP_ORIGIN==="https://medveris-staging.aidomexgroupltd.workers.dev",expected_database:c.env.staging.vars.EXPECTED_DATABASE_NAME,declared_secret_count:c.env.staging.secrets.required.length,gate_required_secret_count:requiredSecrets(c.env.staging).length,hyperdrive_bindings:c.env.staging.hyperdrive.map(x=>x.binding),bucket:c.env.staging.r2_buckets.find(x=>x.binding==="UPLOADS")?.bucket_name,queue_names:c.env.staging.queues.producers.map(x=>x.queue)})); if(problems.length)process.exitCode=1;'` | 0 | Static config valid; staging origin/database and binding names match; gate now requires all 12 declared secrets. |
| PASS | Staging database DNS only | `getent ahosts ep-curly-cloud-b5ahch5v.c-7.us-east-2.aws.neon.tech` | 0 | Staging database DNS resolved to six addresses. This did not establish PostgreSQL connectivity or database identity. |
| BLOCKED | Staging database identity, migration ledger, schema — initial attempt | `APP_ENV=staging npm run verify:staging:db` | 1 | The staging loader selected the protected `MIGRATION_DATABASE_URL` for `medveris_staging` and passed identity preflight. Node's 250 ms per-address connection attempt expired before a TCP connection; `ETIMEDOUT`. |
| BLOCKED | Staging database identity, roles, and migration ledger — after socket fix | `APP_ENV=staging npm run verify:staging:db` | 1 | TCP completed; Neon returned SQLSTATE `53000` and reported the account/project quota was exceeded. Authentication and SQL identity/ledger checks did not run. No migration was applied. |
| BLOCKED | Existing staging liveness/readiness probe | `node --input-type=module -e 'import {probeHealth} from "./scripts/staging-release.mjs"; const result=await probeHealth(); console.log(JSON.stringify(result)); if(!result.ok) process.exitCode=1;'` | 1 | `{"ok":false,"live":"503","ready":"503"}`. |
| BLOCKED | Staging HTTP routes and CORS | `curl --silent --show-error --max-time 15 --output /dev/null --write-out '%{http_code}' 'https://medveris-staging.aidomexgroupltd.workers.dev/<path>'` | 0 per request | `/api/health`, `/api/v1/health/live`, `/api/v1/health/ready`, `/api/v1/public/config`, `/api/v1/me`, and `/api/v1/staging-gate-unknown` each returned HTTP 503. CORS allow-origin header was absent while the service was unavailable. Error 1101 was not present in the probed response bodies. |
| BLOCKED | Filtered staging log verification | `wrangler tail --env staging --format json` (captured and filtered in memory) | 0 | No records were captured in the short window; historical/sensitive-log verification is inconclusive. Raw log lines were not displayed or saved. |
| BLOCKED | Local Worker smoke helper | `npm run smoke:workers` | 1 | Missing `JOBS_DATABASE_URL`/`DATABASE_URL`; command stopped before a database connection. Retrying with `node --env-file=.env.test scripts/workers-smoke.mjs` also stopped before connecting because the local test config lacks `AUDIT_SIGNING_KEY`. |
| PASS | Diff and production isolation review | `git diff --check && git diff --quiet -- wrangler.jsonc .github/workflows/deploy-production.yml scripts/production-gate.mjs scripts/production-secrets.mjs scripts/production-deploy.mjs` | 0 | No whitespace errors; Wrangler config and listed production files were unchanged. Cloudflare's account-wide Worker inventory read was read-only for staging identity; no production config or resource was changed. |

## Follow-up diagnosis

The protected staging file is `~/.config/medveris/staging/db.env` (mode `0600`); the staging loader reads this file because `APP_ENV=staging`. It does not load database URLs from repository `.env`, and no conflicting database variables were set in the process environment. The verifier selects `MIGRATION_DATABASE_URL`; the expected host, port, database, role, and `sslmode=require` were confirmed without displaying any URL or credential.

The application-level timeout was Node 22.22.3's default `autoSelectFamilyAttemptTimeout` of 250 ms. Its Happy Eyeballs connection attempts timed out individually at 250 ms while a direct Node IPv4 connect to the same staging endpoint took about 300 ms; IPv6 candidates returned `ENETUNREACH`. A bounded 1,000 ms per-address setting let `pg.Client` establish TCP and receive the Neon server's quota response. Staging database check/setup/migration CLI paths now set this timeout only after protected staging selection. The database verifier still returns a non-zero result rather than hiding the server rejection.

The emitted SSL warning comes from `pg-connection-string@2.14.1` under `pg@8.16.3`: current `sslmode=require` behavior is equivalent to `verify-full` and maintains certificate verification. It did not cause the TCP timeout and no SSL mode or database URL was changed.

| Follow-up check | Command | Exit | Result |
|---|---|---:|---|
| Staging protected-config loader and boundary | `node --import tsx --input-type=module` one-off preflight | 0 | PASS; selected `MIGRATION_DATABASE_URL`, staging identities match, `db.env` mode remains `0600`. |
| Network path | `getent ahosts ep-curly-cloud-b5ahch5v.c-7.us-east-2.aws.neon.tech` | 0 | PASS; IPv4 and IPv6 records resolve. |
| Network path | `timeout 15 nc -vz ep-curly-cloud-b5ahch5v.c-7.us-east-2.aws.neon.tech 5432` | 0 | PASS; TCP port 5432 accepts a connection. |
| Network path | `pg_isready -h ep-curly-cloud-b5ahch5v.c-7.us-east-2.aws.neon.tech -p 5432 -t 10` | 0 | PASS; PostgreSQL reports accepting connections. |
| Focused regression | `npm test -- tests/unit/db-provisioning.test.ts` | 0 | PASS; 1 file, 8 tests. |
| Staging identity/resources, repository gates, build, packaging | `npm run deploy:staging:check` | 0 | PASS; Cloudflare staging preflight, lint, typecheck, full suite (114 files / 1,042 tests), build, and Wrangler dry-run packaging. No secrets uploaded, deployment, or migration. |
| Runtime dependency audit | `npm run audit:runtime` | 0 | PASS; 0 findings, 0 blocking. |
| Live staging health/routes | Read-only GET probes to six staging routes | 0 per request | BLOCKED at application level; each returned HTTP 503, no Error 1101 text. |
| Database read-only verification | `APP_ENV=staging npm run verify:staging:db` after correction | 1 | BLOCKED by Neon quota response (SQLSTATE `53000`); no actual DB identity or migration state. |

No staging database migration or Worker deployment was executed. `PGADMIN_URL` now points to the Neon owner endpoint on the staging project/branch/database; the three application database URLs were preserved. The Neon account/project quota must be resolved by its owner before database identity, role permissions, migration ledger, schema, or healthy runtime can be verified.

## Staging file and variable audit

Only staging paths under `~/.config/medveris/staging/` were inspected. The directory is mode `0700`; `db.env`, `secrets.env`, `resend.env`, `seed.env`, `seed-totp.json`, and `aiven-ca.pem` are mode `0600`. No secret values or connection strings were emitted.

Required variable names were present in the expected files: database URLs, role passwords, and `APP_ENV` in `db.env`; `SESSION_SECRET`, `AUDIT_SIGNING_KEY`, and `MFA_ENCRYPTION_KEY` in `secrets.env`; `RESEND_API_KEY` in `resend.env`. The staging Worker reported all 12 declared required secret names present. The prior `PGADMIN_URL` host mismatch is resolved; it now points to the staging `neondb_owner` endpoint. The remaining external database blocker is the Neon account/project quota response.

**Overall result: STAGING BLOCKED — EXTERNAL PREREQUISITES REMAIN.** The `PGADMIN_URL` endpoint mismatch is resolved. The Neon project/account owner must address the reported quota, then rerun `APP_ENV=staging npm run verify:staging:db`. Do not deploy or apply migrations until database identity and migration state are established.
