# MedVeris Prioritized Remediation Roadmap

## Executive Summary
This roadmap organizes remediation work into four phases, prioritized by clinical safety, business value, security, and operational dependencies. No production changes, migrations, or deployments should occur until the audit phase is complete and findings are reviewed.

## Phase 1 — Core Platform Reliability (0-30 days)
### Priority: Critical — Core platform functionality must be verified and operational

| # | Action | File/Module | Dependencies | Estimated Effort | Verification |
|---|--------|------------|--------------|------------------|--------------|
| 1 | **Verify production migration state** | `packages/db/migrations/`, `schema_migrations` table | None (read-only check) | 1 day | `schema_migrations` table has expected versions; data counts match |
| 2 | **Validate RLS policies across all tables** | All migrations with `ENABLE ROW LEVEL SECURITY` | Phase 1 #1 | 3 days | `pg_dump` or `psql` review; no table lacks RLS; policies use `is_platform_operator()`/`current_user()` |
| 3 | **Test rollback procedures** | `packages/db/rollbacks/` | Phase 1 #1 | 2 days | `psql` rollback scripts execute without errors on test DB |
| 4 | **Ensure secret rotation policy** | `scripts/setup-secrets.mjs`, Cloudflare secrets | Phase 1 #1 | 2 days | Secret rotation documented; no hardcoded secrets in source |
| 5 | **Verify price catalogue data integrity** | `master_prices`, `price_lists`, `price_list_prices` | Phase 1 #1 | 1 day | Dev DB: 20 master_prices, 3 draft price lists, 60 price_list_prices; prod DB migration state known |

### Success Criteria (Phase 1)
- Production migration state verified and documented
- All RLS policies operational and tested
- Rollback procedures tested
- Secret management documented and operational
- Price catalogue data integrity confirmed

---

## Phase 2 — Hospital Interoperability (30-90 days)
### Priority: High — External integrations enabling clinical workflows

| # | Action | File/Module | Dependencies | Estimated Effort | Verification |
|---|--------|------------|--------------|------------------|--------------|
| 1 | **Run PACS conformance** | `docs/22_PACS_DICOMWEB_RUNBOOK.md`, VPC `medveris-pacs` | Phase 1 complete | 5 days | Passing conformance run recorded; DICOMweb queries successful |
| 2 | **Evaluate terminology service provider** | `packages/reference/`, procurement | Phase 1 complete | 10 days | Contract signed; endpoint + credentials in `wrangler.jsonc` + Cloudflare secrets |
| 3 | **Design laboratory data model** | New migrations: `lab_tests`, `specimens`, `lab_orders`, `lab_results` | Phase 1 complete | 5 days | Migrations create tables; RLS policies defined; test data seeded |
| 4 | **Design device data model** | New migrations: `devices`, `device_metrics` | Phase 1 complete | 5 days | Migrations create tables; RLS policies defined |
| 5 | **Select AI provider strategy** | `packages/ai/`, `apps/api/src/config.ts`, secrets | Phase 1 complete | 5 days | Decision: local Ollana or remote provider; credentials added to secrets; `FEATURE_AI` flag set |

### Success Criteria (Phase 2)
- PACS conformance run completed and verified
- Terminology service provider contracted + configured
- Laboratory data model designed and migrations ready
- Device data model designed and migrations ready
- AI provider strategy decided and configured

---

## Phase 3 — Extended Digital Health (90-180 days)
### Priority: Medium — Feature enhancements and external integrations

| # | Action | File/Module | Dependencies | Estimated Effort | Verification |
|---|--------|------------|--------------|------------------|--------------|
| 1 | **Enable payment provider** | `wrangler.jsonc` vars, `.env.production.local`, Cloudflare secrets | Phase 2 #1 (PACS) + Phase 1 complete | 5 days | `FEATURE_PAYMENTS=true`, `YO_MODE=production` (or LivePay configured); secrets `LIVEPAY_API_KEY`, `LIVEPAY_WEBHOOK_SECRET` active; test workflow end-to-end |
| 2 | **Enable laboratory module** | `FEATURE_LAB=true` in wrangler.jsonc, new API routes, UI components | Phase 2 #3 (lab model) | 10 days | Lab API routes functional; UI components render; end-to-end test with staff role |
| 3 | **Enable telehealth integration** | Provider API credentials, session UI, consent workflow | Phase 2 complete | 10 days | Provider configured (Twilio/Daily/FHIR); sessions creatable; consent flow functional |
| 4 | **Enable PACS/DICOMweb** | `FEATURE_DICOMWEB=true`, DICOMWEB credentials, VPC verification | Phase 2 #1 (conformance) | 5 days | DICOMweb queries successful from Workers; studies retrievable; UI image viewer functional |
| 5 | **Enable AI/live Ollama** | `FEATURE_AI=true`, `AI_TOKEN` secret, `AI_BASE_URL`, `AI_MODEL` | Phase 2 #5 (AI strategy) | 5 days | AI inference functional; model responses verified; background jobs dispatching |

