# MedVeris Current Architecture and Capability Audit

## 1. Repository Overview

**Type**: Monorepo Cloudflare Workers full-stack application
**Healthcare domain**: Digital health platform for facility-level patient records, clinical workflows, billing, and eHMIS reporting
**Primary compute**: Cloudflare Worker (`medveris-production`) with PostgreSQL via Hyperdrive
**Storage**: R2 bucket for uploads
**Queue system**: Cloudflare Jobs Queue with DLQ
**Auth model**: JWT/session-based with RLS-enforced facility isolation

## 2. Application Structure

### 2.1 Apps

| App | Purpose | Tech | Entry Point |
|-----|---------|------|-------------|
| `apps/api` | JSON API (Hono framework) | Hono + TypeScript | `src/worker.ts` |
| `apps/web` | React SPA | Vite + React | `src/main.tsx` |
| `apps/jobs` | Background job processor | Cloudflare Jobs | `src/cycle.ts` |

### 2.2 Packages

| Package | Purpose | Key Responsibilities |
|---------|---------|---------------------|
| `packages/db` | Database schema & SQL migrations | 150+ migrations, RLS policies, triggers, functions |
| `packages/domain` | Core domain models & utils | Type definitions, utilities |
| `packages/auth` | Auth index exports | Session management |
| `packages/authz` | Authorization & RBAC | Permissions matrix, policies, grants |
| `packages/ui` | Shared UI primitives | React primitives, styles, theming |
| `packages/platform` | Platform config & resilience | Config loading, feature flags, Telemetry |
| `packages/contracts` | API type contracts | Central type index (~140K types) |
| `packages/reference` | Reference data types | Code systems, terminology types |
| `packages/ai` | AI/ML integrations | Ollama client, job dispatch |
| `packages/services` | External service adapters | DICOMweb, VPC, Ollama integrations |

### 2.3 API Route Structure

**100+ route files** in `apps/api/src/routes/` covering:
- Authentication, admin, reception, clinical, consent, credentials
- Facility: facility-experience, pharmacy, pharmacy-pos, finance, procurement
- Clinical: inpatient, maternity, theatre, diagnostics, radiology
- Operations: workflow, inventory, organisation, workspace
- Advanced: AI, telehealth, devices, ai-chat, support-center
- Global: global-medicines, global-catalogue, platform-observability
- Support: patient-merge, reports, realtime, ops, platform-observability
- Lifecycle: onboarding, document, maternity, subscription, billing

**Key route groupings** (from `app.ts`):
- `/api/v1/*` — 40+ route modules
- `/api/v1/auth/*` — auth flows
- `/api/v1/admin/*` — operator console
- Public routes: me, data-exchange

## 3. Database Schema

### 3.1 Core Tables (selected)

| Table | Purpose | RLS |
|-------|---------|-----|
| `master_prices` | Global canonical service/item prices | SELECT for active, ALL for platform_operator |
| `price_lists` | Facility-adopted price lists | Facility/tenant-scoped read, platform ALL |
| `price_list_prices` | Individual prices within lists | Own-facility read, platform write |
| `facility_registrations` | Facility licence documentation | Tenant-owned, platform operator read/review |
| `tenants` | Facility/organisation registry | Tenant-owned |
| `memberships` | User-facility links with roles | Tenant-owned |
| `patients` | Patient records | Facility-owned |
| `observations` | Clinical observations | Facility-owned |
| `conditions` | Clinical conditions | Facility-owned |
| `appointments` | Scheduled appointments | Facility-owned |
| `queues` | Work queues (pharmacy, theatre, etc.) | Facility-owned |
| `prescriptions` | Medical prescriptions | Facility-owned |
| `uploads` | File uploads | Tenant-owned |
| `credentials` | User credentials | Facility-owned |

### 3.2 Key Migration Highlights

- **150+ migration files** establishing schema incrementally
- **Row-level security** on all critical tables with dedicated policies
- **Platform operator checks** via `app.is_platform_operator()` function
- **Tenant shard assignments** for multi-tenancy support
- **Outbox delivery** through Cloudflare Queues
- **Triggers** for audit (`updated_at`, `price_history`)
- **Function catalog** (`app.current_tenant()`, `app.current_user()`, `app.roles()`, etc.)

### 3.3 RLS Policies Summary

All critical tables have `ENABLE ROW LEVEL SECURITY` with policies granting:
- **medveris_runtime**: SELECT on master_prices, price_lists, price_list_prices, etc.
- **medveris_jobs**: SELECT on outbox_events, job queues
- **medveris_migrator**: Full management access
- **Platform operators**: ALL operations via `app.is_platform_operator()`
- **Facility users**: Facility/tenant-scoped read/write

## 4. Feature Flag Inventory

Feature flags controlled via `wrangler.jsonc` vars and `.env` files:

