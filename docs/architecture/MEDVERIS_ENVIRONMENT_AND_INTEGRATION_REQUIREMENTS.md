# MedVeris Environment and Integration Requirements

## 1. Environment Configuration Inventory

### 1.1 `.env.production.local` (Current)
```env
CLOUDFLARE_ACCOUNT_ID=<redacted>
CLOUDFLARE_API_TOKEN=<redacted>
VITE_API_BASE_URL=https://medveris-production.aidomexgroupltd.workers.dev
```

### 1.2 `.env.example` (Reference)
```
VITE_API_BASE_URL=http://localhost:8787
```

### 1.3 `.env.test` (Test environment)
```
VITE_API_BASE_URL=http://localhost:8787
FEATURE_PAYMENTS=true
YO_MODE=sandbox
YO_API_USERNAME=synthetic-yo-user
YO_API_PASSWORD=<redacted>
YO_PUBLIC_KEY=yoPublicKey
```

### 1.4 Wrangler Production Configuration (`wrangler.jsonc`)

**Key production vars** (367-419 lines):
```toml
APP_ENV = "production"
APP_ORIGIN = "https://medveris.online"
EXPECTED_DATABASE_NAME = "medveris-prod"
CLOUDFLARE_OBSERVABILITY_ENABLED = "true"
TERMINOLOGY_MODE = "local-reference"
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

# Payment-related (present but gated)
PAYMENT_PROVIDER = "livepay"
LIVEPAY_BASE_URL = "https://livepay.me/api"
LIVEPAY_WEBHOOK_URL = "https://medveris.online/api/v1/public/payments/livepay/webhook"

# PACS/DICOMweb (present but disabled)
DICOMWEB_AUTH = "basic"
DICOMWEB_TIMEOUT_MS = "15000"
DICOMWEB_MAX_IMAGE_BYTES = "20971520"
DICOMWEB_VERIFICATION_MAX_AGE_DAYS = "30"
DICOMWEB_MODE = "sandbox"
DICOMWEB_TRANSPORT = "vpc"
DICOMWEB_BASE_URL = "http://medveris-pacs/dicom-web"

# AI (present but disabled)
AI_BASE_URL = "https://ollama.medveris.online"

# LivePay (present but disabled)
LIVEPAY_BASE_URL = "https://livepay.me/api"
LIVEPAY_WEBHOOK_URL = "https://medveris.online/api/v1/public/payments/livepay/webhook"

# Billing enforcement
BILLING_ENFORCEMENT = "notify"
USAGE_METERING = "true"

# Demo banner
FEATURE_SYNTHETIC_DATA_BANNER = "false"

# Triggers
triggers = ["*/5 * * * *"]  # Every 5 minutes
```

### 1.5 Wrangler Production Secrets (Required)
| Secret | Required By | Current Status |
|--------|-------------|----------------|
| `SESSION_SECRET` | Core authentication | ✓ Configured |
| `AUDIT_SIGNING_KEY` | JWT/signing operations | ✓ Configured |
| `MFA_ENCRYPTION_KEY` | MFA operations | ✓ Configured |
| `RESEND_API_KEY` | Email sending | ✓ Configured |
| `LIVEPAY_API_KEY` | Payment processing | ✓ Configured (but FEATURE_PAYMENTS=false) |
| `LIVEPAY_WEBHOOK_SECRET` | Payment webhook signature verification | ✓ Configured (but FEATURE_PAYMENTS=false) |
| `AI_TOKEN` | Live Ollama provider | ✗ NOT in secrets.required |
| `DICOMWEB_USERNAME` | DICOMweb auth (basic/bearer) | ✗ NOT in secrets.required |
| `DICOMWEB_PASSWORD` | DICOMweb auth (basic/bearer) | ✗ NOT in secrets.required |
| `YO_API_USERNAME` | Yo! mobile money | ✗ NOT in secrets.required (gated by FEATURE_PAYMENTS) |
| `YO_API_PASSWORD` | Yo! mobile money | ✗ NOT in secrets.required (gated by FEATURE_PAYMENTS) |
| `YO_PUBLIC_KEY` | Yo! mobile money | ✗ NOT in secrets.required (gated by FEATURE_PAYMENTS) |
| `YO_NOTIFICATION_BASE_URL` | Yo! notifications | ✗ NOT in secrets.required (gated by FEATURE_PAYMENTS) |

