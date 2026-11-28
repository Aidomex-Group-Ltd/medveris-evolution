# MEDVERIS — Staging Release Readiness

**Decision:** STAGING READY WITH EXPLICIT EXTERNAL PREREQUISITES
**Branch:** `release/optional-licence-documentation-20261127`
**Commit:** `6ce859bf976692b5340cac70efc339d8f2520712`
**Extra code commit after lint remediation:** `dfc4788` (worker-configuration.d.ts lint directives removed)
**Audit date:** 2026-11-28
**Verification summary file:** `docs/plans/MEDVERIS_STAGING_VERIFICATION_SUMMARY.json`

---

## 0. Machine-readable verification summary

A concise verification summary was written to `docs/plans/MEDVERIS_STAGING_VERIFICATION_SUMMARY.json`. It records the command-level evidence and the staging-infrastructure prerequisites without any secret values.

---

## 1. Decision rationale

This branch is **not** a production deployment candidate in this audit. It is a **staging-release candidate** only after the external staging prerequisites are verified.

The code-side readiness is good:

- Lint passes.
- Typecheck passes.
- Tests pass (114 test files, 1037 tests).
- Build passes.
- Wrangler staging dry-run packaging passes with the correct staging bindings and no production binding.
- The only code-side gating blocker (stale lint directives in generated types) was remediated and committed.

What is **not** code-side readiness:

- The staging Hyperdrive configs, R2 bucket, and queues must be present and reachable in the Cloudflare staging environment.
- The remote staging Worker must be confirmed to have the required secrets.
- This branch is not the CI staging branch; staging deployment must follow the established staging/release process, not a direct push of this PR branch.

---

## 2. Exact commit to release

- **Source branch:** `release/optional-licence-documentation-20261127`
- **Release commit:** `6ce859bf976692b5340cac70efc339d8f2520712`
- **Post-lint-fix commit on this branch:** `dfc4788`
- **Upstream:** `origin/release/optional-licence-documentation-20261127` (not diverged from local HEAD before the lint commit)

If the owner intends to release the lint-fixed state, the release should use the branch tip **after** the lint fix commit, not `6ce859b` alone.

---

## 3. Verification evidence

### 3.1 Local checks

| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | Passed (exit `0`) |
| Typecheck | `npx tsc --noEmit` | Passed (exit `0`) |
| Tests | `npm test` | Passed (exit `0`; 114 test files, 1037 tests) |
| Build | `npm run build` | Passed (exit `0`) |
| Wrangler staging dry-run packaging | `npx wrangler deploy --dry-run --env staging` | Passed (exit `0`; staging bindings listed, no production binding) |

### 3.2 Staging script integrity

- `scripts/staging-gate.mjs` parses cleanly.
- `scripts/staging-deploy.mjs` parses cleanly.
- `scripts/staging-release.mjs` parses cleanly.

### 3.3 Staging secret readiness

Local protected staging secret files verified present, correctly named, and mode `600` without printing values:

- `~/.config/medveris/staging/secrets.env` — contains `SESSION_SECRET`, `AUDIT_SIGNING_KEY`, `MFA_ENCRYPTION_KEY`
- `~/.config/medveris/staging/resend.env` — contains `RESEND_API_KEY`

Remote staging secret presence was **not** confirmed during this audit.

---

## 4. Staging CI path (how this should be promoted)

This branch is not the automated CI staging branch. Staging promotion must follow one of these two existing paths:

- **CI path:** push/trigger via the established staging deployment workflow (`.github/workflows/deploy-staging.yml`) using the staging GitHub Environment and the required secrets (`CLOUDFLARE_DEPLOY_TOKEN`, `STAGING_SECRETS_ENV`, `STAGING_RESEND_ENV`), after the staging infrastructure prerequisites are met.
- **Local scripted path:** `npm run deploy:staging` using the protected local staging secret files (`~/.config/medveris/staging/secrets.env`, `~/.config/medveris/staging/resend.env`) and the same staging Cloudflare account and resources.

In both paths:

- Do **not** use the production deploy workflow or production scripts.
- Do **not** push this PR branch expecting it to auto-deploy to staging; the current CI model deploys from the dedicated staging branch.
- Do **not** upload secrets from the repository; use the protected local staging secret files or the GitHub Environment staging secrets.

---

## 5. Required external prerequisites before a live staging deploy

All of these must be verified by the owner. They are **not** resolved by code checks.

1. **Staging Hyperdrive reachability**
   - Verify or repair `83900f032d264402bf1aaf495f4b0d23` and `13b44b13563a4d3690caf6484acaff4e` so the staging Worker can reach the staging database and the staging jobs database.