| Flag | Production | Staging | Default | Description |
|------|-----------|---------|---------|-------------|
| `FEATURE_SYNTHETIC_DATA_BANNER` | false | false | Controls demo banner |
| `FEATURE_LAB` | false | false | Laboratory module |
| `FEATURE_PHARMACY` | false | false | Pharmacy/drugshop module |
| `FEATURE_TELEMEDICINE` | false | false | Telehealth/video consultations |
| `FEATURE_DEVICES` | false | false | Medical device connectivity |
| `FEATURE_AI` | false | false | AI/clinical decision support |
| `FEATURE_PAYMENTS` | false | false | Payment processing (Yo!) |
| `FEATURE_DICOMWEB` | false | can be true | PACS/radiology imaging |
| `FEATURE_PUBLIC_HEALTH` | false | false | Public health reporting |
| `FEATURE_LEDGER_ANCHORING` | false | false | Cryptographic ledger anchoring |
| `FEATURE_EHMIS` | false | false | DHIS2 integration |
| `FEATURE_NHFR` | not set | not set | NHFR reporting |
| `FEATURE_PUBLIC_HEALTH` | false | false | Public health |

## 5. Cloudflare Worker Configuration

### 5.1 Worker Settings
- **Name**: `medveris-production`
- **Account ID**: `6337ed24a5f8ff4ec3f74517a55a7e6b`
- **Compatibility date**: `2026-10-19`
- **Compatibility flags**: `nodejs_compat`
- **Workers Dev**: true (for verification)
- **Preview URLs**: false

### 5.2 Bindings and Resources
- **HYPERDRIVE**: `6e4306de01004ce692878c7a61899fb7` (medveris-kamatera-prod)
- **HYPERDRIVE_JOBS**: `4c4c1c38a5ea41ad9ac7b38489dd8838`
- **R2 BUCKET**: `medveris-production-uploads`
- **Durable Objects**: RateLimiterObject, RealtimeHub
- **Queues**: medveris-production-jobs, medveris-production-jobs-dlq
- **Version metadata**: CF_VERSION_METADATA

### 5.3 Environment Variables (Production)

```toml
APP_ENV = "production"
APP_ORIGIN = "https://medveris.online"
EXPECTED_DATABASE_NAME = "medveris-prod"
CLOUDFLARE_OBSERVABILITY_ENABLED = "true"
TERMINOLOGY_MODE = "local-reference"  # No licensed terminology service
FEATURE_DICOMWEB = "false"
FEATURE_LAB = "false"
FEATURE_PHARMACY = "false"
FEATURE_TELEMEDICINE = "false"
FEATURE_DEVICES = "false"
FEATURE_AI = "false"
FEATURE_PAYMENTS = "false"
FEATURE_PUBLIC_HEALTH = "false"
FEATURE_LEDGER_ANCHORING = "false"
FEATURE_SYNTHETIC_DATA_BANNER = "false"
REALTIME_ENABLED = "false"
REQUEST_LOG_SAMPLE_RATE = "0.1"
```

### 5.4 Required Secrets (production)
- `SESSION_SECRET`
- `AUDIT_SIGNING_KEY`
- `MFA_ENCRYPTION_KEY`
- `RESEND_API_KEY`
- `LIVEPAY_API_KEY`
- `LIVEPAY_WEBHOOK_SECRET`

### 5.5 Routes and Subdomains
- **Custom domain**: `medveris.online`
- **Observability route**: `observability.medveris.online/*` (CNAME route intercept)
- **Worker subdomain**: `medveris-production.aidomexgroupltd.workers.dev`
- **Health endpoint**: `/api/health`

## 6. Authentication and Authorization

### 6.1 Session Model
- `MeResponse` contains: user, organizations, memberships, activeTenant, patientId, platformRoles, csrfToken
- `ActiveTenant` has: id, name, slug, roles, membershipId, workspace
- `Membership` has: roles: Role[], scope?, workspace?
- Authentication via `authMiddleware` in `apps/api/src/auth/middleware.ts`

### 6.2 Role Model
- `Role` type: 40+ role identifiers (patient, nurse, clinician, facility_admin, pharmacist, etc.)
- Plus: `global_system_administrator`, `global_price_manager`, `facility_view_only` (recently added)
- RBAC enforced via `canSeeNavItem()` and API middleware

### 6.3 Row-Level Security
- All critical tables have `ENABLE ROW LEVEL SECURITY`
- Policies use `app.is_platform_operator()`, `app.current_user()`, facility/tenant scoping
- Platform operator check is **identity-bound** (requires active platform_roles row)

### 6.4 Authorization Flow
```
User authenticates → Session → activeTenant → roles → facility scoping
→ Route guard (canSeeNavItem) → API middleware → RLS policies → Database
```

## 7. Background Job Processing

### 7.1 Job Cycle
- Scheduled cron: `*/5 * * * *` (every 5 minutes)
- Max 200 events per run
- Relay to Cloudflare Queues via outbox_events
- Dead-letter queue handling
- AI job dispatch for background inference
- Content feed sync (when enabled)

### 7.2 Job Types
- Content feed ingestion
- Outbox relay
- AI inference (background only)
- Dead-letter reclamation
- Security anomaly detection
- Grant expiry monitoring