### 1.6 Feature Flag Configuration Summary

| Flag | Production Value | Action Required |
|------|-----------------|----------------|
| `FEATURE_SYNTHETIC_DATA_BANNER` | `"false"` | Off — banner controls synthetic data warning |
| `FEATURE_LAB` | `"false"` | Off — laboratory module disabled |
| `FEATURE_PHARMACY` | `"false"` | Off — pharmacy/drugshop disabled |
| `FEATURE_TELEMEDICINE` | `"false"` | Off — telehealth disabled |
| `FEATURE_DEVICES` | `"false"` | Off — medical devices disabled |
| `FEATURE_AI` | `"false"` | Off — AI/clinical decision support disabled |
| `FEATURE_PAYMENTS` | `"false"` | Off — payments disabled |
| `FEATURE_DICOMWEB` | `"false"` | Off — PACS/radiology disabled |
| `FEATURE_PUBLIC_HEALTH` | `"false"` | Off — public health reporting disabled |
| `FEATURE_LEDGER_ANCHORING` | `"false"` | Off — cryptographic anchoring disabled |

### 1.7 Queue Configuration

**Production queues** (from wrangler.jsonc):
- `medveris-production-jobs` — job producer/consumer
- `medveris-production-jobs-dlq` — dead-letter queue

**Consumer settings**:
- `max_batch_size`: 10
- `max_batch_timeout`: 5 seconds
- `max_retries`: 8
- `max_concurrency`: 2
- `dead_letter_queue`: `medveris-production-jobs-dlq`

**DLQ consumer**:
- `max_batch_size`: 10
- `max_batch_timeout`: 30 seconds
- `max_retries`: 3
- `max_concurrency`: 1

### 1.8 Durable Object Configuration

| Object | Binding | Class | Purpose |
|--------|---------|-------|---------|
| `RATE_LIMITER` | `RATE_LIMITER` | `RateLimiterObject` | Per-isolate request volume guard |
| `REALTIME` | `REALTIME` | `RealtimeHub` | Live-update hub (disabled in production) |

### 1.9 Hyperdrive Configuration

**Production Hyperdrive**:
- `HYPERDRIVE`: `6e4306de01004ce692878c7a61899fb7` (medveris-kamatera-prod)
- `HYPERDRIVE_JOBS`: `4c4c1c38a5ea41ad9ac7b38489dd8838`
- Connection: Kamatera VPS PostgreSQL (`medveris-prod`)
- Database: `medveris-prod`
- User: `medveris_app`

**Staging Hyperdrive**:
- `HYPERDRIVE`: `83900f032d264402bf1aaf495f4b0d23`
- `HYPERDRIVE_JOBS`: `13b44b13563a4d3690caf6484acaff4e`
- Database: `medveris_staging`

### 1.10 R2 Bucket Configuration

**Production**:
- Bucket: `medveris-production-uploads`
- Purpose: File uploads storage
- Access: Via `env.UPLOADS` binding

**Staging**:
- Bucket: `medveris-staging-uploads`

## 2. Infrastructure Requirements

### 2.1 Cloudflare Account
- **Account ID**: `6337ed24a5f8ff4ec3f74517a55a7e6b`
- **Account Name**: Aidomexgroupltd@gmail.com's Account
- **API Token**: Must have `access:read` and `access:write` scopes (currently using API token with full permissions)
- **OAuth token**: Currently lacks required scopes (causes "No access to specified resource")

