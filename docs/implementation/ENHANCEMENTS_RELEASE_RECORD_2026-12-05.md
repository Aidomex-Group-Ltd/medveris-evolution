# Enhancements release-readiness record: 2026-12-05

- **Branch:** `feat/enhancements-implementation`
- **Scope:** Phase 0 owner record, then Phases 3–6 (engineering) and Phase 7 (readiness documentation only)
- **Authorization:** the project owner approved the DEC-01–06 and DEC-08–10 recommendations on 2026-12-05; DEC-07 stays deferred. Shipping is limited to **pull request only**: no merge, no deploy, no hosted migration.
- **Release decision:** **not released.** Staging and production need separate, recorded authorization.

## Release authorization

Recorded 2026-12-05 from the project owner's instruction, verbatim in substance:

> I, the project owner, authorize on 2026-12-05: merging PR #9, applying migration 175 to staging and then
> production, and deploying to staging and then production, with FEATURE_UNIVERSAL_BILLING=false,
> FEATURE_SIX_AREA_NAVIGATION=false, AUTHZ_ENFORCEMENT=off (production) / shadow (staging). This does NOT
> authorize turning any switch on.

Conditions attached by the owner:
- Never print, log or commit a secret value; never overwrite or rotate an existing secret.
- Never bypass a gate, check, test or required review; if a gate refuses, stop and report.
- If any step fails, stop and do not continue to the next step.
- Order: secrets → production environment protection → merge → staging (backup, rehearsal, migration 175,
  deploy, verification) → production (backup, migration 175 before code, reviewed manual deploy, verification).

## Pre-migration dry-run exception (owner decision, 2026-12-05)

**Decision.** Before migration 175 is applied, the production dry run (`npm run deploy:production:check`) counts as passing only if its **sole** problem is `1 migration(s) not applied to production: 175_universal_care_billing.sql`.

**No exception for the real release.** `deploy-production.yml` must pass the full gate with zero problems after 175 is applied. The gate is not edited.

**Why the exception is safe.** `scripts/production-deploy.mjs` collects every check into one `problems` list and calls `block()` once (line 232), after all checks. No check stops early, so nothing can hide behind the 175 message. A crash exits with `DEPLOY_UNCAUGHT` instead of a problem list.

**Dry-run evidence:**
- Command: `npm run deploy:production:check`, run from the release worktree at `5d7ad0f` with a clean tree, through the documented loopback tunnel to `medveris-prod`.
- Evidence file: `.wrangler/release-evidence/production-2026-12-05T13-48-09-803Z.json`. It is git-ignored and kept locally; sha256 `ee4304d90e26c45623a62ea9b7109ea6eb779f4a53fda36adaacb63d97f52964`.
- Result: `outcome=blocked` with exactly 1 problem, the 175 migration above. 124 of 125 migrations are applied.
- Passed: lint, typecheck, tests (143 files / 1,248), runtime dependency audit, build, wrangler packaging dry run, configuration, Hyperdrive, migration read, R2, queues, domain state and secrets. All required Worker secrets are present, so none would be uploaded.
- Live (blue) version: `e3b435e7-6899-459c-85b0-380c855d96fb`.

**Cause of the earlier "production migration state could not be read".** `db.env` targets `127.0.0.1:55433`, a loopback SSH forward to `medveris-hapi:127.0.0.1:5432`, and that forward was not open. Open it before any gate run:

```
ssh -f -N -o ExitOnForwardFailure=yes -L 127.0.0.1:55433:127.0.0.1:5432 medveris-hapi
```

**Caveat: the backup checks passed on old local files, not on current backup health.**
- The dry run read the local `backup-inventory.json` and `backup-verification.json`: full backup `20261121-182743F`, drill on 2026-11-21.
- On the host, `pgbackrest.service` is failed and disabled (19,371 restarts, exit 37). IND-02, DR-CRIT-01 and DR-CRIT-03 remain open.
- The CI workflow reads GitHub secrets instead. `PRODUCTION_BACKUP_INVENTORY` there currently holds an empty upload, so the real release would be blocked until it is replaced.