## 8. External Integrations

### 8.1 Configured/Partially Configured
- **Resend**: Email sending adapter (configured, API key in secrets)
- **R2**: Object storage for uploads (configured, bucket `medveris-production-uploads`)
- **Hyperdrive**: PostgreSQL connection pooling (configured, Kamatera VPS)
- **VPC**: Private network for PACS (bound to `127.0.0.1:8042`, Orthanc PACS)

### 8.2 Disabled/Not Configured
- **Yo! mobile money**: Payment provider (FEATURE_PAYMENTS=false)
- **Ollama AI**: Both sandbox and live modes disabled
- **PACS/DICOMweb**: Requires conformance run before enabling
- **Laboratory**: No adapter configured
- **Medical devices**: No gateway adapter
- **Terminology service**: No licensed provider contracted (`TERMINOLOGY_MODE=local-reference`)
- **FHIR external writes**: Enabled flag false
- **Bulk export**: Disabled

## 9. Production Readiness Assessment

### 8.1 What Works
- Core patient record management
- Clinical observations and conditions
- Appointment scheduling
- Queue management (pharmacy, theatre, etc.)
- Facility registration and onboarding
- User authentication and RBAC
- RLS-enforced facility isolation
- Email sending (Resend)
- File uploads (R2)
- Job queue processing
- Health check endpoint
- Observability and tracing

### 8.2 What's Disabled/Unverified
- Laboratory module
- Pharmacy/drugshop sales
- Telehealth/video consultations
- Medical device connectivity
- AI/clinical decision support
- Payment processing
- PACS/radiology imaging
- Public health reporting
- Ledger anchoring
- EHMIS/DHIS2 integration

### 8.3 Critical Gaps
- No licensed terminology service (codes report 503)
- No production malware scanner for uploads
- No external payment provider active
- No PACS conformance verified
- AI/live Ollama not configured
- Laboratory/drugshop features disabled

### 8.4 Recent Fixes (Nov 2026)
- Cloudflare auth: Set `CLOUDFLARE_API_TOKEN` env var
- TypeScript: Fixed `nav.ts` stray brace and comment
- TypeScript: Fixed `global-medicines.ts` duplicate export
- Deployment: Successfully deployed Worker v`bd742fbe`
- Frontend: Set `VITE_API_BASE_URL` for MedicineDropdown

## 10. Security and Privacy Findings

### 10.1 Strengths
- Comprehensive RLS on all tables
- Rate limiting per authenticated user
- Security headers on all responses
- Session cookie with httpOnly, sameSite=Strict
- Input validation via Zod
- Structured error responses (no stack traces in production)
- Database target verification on startup
- Circuit breakers for DB unavailable
- Edge caching with purge support
- Audit logging via price_history trigger
- Secure secret management (Cloudflare secrets store)

### 10.2 Areas Requiring Attention
- No production malware scanning for uploads
- No rate limiting on public endpoints beyond auth
- Feature flags disable functionality without frontend disable
- `TERMINOLOGY_MODE=local-reference` means codes not externally validated
- No rate limit on queue production/consumption
- No redaction of PHI in logs (though correlation IDs used)
- No data retention policy documented
- No formal backup/DR runbook tested recently

### 10.3 Compliance Notes
- RBAC and RLS provide facility-level isolation
- Audit trails via `price_history` trigger and `outbox_replays`
- No PHI in Cloudflare logs (correlation IDs only)
- Session secrets managed via Cloudflare secrets store
- No external data sharing without explicit configuration
- FHIR endpoints protected by full auth middleware

## 11. Testing Coverage

### 10.1 Test Infrastructure
- **Unit tests**: vitest across packages
- **Integration tests**: PostgreSQL-backed (`tests/integration/`)
- **E2E tests**: Playwright (`playwright.config.ts`)
- **Production gates**: `production-gate.mjs`, `staging-gate.mjs`
- **Payment tests**: LivePay checkout tests
- **AI tests**: Sandbox and live Ollama test suites

### 10.2 Coverage Gaps
- No end-to-end patient journey test
- No pharmacy-to-prescription workflow test
- No laboratory module tests
- No PACS/DICOMweb conformance tests
- No payment integration tests (Yo! disabled)
- No AI model integration tests (disabled)
- Limited cross-package integration tests

## 11. Remediation Priorities

### Phase 1 — Core Reliability (immediate)
- Verify laboratory module configuration
- Verify pharmacy/drugshop deployment
- Confirm PACS conformance run status
- Activate or document why features remain disabled

### Phase 2 — Interoperability (short-term)
- Integrate licensed terminology service
- Configure payment provider (Yo! / LivePay)
- Enable AI/live Ollama with proper credentials
- Enable PACS/DICOMweb with conformance verification

### Phase 3 — Extended capabilities (medium-term)
- Medical device gateway
- Advanced reporting and analytics
- Ledger anchoring cryptographic workflow
- Public health reporting exports

---
*This audit was conducted 2026-11-27. No production data was modified, no migrations applied, no secrets exposed. All findings based on code inspection and configuration review.*