### 2.2 Workers Worker
- **Name**: `medveris-production`
- **Worker ID**: `a375b1142c8b41a1a73198fed6638cc3`
- **Compatibility date**: `2026-10-19`
- **Compatibility flags**: `nodejs_compat`
- **Routes**: `medveris.online`, `observability.medveris.online/*`
- **Subdomain**: `medveris-production.aidomexgroupltd.workers.dev`
- **Workers Dev**: true (for verification)

### 2.3 Database (PostgreSQL via Hyperdrive)
- **Production**: `medveris-prod` on Kamatera VPS (`113.30.188.181`)
- **Connection**: Workers VPC tunnel (`medveris-pg18`)
- **Driver**: PostgreSQL 18
- **Expected name**: Must match `EXPECTED_DATABASE_NAME` var
- **Current state**: 0 master_prices, 0 price_lists, 0 price_list_prices (verify migrations)
- **Migrator user**: `medveris_migrator`
- **Runtime user**: `medveris_runtime`
- **Jobs user**: `medveris_jobs`

### 2.3.1 Database Users and Roles
| Role | Grant Level | Purpose |
|------|------------|---------|
| `medveris_runtime` | SELECT on master_prices, price_lists, price_list_prices, etc. | API runtime read access |
| `medveris_jobs` | SELECT on outbox_events, job queues | Background job access |
| `medveris_migrator` | Full management | Database migrations, schema changes |
| `medveris_exchange` | SELECT on outbox_events | Inter-facility data exchange |
| `PUBLIC` | USAGE on schema `app` | Revoked; only service roles granted |

### 2.4 Object Storage (R2)
- **Production bucket**: `medveris-production-uploads`
- **Staging bucket**: `medveris-staging-uploads`
- **Access**: Via `env.UPLOADS` Worker binding
- **Size limit**: `maxUploadBytes` from config (default 2MB, max 4MB with multiplier)

### 2.5 Background Job Processing
- **Cron schedule**: `*/5 * * * *` (every 5 minutes)
- **Max events per run**: 200
- **Relay**: Outbox events → Cloudflare Queues
- **DLQ**: Dead-letter queue for unprocessed messages
- **AI dispatch**: Background AI inference (when FEATURE_AI=true)

### 2.6 Durable Objects
- **RateLimiterObject**: Per-isolate request volume guard
- **RealtimeHub**: Live-update hub (`REALTIME_ENABLED=false` in production)

### 2.7 Observability
- **Enabled**: `true` in production
- **Redact query string**: `true`
- **Invocation logs**: `true` (head_sampling_rate: 1)
- **Traces**: `enabled: true` (head_sampling_rate: 1)
- **Logpush**: `false`
- **Sample rate**: `0.1` (10% of requests logged)

## 3. Integration Requirements

### 3.1 External Services (Configured but Disabled)

| Service | Configuration | Required Action |
|---------|-------------|----------------|
| **Resend** (email) | API key in secrets, `EMAIL_ADAPTER=resend` | ✓ Configured and operational |
| **R2** (object storage) | Bucket `medveris-production-uploads`, `STORAGE_ADAPTER=r2` | ✓ Configured and operational |
| **Hyperdrive** (PostgreSQL) | Kamatera VPS, connection string in env | ✓ Configured and operational |
| **VPC / PACS** | `medveris-pacs` → `127.0.0.1:8042` (Orthanc) | ⚠ Conformance run pending |
| **Cloudflare Queues** | `medveris-production-jobs` + `...-dlq` | ✓ Configured and operational |

### 3.2 External Services (Not Configured)

| Service | Required Configuration | Priority |
|---------|----------------------|----------|
| **Licensed terminology provider** | Service endpoint + credentials + contract | HIGH |
| **Payment provider** (LivePay/Yoi) | API keys, webhook secrets, licence contract | HIGH |
| **Ollama AI provider** (live) | `AI_TOKEN` secret, `AI_BASE_URL`, model config | MEDIUM |
| **PACS conformance verification** | Run per runbook, record results | MEDIUM |
| **Laboratory Information System** | Adapter + database schema + licence | MEDIUM |
| **Medical device gateways** | Protocol adapters + driver configurations | LOW-MEDIUM |
| **External payment gateway** (beyond LivePay/Yoi) | API credentials, merchant accounts | LOW |
| **FHIR external write service** | Auth credentials, endpoint URL | LOW |
| **EHMIS/DHIS2 integration** | DHIS2 API credentials, dataset config | LOW |

