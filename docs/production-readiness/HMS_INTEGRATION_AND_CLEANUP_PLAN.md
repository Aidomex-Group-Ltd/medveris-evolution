# Medveris: HMS integration, cleanup and stabilisation plan

**Date:** 2026-12-09
**Base:** `refs/remotes/origin/master` @ `ca58817` (migration 180)
**Owner decisions (2026-12-09):**
- Port the HMS (Fidus) screens into Medveris, wired to Medveris APIs.
- Cleanup uses the safe set: every tip gets a backup tag first, and the owner approves the list below before anything is deleted.
- Every change goes to staging first. Production deploys and flag changes need a separate go-ahead for each release.

## 1. Diagnosis: why Medveris "fails to stabilise"

| # | Symptom | Root cause found | Fix (phase) |
|---|---|---|---|
| B1 | Modules missing in prod | `wrangler.jsonc` production turns off `FEATURE_LAB`, `FEATURE_PHARMACY`, `FEATURE_TELEMEDICINE`, `FEATURE_DEVICES`, `FEATURE_AI`, `FEATURE_UNIVERSAL_BILLING` and `FEATURE_SIX_AREA_NAVIGATION`. HMS runs all of its equivalents. | Phase 3: verify each module end to end on staging, then turn flags on in production one at a time |
| B2 | Workflows break midway | `PatientPicker` calls `/patients/recent` (front-desk roles only), so lab, radiology, pharmacy and finance get 403. `EncounterPicker` hardcodes `required` and leaves out completed encounters, which blocks invoices. There is no pay-before-service gate (PR #20 is still open). | Phase 1: merge the open fix PRs, then fix the pickers |
| B3 | Crashes / downtime | Prod Hyperdrive has empty mTLS (P0-01). Fresh DB builds need a manual `INHERIT TRUE` bootstrap (26 migrations replace functions owned by `medveris_exchange`). Hosted seeding has been broken since migration 177. The HAPI FHIR container is unhealthy. Backups are kept only on the same VPS. | Phase 1 (migrations and seed), Phase 4 (infra, needs owner approval) |
| B4 | Too complex to operate | 15 worktrees, 57 local branches, 16 stashes, 6 open PRs, an `origin/` worktree that shadows remote refs, about 20 one-off report files at the root, 12 Hyperdrive configs including the retired Aiven ones, and no branch protection or reviewers | Phase 0 cleanup, Phase 4 governance |

Health today: `https://medveris.online/api/health` returns `{"status":"ok","db":"ok"}`. CI on master is green.

## 2. Phase 0: cleanup (awaiting owner approval of this list)

Before any deletion:
`git tag archive/<name>-20261209 <tip>` for every branch, worktree HEAD and stash, then `git push origin --tags` (refs/tags/archive/*).
Dirty worktrees are also saved to `~/medveris-archive-20261209/<name>.patch`.

### 2a. Worktrees to remove (all clean and merged unless noted)
- `/home/aidomex/chk-release` (f24652c, detached)
- `/home/aidomex/medveris-release-f2b1ad7` (ca58817, detached)
- `.worktree/base` (bc62ef0, detached)
- `.worktree/enhancements` (38841f9, detached; **8 uncommitted files**: these are the drafts for migrations 161–163 that collide with the real ones. Saved as a patch first.)
- `.worktree/enhancements-implementation` (509934d)
- `.worktree/flexible-rbac` (merged)
- `.worktree/nav-step2` (merged)
- `.worktree/release-163aa68`, `.worktree/release-6ce859b`
- `origin/master` (the worktree directory that shadows `origin/master`; its branch `release/consolidated-20261114` is merged)

**Kept:** `billing-durations`, `deploy-workflows-postgres`, `dept-workflows` and `owner-audit`. Their branches back open PRs #17–#20.

### 2b. Local branches to delete
**Merged into master (31):** feat/clinical-register-dispense-notifications, feat/command-centre, feat/enhancements-implementation, feat/flexible-rbac-departmental-workflows, feat/kamatera-staging, feat/landing-page, feat/mvs-patient-id, feat/platform-operator-handlers, feat/platform-operator-workflow, feat/six-area-nav-step2, feat/staff-invitation-unification, fix/ci-plan-name-test, fix/command-centre-test-idempotent, fix/exchange-function-acls, fix/fx-rate-source-ugx-checkout, fix/invoice-reminders-runtime-grant, fix/migration-166-owner-role, fix/migration-safety, fix/phase1a-authz-remediation-1, fix/platform-operator-access, fix/test-failures-2026-11-03, hold/subscription-receipts, phase1a/rbac-backend-authz, phase1a/shared-supply-security-closure, recovery/production-remediation-20261123, release/consolidated-20261114 (shown as `heads/release/consolidated-20261114`), release/drugshop-facility-pricing-20261127, repair/audit-20261115, repair/ci-green-20261115, repair/e2e-auth-invitations-20261116, review/migration-hyperdrive-ehmis-2026-11-06

**Unmerged and stale (archive-tagged, then deleted):** backup/pre-catalogue-integration-20261130131031, deploy/observability-20261126, feat/enhancements-phase0, feature/ai-assistant-rbac, fix/api-503-health, fix/fx-rate-clean, fix/rc1-lockfile-resync, hardening/obs-minimal, platform-operator-hardening, quarantine/20261114, recovery-lockfile, recovery/rc-completion-20261115, release/20261114-build-recovery, release/medicine-drugshop-20261126, release/rc-1, release/rc-1-clean, stage4-check, wip/platform-operator-modules

**Closed with the PR, then deleted:** fix/signin-console-errors (PR #6), release/optional-licence-documentation-20261127 (PR #4). Before closing them I check each for a fix that master still lacks, and carry any such fix forward.

**Kept:** master, staging, and the four branches behind PRs #17–#20.

### 2c. Stashes
Export all 16 to `~/medveris-archive-20261209/stash-NN.patch`, tag each one, then `git stash clear`.

### 2d. Tracked root clutter (one commit on a cleanup branch, via PR)
- **Delete:** `sshpass_1.09-1_amd64.deb`, `seed-drill-prod.sql`, `tmp-patch-seeded-db.py`, `q2.mjs`, `medveris-verify-pitr.sh` (superseded by `-fixed`), `MASTER_BUILD_PROMPT.md`, `medveris-prompt-revised.md`
- **Move to `docs/archive/`:** HANDOFF_SUMMARY.md, IMPLEMENTATION_PROGRESS_REPORT.md, MEDVERIS_*_REPORT/REVIEW/ACCEPTANCE/VERIFICATION/READINESS/RECONCILIATION.md (9 files), PRODUCTION_READINESS_REPORT.md, REFACTOR.md, REPOSITORY_AUDIT_REPORT.md, STAGE_0_DISCOVERY.md, MEDVERIS_COMPLETE_HANDBOOK.md, privacy-policy-draft.md
- **Move to `scripts/ops/`:** medveris-diagnose.sh, medveris-restore-test.sh, medveris-rotate-pgbackrest.sh, medveris-verify-pitr-fixed.sh
- **Kept at the root:** ENHANCEMENTS.md, README.md, configs, `worker-configuration.d.ts` (typecheck needs it)

### 2e. Untracked local piles (not in git)
Remove `.tmp-npmci/`, `.freebuff/`, `.verify-logs/`, `.logs/`, `logs/`, `test-results/`, `dist/` and the `.mail-sink/` contents.
**Kept:** `.wrangler/release-evidence/` (production gate evidence), `.env*`, `.venv`.

### 2f. Cloudflare (Phase 4; owner approval)
Retire the Aiven Hyperdrive configs once Kamatera/Contabo staging is verified.

## 3. Phase 1: unblock the workflows (branch `fix/stabilise-workflows`)
1. Review, rebase and merge open PRs #17 (CI Postgres), #18 (owner authz), #19 (billing durations) and #20 (pay-before-service), in that order.
2. `PatientPicker`: typeahead over `/patients/discover`, plus role-matrix tests for lab, radiology, pharmacy and finance.
3. `EncounterPicker`: optional prop and a patient-scoped list that includes completed encounters.
4. Migrations: remove the need for the manual `INHERIT TRUE` bootstrap. A fresh DB must build and seed unattended (`db:setup && db:migrate && db:seed` on an empty cluster).
5. Fix hosted seeding broken since 177.

## 4. Phase 2: port HMS screens (branch per department)
HMS (`/home/aidomex/hms/HMS-FRONTEND`) is JSX on D1. Medveris is TSX on Postgres with RLS. Each HMS screen is converted to TSX in `apps/web/src/pages/…` and keeps its HMS layout and workflow. Data comes from Medveris APIs. Where a backend capability is missing, it is added as a Medveris route (with its authz matrix entry) and a migration numbered 181 or higher, tenant-scoped with RLS. HMS D1 code is not copied into the Worker.

| HMS module | Medveris home | Expected work |
|---|---|---|
| front_desk: registration with duplicate detection, arrivals, cashier and cash-up | reception.ts, ReceptionPage/QueuesPage | Screens; cash-up backend if missing |
| clinical: triage, structured consultation, versions/amend | clinical.ts, EncounterPage | Screens; consultation versioning backend |
| nursing: vitals, notes, MAR | inpatient.ts, care.ts | Screens; MAR backend likely missing |
| maternity: antenatal, deliveries, postnatal | maternity.ts, MaternityPage | Screens |
| lims: specimens, barcode labels, verify, release | diagnostics.ts, DiagnosticsPage | Screens; specimen/verify states if missing |
| radiology_equipment, diagnostic_reports | radiology.ts, devices.ts | Screens |
| pharmacy: inventory, dispensing rules | pharmacy.ts, inventory.ts, pharmacy-pos.ts | Screens |
| finance: financial clearance | finance.ts, billing.ts (+ PR #20) | Screens; align with universal billing |
| accommodation, wards, beds, ward_setup | inpatient.ts, WardsPage | Packages, quotes and category change |
| consent_management, consent templates | consent.ts | Template library |
| procedure_catalog, specialist_services, referrals | clinical.ts, department-requests.ts | Screens and backend as needed |
| print_docs, documents | documents.ts | Print templates |
| offline sync | (none) | Scoped separately; large |
| patient portal | PatientPortalPage | Screens |

For each module: unit tests and E2E of the complete workflow (from registration to payment) on staging, using roles mapped from the HMS RBAC matrix (`docs/RBAC_MATRIX.md`) onto Medveris authz.

## 5. Phase 3: switch modules on
On staging: turn on `FEATURE_LAB`, `FEATURE_PHARMACY`, `FEATURE_UNIVERSAL_BILLING`, `FEATURE_SIX_AREA_NAVIGATION` and `AUTHZ_ENFORCEMENT=shadow`, then run the full E2E workflow suite. Production follows module by module, each with an owner go-ahead.

## 6. Phase 4: production hardening (owner approval for each item)
P0-01 Hyperdrive `verify_full`; P0-02 required reviewers with admin bypass off; branch protection; off-site backups; resume the full backups; fix HAPI FHIR health; retire Aiven.