2. **Staging R2 bucket**
   - Verify `medveris-staging-uploads` exists and is usable.
3. **Staging queues**
   - Verify `medveris-staging-jobs` and `medveris-staging-jobs-dlq` exist.
4. **Remote staging secrets**
   - Confirm the remote staging Worker has `SESSION_SECRET`, `AUDIT_SIGNING_KEY`, `MFA_ENCRYPTION_KEY`, and `RESEND_API_KEY` (using the existing validation path, not by printing values).
   - Upload only missing secrets through the established staging deploy mechanism.
5. **Staging branch / release path**
   - Use the established staging deployment workflow or the staging deployment scripts, not a direct push of this PR branch.

---

## 6. Proposed controlled staging release plan

### 6.1 Source and build

- Release from branch `release/optional-licence-documentation-20261127` at tip after the lint fix commit.
- Build the same commit in the deployment environment (do not promote a staging Worker version object to production; production rebuilds the same commit).
- Run lint, typecheck, tests, and build before deploy in the CI path or equivalent gate.

### 6.2 Deployment command

- Use the existing staging deploy path: `npm run deploy:staging` (or the equivalent GitHub Actions staging workflow) with the staging environment and the Cloudflare staging account.
- Do **not** use the production deploy workflow or production scripts.
- Do **not** upload secrets from the repository; use the protected local staging secret files or the GitHub Environment staging secrets.

### 6.3 Blue-green behavior

- The staging deployment model is blue-green at the Worker level via Wrangler.
- The previous staging blue version is a historical staging version to be re-verified live before rollout; the audit did not re-confirm the prior blue version id as current, so the live staging state must be checked, not assumed.

### 6.4 Health checks and rollback criteria

- Worker startup validation should be treated as a first-class health check: binding, Hyperdrive, R2, queues, DO, and secret presence checks must pass for staging.
- Database health checks from `db-health.ts` should be verified against the staging database.
- Roll back the Worker to the prior staging version if startup validation, health checks, or smoke checks fail.
- If the issues are infrastructure-side (Hyperdrive, R2, queues, secrets), fix those before re-deploying; do not force a deploy around missing staging bindings.

### 6.5 Remaining risks

- Staging infrastructure prerequisites are not verified by the code checks; a passing build/dry-run is not a guarantee of a working staging deploy.
- This branch is not the CI staging branch; pushing it does not trigger the staging workflow automatically in the current repository model.
- Production was not touched and must remain untouched.

---

## 7. Rollback plan

### 7.1 Worker rollback

- Revert to the previous staging Worker version via the Wrangler staging deploy path or the Cloudflare dashboard, depending on the established operational procedure.
- If the release introduced a bad Worker version, deploy the prior good staging Worker version; do not attempt to patch production.

### 7.2 Migration rollback readiness

- Migrations in this branch are additive and backward-compatible, and reviewed rollbacks exist for migrations 147–150.
- If a migration must be rolled back, use the reviewed rollback SQL for that migration and, where a code change reads new columns, roll the Worker back as well.
- No migration was applied during this audit, so no rollback was required or performed.

### 7.3 Secret safety

- Do not overwrite existing remote secrets unnecessarily during rollback; only remediate missing secrets.
- Do not expose secret values during rollback operations.

---

## 8. Deployment safety confirmation

- **Production touched?** No.
- **Migration applied?** No.
- **Worker deployed to staging or production during this audit?** No.
- **Secrets uploaded during this audit?** No.
- **Production configuration altered?** No.
- **Untracked evidence preserved?** Yes; all existing untracked files and recovery documents were preserved.

---

## 9. Explicit next authorized action

The one precise action required from the owner to proceed is:

**Verify and, if necessary, provision the Cloudflare staging infrastructure and remote staging secrets for this branch, then confirm staging green before authorizing a controlled staging deployment.**

Concretely:

1. Confirm staging Hyperdrive configs `83900f032d264402bf1aaf495f4b0d23` and `13b44b13563a4d3690caf6484acaff4e` are reachable and point at the staging database and staging jobs database.
2. Confirm staging R2 bucket `medveris-staging-uploads` exists.
3. Confirm staging queues `medveris-staging-jobs` and `medveris-staging-jobs-dlq` exist.
4. Confirm the remote staging Worker has `SESSION_SECRET`, `AUDIT_SIGNING_KEY`, `MFA_ENCRYPTION_KEY`, and `RESEND_API_KEY`.
5. Decide whether to release branch tip after the lint fix commit, and confirm the staging deployment path to use.

Until those are confirmed, the repository is **code-ready but not staging-deployment-verified**.

---

*End of readiness report.*