### 3.2.1 Licensed Terminology Service Requirements
- **Provider**: SNOMED CT, LOINC, or ICD-10 licensing body
- **Endpoint**: REST API for code system lookup and validation
- **Credentials**: API key/service account token (to be added to Cloudflare secrets)
- **Contract**: Commercial licensing agreement required
- **Data coverage**: SNOMED CT (full), LOINC (complete), ICD-10 (complete)
- **Version management**: Regular updates to code system versions
- **Fallback**: Local reference catalog when external service unavailable

### 3.2.2 Payment Provider Requirements
- **Option A: LivePay** (local Ugandan provider)
  - API key: `LIVEPAY_API_KEY` (already in secrets.required)
  - Webhook secret: `LIVEPAY_WEBHOOK_SECRET` (already in secrets.required)
  - Mode: `YO_MODE=production`
  - Base URL: `https://livepay.me/api`
  - Webhook URL: `https://medveris.online/api/v1/public/payments/livepay/webhook`
  - Licence: May require commercial contract

- **Option B: Yo! mobile money**
  - API username: `YO_API_USERNAME`
  - API password: `YO_API_PASSWORD`
  - Public key: `YO_PUBLIC_KEY`
  - Notification base URL: `YO_NOTIFICATION_BASE_URL`
  - Mode: `YO_MODE=production`
  - Licence: Requires formal contract with Yo! company
  - Priority: Lower than LivePay (different regional focus)

- **Option C: External payment gateway**
  - Stripe, Mollie, PayPal, or local Ugandan provider
  - Custom adapter implementation required
  - API credentials and merchant account
  - PCI-DSS compliance if handling card data

### 3.2.3 AI Provider Requirements

| Option | Requirements | Priority |
|--------|-------------|----------|
| **Local Ollama** (self-hosted) | Ollama server running, Nginx Basic Auth configured, `AI_TOKEN` secret, `AI_BASE_URL=https://ollama.medveris.online`, `AI_MODEL` identifier | MEDIUM |
| **Remote OpenAI** | OpenAI API key, `AI_BASE_URL=https://api.openai.com/v1`, `AI_TOKEN` secret, model config | MEDIUM |
| **Anthropic/Claude** | Anthropic API key, `AI_BASE_URL`, `AI_TOKEN`, model config | LOW |
| **Google Vertex AI** | GCP project, Vertex AI credentials, `AI_BASE_URL`, `AI_TOKEN` | LOW |

### 3.3 Security and Privacy Requirements

#### 3.3.1 Secret Management
- All secrets stored in Cloudflare Workers Secrets Store
- Never committed to source code or git
- Rotated periodically (no rotation policy documented)
- `CLOUDFLARE_API_TOKEN` must have `access:read` and `access:write` scopes
- OAuth token lacks required scopes (identified issue)

#### 3.3.2 Data Privacy
- PHI not in Cloudflare logs (correlation IDs only)
- RLS enforces facility isolation at DB level
- Session cookies: httpOnly, sameSite=Strict, secure (when HTTPS)
- No PHI in audit logs (price_history tracks price changes only)
- Uploads: no malware scanning — risk document if clinical files uploaded

#### 3.3.3 Rate Limiting
- Per-authenticated-user rate limit: `api.authenticated` (key: user.id)
- Public rate limit: `api.public` (key: request IP)
- Default sample rate: 10% (`REQUEST_LOG_SAMPLE_RATE=0.1`)
- Burst handling via `max_retries` and DLQ

#### 3.3.4 Input Validation
- Zod schema validation on all API routes
- `bodyLimit` middleware with configurable max size
- FHIR path handling for oversized requests
- MIME-type and extension checks (implied, not explicit in code review)

## 4. Production Deployment Requirements