**Backup ordering constraint (owner condition 4):**
- The attestation must name the newest full backup, and that is the pre-migration full backup used for the drill. Do not take another full backup before migrating.
- A fresh pre-migration backup in Step 6.1 must be a diff or incremental. The gate counts only labels matching `^\d{8}-\d{6}F$`, so diff and incremental backups do not change the newest-full check.
- Host schedule (`/etc/cron.d/pgbackrest-medveris`, UTC):
  - diff daily at 02:30;
  - full every Sunday at 03:30;
  - `check` daily at 04:15.
- The next scheduled full backup is **2026-12-06 03:30 UTC**. If the drill's full backup is taken before then, the release must complete first, or the owner pauses that cron entry.

## Approved deviation: local production release (owner decision, 2026-12-05)

"GitHub runner cannot reach the loopback-only production DB; owner approved local release on 2026-12-05."

- The production database listens only on `127.0.0.1:5432` on `medveris-hapi`. The production Hyperdrive configs reach it over a private Cloudflare route with no public host, and `deploy-production.yml` opens no tunnel, so its gate cannot read migration state.
- This release therefore runs `npm run deploy:production` from the operator machine at the merge SHA, through the documented loopback tunnel (`127.0.0.1:55433 → medveris-hapi:127.0.0.1:5432`). It uses the same script and gate, and zero problems are required. No GitHub environment reviewer is set for this release.
- **Follow-up (option C):**
  1. Add a self-hosted runner that can reach the production DB, used only by the production job.
  2. Require a named reviewer on the `production` environment with Prevent self-review.
  3. Turn off admin bypass (`can_admins_bypass` is currently `true`).

## Gate fix and backup evidence

- `1eeb7ff`: the gate reads the pgBackRest stanza from real `info --output=json` (top-level `name`), as approved by the owner. A unit test uses the real output shape with synthetic values. All other checks are unchanged.
- Secrets set on 2026-12-05: `PRODUCTION_BACKUP_INVENTORY` and `PRODUCTION_BACKUP_ATTESTATION`.
- PITR drill on `20261205-140212F` passed (`docs/operations/PRODUCTION_BACKUP_DR_EVIDENCE.md` §8). IND-02, DR-CRIT-01 and DR-CRIT-03 are closed.

## Commits

| Commit | Step |
|---|---|
| `d564476` | Phase 0: owner decision record (DEC-07 deferred) |
| `143c609` | Phase 3: patient workspace, purpose-bound discovery, merge redirects |
| `00f17b4` | Phase 4: universal facility-care billing (migration 175) |
| `837ebb6` | Phase 5: six-area navigation, step 1 |
| `18fac2f` | Phase 6: canonical authorization decision point |
| this commit | Phase 7: readiness record, roadmap and log |

## Runtime switches (all default off)

| Variable | Effect when on | Safe default |
|---|---|---|
| `FEATURE_UNIVERSAL_BILLING` | Sequence numbering, terms/due dates, receipt snapshots, share links, recurring-care agreements and the jobs billing sweep | `false`: legacy numbering; terms rejected; write endpoints 403 |
| `FEATURE_SIX_AREA_NAVIGATION` | Six-area shell over the unchanged routes | `false`: 14-section/5-tab model |
| `AUTHZ_ENFORCEMENT` | `shadow` logs divergences; `enforce` refuses unregistered actions and canonical-entry denials | `off`: middleware is a no-op |

Phase 3 endpoints (`/patients/discover`, `/patients/:key/workspace`) are additive and not flag-gated. They stay behind existing staff authentication, role checks, audit and rate limiting.

## Schema

- **Migration `175_universal_care_billing.sql`:**
  - Additive only: new nullable invoice columns, new tables, new functions, and RLS policies for the new tables and the POS-cashier path.
  - Applied **only** to the local synthetic `medveris_test` database.
- No other migration was added.
- Migration 161 is unchanged, and no identifier schema, generator, backfill or alias migration exists (DEC-07 deferred).