### Success Criteria (Phase 3)
- Payment workflow end-to-end tested (without real transactions)
- Laboratory module operational with staff users
- Telehealth sessions creatable and consumable
- PACS image retrieval functional from Workers
- AI inference functional with verified model

---

## Phase 4 — Advanced Capabilities (180+ days)
### Priority: Lower — Extended features and compliance

| # | Action | File/Module | Dependencies | Estimated Effort | Verification |
|---|--------|------------|--------------|------------------|--------------|
| 1 | **Enable ledger anchoring** | New migrations, hash functions, external provider integration | Phase 3 complete | 5 days | Ledger tables created; hash generation functional; anchor verification workflow |
| 2 | **Implement malware scanning** | Storage adapter integration, quarantine logic, audit logging | Phase 1 complete | 5 days | Scanner adapter operational; uploads scanned; quarantine/clean status tracked |
| 3 | **FHIR external writes** | `FHIR_EXTERNAL_WRITES_ENABLED=true`, auth credentials, endpoint | Phase 2 complete | 5 days | FHIR POST/PUT operations functional; audit logging enabled |
| 4 | **Advanced reporting and analytics** | Reporting UI, data aggregates, export formats | Phase 2+3 complete | 10 days | Reports render; data aggregates correct; CSV/Excel export functional |
| 5 | **External hospital integrations** | FHIR/HL7 adapters, partner onboarding | Phase 2+3 complete | 10+ days | Partner onboarding workflow; data mapping functional; secure data exchange |

### Success Criteria (Phase 4)
- Ledger anchoring operational (if required)
- Malware scanning deployed and operational
- FHIR external writes functional (if required)
- Reporting dashboards operational
- External hospital integrations live (if required)

---

## Cross-Phase Dependencies

```
Phase 1 → Phase 2 (PACS conformance enables DICOMWeb; lab model enables lab module)
Phase 1 → Phase 3 (payment flags; AI strategy)
Phase 2 → Phase 3 (lab module enables Phase 3 #2; AI strategy enables Phase 3 #5)
Phase 2 → Phase 4 (ledger anchoring; malware scanning; FHIR writes)
Phase 3 → Phase 4 (reporting; external integrations)
```

## Risk Assessment

| Phase | Risk | Likelihood | Impact | Mitigation |
|-------|------|------------|--------|------------|
| 1 | Migration state mismatch | Medium | High | Verify with `schema_migrations`; document gaps |
| 1 | RLS policy misconfiguration | Medium | High | Test with staff/non-staff roles; verify facility isolation |
| 2 | PACS conformance fail | Medium | Medium | Run per runbook; document results; alternative: disable if not needed |
| 2 | Terminology contract delay | High | Medium | Begin procurement early; local fallback available |
| 2 | AI provider selection | Medium | Medium | Evaluate both local Ollama and remote options in parallel |
| 3 | Payment provider integration | Medium | Medium | Test in staging first; use synthetic data; no real transactions |
| 3 | Telehealth provider integration | Low-Medium | Medium | Select provider with minimal API changes; test in staging |
| 4 | Ledger anchoring complexity | Low | Medium | Start simple; expand later if needed |
| 4 | Malware scanning false negatives | Low | High | Risk-based scanning; document limitations; quarantine on doubt |

## Rollback and Recovery

### 4.1 Migration Rollback
- Rollback scripts in `packages/db/rollbacks/` (one per migration)
- Test on `medveris_test` before applying to production
- `schema_migrations` table tracks applied versions
- Always retain pre-deployment backup of `db.env`

### 4.2 Feature Flag Rollback
- Feature flags in `wrangler.jsonc` and `.env` are toggleable
- Set `FEATURE_X=false` to disable; `FEATURE_X=true` to enable
- Worker restart required after flag change (Cloudflare deployment)
- Test in staging before production flag change

### 4.3 Secrets Rollback
- Cloudflare Secrets Store versioned
- `wrangler secret put` creates new version
- `wrangler secret delete` removes version
- Rotate secrets per documented policy

### 4.4 Worker Rollback
- `npx wrangler rollback --version-id <ID>` rollback to previous version
- Current version: `bd742fbe-0d80-44ae-9106-a2f0d92b12fb`
- Previous version: `728ba7ee-1de1-431d-8183-771782f430de` (fix: gate allow operator console)

---
*Remediation roadmap compiled 2026-11-27. No production changes, migrations, or deployments should occur until audit findings are reviewed and Phase 1 gates are passed.*