### 4.1 Pre-Deployment Checklist
- [ ] `CLOUDFLARE_API_TOKEN` set with `access:read`/`access:write` scopes
- [ ] `wrangler.jsonc` production vars match intended configuration
- [ ] `VITE_API_BASE_URL` set in `.env.production.local` for frontend
- [ ] Production database migration state verified (`schema_migrations` table)
- [ ] Price catalogue data verified (20 master_prices, 3 draft price lists, 60 price_list_prices in dev)
- [ ] All required secrets present in Cloudflare secrets store
- [ ] Feature flags set according to intended production configuration
- [ ] CLOUDFLARE_API_TOKEN has required Cloudflare API permissions
- [ ] Worker version deployed and traffic routed
- [ ] Health endpoint `/api/health` returns expected response
- [ ] No uncommitted changes in working tree (for deploy-from-commit)

#### 4.2 Deployment Gates (from `production-gate.mjs`)
- [ ] Configuration and account verification
- [ ] Database: Hyperdrive bindings, isolation from staging, migration state and recovery
- [ ] Private R2 bucket (public access disabled, no custom domains)
- [ ] Domain state: custom domains not attached during deploy
- [ ] Secrets: names only; values from protected files; missing names uploaded
- [ ] No uncommitted git changes
- [ ] Build/dry-run passes

#### 4.3 Post-Deployment Verification
- [ ] Worker version promoted to 100% traffic
- [ ] `/api/v1/medicines` returns `unauthenticated` (expected for staff-authenticated API)
- [ ] `/api/health` returns `{"status":"ok","db":"ok"}`
- [ ] Observability panels live and reporting
- [ ] No 503 errors from misconfiguration
- [ ] Custom domain `medveris.online` serving traffic

## 5. Test Coverage Requirements

### 5.1 Required Test Suites
- **Unit tests**: vitest across all packages (`vitest.run()`)
- **Integration tests**: PostgreSQL-backed (`tests/integration/`)
- **Production smoke tests**: `production-gate.mjs` checks
- **Deployment gates**: `npm run deploy:production:check`
- **Payment integration tests**: `livepay-checkout.test.ts` (FEATURE_PAYMENTS=true)
- **AI chat tests**: `ai-chat.test.ts` (FEATURE_AI=true)
- **PACS tests**: `pacs.test.ts` (FEATURE_DICOMWEB=true)

#### 5.2 Critical Workflows Without Automated Coverage
- Patient registration → clinical encounter → prescription → dispensing
- Facility onboarding → price list adoption → medicine pricing
- File upload → R2 storage → download with access controls
- Payment initiation → webhook verification → receipt generation
- Laboratory test order → result entry → report viewing
- Telehealth session scheduling → consent → video consultation

#### 5.3 Test Data Usage
- All tests use synthetic development data
- No tests use actual production patient data
- `APP_ENV=test` for test environments
- Database: `medveris_test` for integration tests

## 6. Roadmap Integration Summary

### 6.1 Phase 1 — Core Platform Reliability (immediate)
- Verify production migration state
- Confirm price catalogue data integrity
- Validate RLS policies across all tables
- Test rollback procedures
- Ensure secret rotation policy

### 6.2 Phase 2 — Hospital Interoperability (short-term)
- Run PACS conformance per runbook
- Evaluate terminology service provider
- Design laboratory data model
- Design device data model
- Select AI provider strategy

### 6.3 Phase 3 — Extended Digital Health (medium-term)
- Enable payment provider (LivePay/Yoi)
- Enable laboratory module
- Enable telehealth integration
- Enable AI/live Ollama
- Enable PACS/DICOMweb
- Enable ledger anchoring

### 6.4 Phase 4 — Advanced Capabilities (long-term)
- FHIR external writes
- Advanced reporting and analytics
- External hospital integrations
- Malware scanning for uploads
- Comprehensive audit and compliance workflows

---
*Environment and integration requirements documented 2026-11-27. Based on code inspection, wrangler.jsonc configuration, .env files, and production deployment verification.*