**Rollback.**
1. Set every switch above to its default. This restores previous behaviour without a schema change.
2. Migration 175 does not need reversing for rollback: legacy code paths ignore its columns and tables.
3. If a schema reversal is ever required, drop in this order:
   1. the new tables;
   2. the `pharmacy_sales.invoice_id` column;
   3. the new invoice columns and constraints;
   4. the two functions.
4. Only do this after confirming no `source_kind <> 'care'` invoices exist.

## Verification evidence (local, 2026-12-05)

| Check | Result |
|---|---|
| `npm test` on a freshly reset synthetic DB | 143 files, 1,247 tests passed, exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run lint` (`--max-warnings=0`) | exit 0 |
| `npm run build:web` | passed (Phase 5) |
| Playwright `tests/e2e/enhancement-surfaces.spec.ts`, Chromium | 3 passed (360/768/1280 px, no overflow, keyboard activation) |
| `tests/unit/authz-route-coverage.test.ts` | every one of 805 unique live routes resolves to a matrix action or exemption |
| `git diff --check` | clean |

**Note on the first full run.** It failed 11 tests across 3 files (invitations, workspaces, sign-in-verification), all with `No unique facility prefix is available`. This is the long-lived-database exhaustion of the migration 161 prefix space already recorded in DEPT-006. The guarded `npm run db:reset:synthetic -- --yes` (local `medveris_test` only) cleared it, and the rerun is the one recorded above. It is a test-isolation limit, not a regression, and is tracked under DEC-07.

## Not evidenced, so release is blocked

1. A hosted CI run of this branch.
2. Synthetic staging deployment, including migration 175 on staging, after a backup and restore rehearsal.
3. Monitoring for `authz.shadow_divergence` and `jobs.care_billing`, plus alert routing.
4. A shadow-mode soak (`AUTHZ_ENFORCEMENT=shadow`) with every divergence explained before any entry is promoted to `canonical`.
5. Finance sign-off of `docs/finance/BILLING_EXAMPLES.md` before `FEATURE_UNIVERSAL_BILLING` is enabled for any facility.
6. Named Clinical/Operations/Security/Finance/Legal sign-offs. The owner record approves direction, but the roadmap's role-specific evidence fields remain open.
7. DEC-07: no identifier work until it is decided.

## Production shipping configuration (examined 2026-12-05)

**Pipeline.** The path is:
1. CI (`ci.yml`) on the PR.
2. Merge.
3. `deploy-staging.yml`, with staging evidence recorded.
4. A manual `deploy-production.yml` run.

`deploy-production.yml` runs `npm run deploy:production`: audit, lint, typecheck, tests, build, the production gate, then a blue-green release with automatic restore of the previous version. Deploy scripts never run migrations.

**Configuration committed on this branch:**
- `wrangler.jsonc` sets the switches explicitly per environment:
  - production: `FEATURE_UNIVERSAL_BILLING=false`, `FEATURE_SIX_AREA_NAVIGATION=false`, `AUTHZ_ENFORCEMENT=off`;
  - staging: the same, except `AUTHZ_ENFORCEMENT=shadow`, so staging collects cut-over evidence without changing any response.
- `scripts/production-gate.mjs` now refuses a production release when:
  - either feature switch is undeclared;
  - `AUTHZ_ENFORCEMENT=enforce` (it must stay `off` or `shadow` until a recorded cut-over).

  These rules are covered by `tests/unit/production-gate.test.ts`.
- `apps/api/src/worker.ts` passes `careBilling: config.features.universalBilling` to the scheduled jobs cycle instead of relying on `process.env`.

**Required order of operations**:
1. Apply migration 175 to staging, then to production, with the reviewed migration procedure. Do this after a fresh backup; the code must not be deployed first.
   - The gate already refuses to release while any migration is unapplied.
   - Old code is compatible with the migrated schema, because the migration only adds.
   - New code is **not** compatible with an unmigrated schema: for example, `POST /pharmacy/sales/:id/void` reads `pharmacy_sales.invoice_id`.
2. Deploy staging and verify it, including a shadow divergence review.
3. Run the production workflow manually.

**Blockers found in the GitHub environment** (the owner must act; not changed by this branch):
- **Missing secret.** The `production` environment lacks the `PRODUCTION_BACKUP_INVENTORY` secret, which `deploy-production.yml` requires, so the workflow would fail at "Prepare production secret files".
- **No approval gate.** The `production` environment has only a branch policy and no required reviewers. As the workflow header warns, the job would start without approval. Add required reviewers, with "Prevent self-review".
- **Loose file permissions.** Locally, `~/.config/medveris/production/backup-verification.json.new` is mode 0644 while the other files are 0600. Tighten it or remove it.

## Known limitations

- Billing documents are immutable JSON snapshots with printable views. A server-rendered **PDF** is not implemented.
- The snapshot immutability test proves the runtime role lacks `UPDATE`, and a trigger also blocks changes. A superuser could still alter rows, as with every table.
- Mobile bottom tabs were unchanged in six-area step 1. Step 2 (2026-12-06, `feat/six-area-nav-step2`) gives staff a six-area bottom bar (Home, up to three areas, More) behind the same flag; patients and drug shops keep their own tabs, and with the flag off the 14-section/5-tab model is unchanged.
- Shadow authorization uses route-level context only. Expect `canonical-looser` divergences on care-team, ownership and separation-of-duties checks that need the row, until per-domain resource resolvers exist.
- Deferred until the first RLS policy needs them: `app.has_permission` and `app.in_scope`.

## Staging moved to Kamatera (owner decision, 2026-12-06)

Staging now runs on a dedicated PostgreSQL 18 cluster on the Kamatera VM, isolated from production's
`18/main` (5432). The Aiven staging service is no longer the deploy target and is to be retired.

- **Cluster:** `18/medveris_staging`, `127.0.0.1:5433` only, `shared_buffers=256MB`, `max_connections=60`.
  The first name, `medveris-staging`, could not start: the `postgresql@.service` template expands `%I`
  to `18/medveris/staging` (`AssertPathExists ... was not met`). It was renamed with `pg_renamecluster`
  before it ever held data.
- **Roles:** `medveris_staging_admin` (SUPERUSER, setup/DBA only); `medveris_migrator`, `medveris_runtime`,
  `medveris_jobs` (LOGIN, no SUPERUSER, no BYPASSRLS); `medveris_exchange`, `medveris_transfer_guard`
  (NOLOGIN BYPASSRLS). The migrator holds no role memberships at rest.
- **Database:** `medveris_staging`, 127/127 migrations; `verify:staging:db` PASS; no exchange-owned function
  is executable by PUBLIC. Seeded with synthetic data only.
- **Operator access:** SSH tunnel `127.0.0.1:55434 -> 127.0.0.1:5433`; staging tooling refuses the production
  tunnel port 55433 and verifies `cluster_name = 18/medveris_staging` after connecting.
- **Cloudflare:** Workers VPC service `medveris-pg18-staging` (`01a24845-d3b3-7061-a120-a56547cca881`,
  TCP/postgresql to `127.0.0.1:5433`, shared tunnel `e48e45dd-...`). Hyperdrive
  `medveris-staging-kamatera-runtime` (`b1a50559cc544d74b530798c903d20d8`) and
  `medveris-staging-kamatera-jobs` (`5b4d2b485aaa4e40a0e6c1471cc909d5`), caching disabled. The previous
  Aiven Hyperdrive configs (`83900f03...`, `13b44b13...`) are left in place for rollback until Aiven is retired.

### Staging origin TLS (owner decision: verification always on)

The VM's `ssl-cert-snakeoil.pem` could not be used: Cloudflare rejects it as a trusted CA
(`CA certificate chain contains a leaf certificate. [code: 1470]`; it is self-signed with `CA:FALSE`).
For the record, that certificate is SHA-256
`08:D3:75:52:08:2E:2B:E0:B2:4A:90:3F:95:50:B0:8C:17:CD:A3:3B:35:24:3D:C5:08:AC:11:96:C0:0B:4B:53`,
subject/issuer `CN = medveris`, valid 2026-11-07 to 2036-11-04. Reinstalling or reconfiguring the
`ssl-cert` package regenerates it; production `18/main` still uses it.

A dedicated private CA was created instead, for the staging cluster only:

| Item | Value |
|---|---|
| CA | `CN=MedVeris Staging PostgreSQL CA, OU=MedVeris, O=Aidomex Group Ltd`, RSA 4096, `CA:TRUE, pathlen:0`, valid to 2031-12-05 |
| CA SHA-256 | `37:3E:72:99:C6:4D:15:AD:BF:44:F7:00:71:09:34:15:4E:95:AB:1F:24:84:53:45:3A:D5:6F:36:E1:2E:4F:50` |
| CA private key | operator workstation only (`~/.config/medveris/pg-ca/ca.key`, 0600); never on the VM or in Cloudflare |
| Cloudflare CA id | `5e66561f-9756-419b-918a-c14118644433` (`medveris-staging-pg-ca-20261206`) |
| Server certificate | `CN=medveris-staging`, SAN `DNS:medveris-staging, DNS:localhost, IP:127.0.0.1`, EKU serverAuth, RSA 3072, valid to 2028-12-05 |
| Server SHA-256 | `46:19:16:AF:E5:2B:23:D4:43:CC:A2:57:8C:A8:39:5F:7B:A1:F5:D4:15:3F:BE:6F:27:01:3F:68:3F:2B:EA:9B` |
| Server private key | generated on the VM in `/etc/postgresql/18/medveris_staging/server-staging.key` (postgres, 0600); never exported |
| Route | `medveris-pg18-staging`: `cert_verification_mode = verify_full`, `certificate_authority = 5e66561f-...` |

Evidence: with the route already on `verify_full` + this CA and the cluster still serving the snakeoil
certificate, Hyperdrive creation failed (`cert verification failed - self signed certificate
[CERTIFICATE_VERIFY_FAILED]`); after the staging cluster switched to the CA-issued certificate, both
Hyperdrive configs were created on the same route. `openssl s_client -starttls postgres` through the
tunnel verified the chain and hostname `medveris-staging` (return code 0).
Limitation: the route addresses the origin by IP (`127.0.0.1`), so the identity `verify_full` matches is
the certificate's `IP:127.0.0.1` SAN; no separate negative test with a mismatched name was run.
The staging gate (`checkStagingVpcService`) now fails unless the route is `verify_full` with this CA.
Renew the server certificate before 2028-12-05 (CSR on the VM, sign on the workstation).

### Findings from building staging from empty

1. **Fresh hosted build needs an inheriting owner membership.** 26 older migrations make
   `medveris_exchange`/`medveris_transfer_guard` the owner of functions that later migrations
   `CREATE OR REPLACE` without `SET LOCAL ROLE`. With the hosted SET-only membership (`INHERIT FALSE`) the
   build stops at 016 (`must be owner of function is_platform_operator`). Staging was built with a
   temporary `INHERIT TRUE, SET TRUE` membership (the CI/local path), revoked afterwards. Production is
   restored from pgBackRest, not rebuilt from migrations, so it is not affected today.
2. **Synthetic seed on hosted targets.** Since 177, `app.suggest_facility_prefix(text,text)` is executable
   only by `medveris_runtime`. The tenant trigger `app.assign_tenant_patient_prefix()` (SECURITY INVOKER)
   calls it, so the seed, which connects as the migrator, fails with `permission denied for function
   suggest_facility_prefix` on hosted targets. The application (runtime) is unaffected; production refuses
   seeding. Staging was seeded with a temporary inheriting membership, revoked afterwards.

### Follow-ups

- Move the production route `medveris-pg18` from `disabled` to verified TLS by the same method
  (CSR on the VM, CA-signed certificate for `18/main`, `verify_full` or `verify_ca`).
- Consider a dedicated CA (or the same private CA) for all PostgreSQL clusters, replacing the snakeoil certificate.
- Make old migrations hosted-safe (finding 1) or document the inheriting bootstrap as the supported fresh-build path.
- Decide the seed's hosted-target permission (finding 2): a grant to the migrator, or a documented bootstrap step.
- Retire the Aiven staging database and its Hyperdrive configs once Kamatera staging has been verified.
