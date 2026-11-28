# MedVeris Capability Matrix

**Status Legend**:
- **OPERATIONAL**: Fully functional, end-to-end tested in production
- **PARTIALLY OPERATIONAL**: Functioning but with limitations or disabled features
- **IMPLEMENTED BUT DISABLED**: Code exists, flag controls activation
- **IMPLEMENTED BUT NOT CONFIGURED**: Code implemented but feature flags off / secrets missing
- **CONFIGURATION AVAILABLE — EXTERNAL SERVICE UNAVAILABLE**: Feature flag on but service unreachable
- **PLACEHOLDER ONLY**: UI exists, no backend API or database support
- **NOT IMPLEMENTED**: No code, no UI, no database schema
- **BLOCKED BY LICENCE OR CONTRACT**: Licence/contract required before activation
- **BLOCKED BY INFRASTRUCTURE**: Infrastructure (VPC, Hyperdrive, etc.) not ready
- **BLOCKED BY DATA**: Data migration or seeding required
- **REQUIRES SECURITY REMEDIATION**: Security issues must be resolved first

## Module Inventory and Status

| Module | Code exists | UI exists | API exists | Database ready | Integration configured | Security verified | Production deployed | End-to-end tested | Actual status |
|--------|------------|-----------|------------|----------------|----------------------|-------------------|---------------------|-------------------|---------------|
| **Core patient record management** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Appointment scheduling** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Queue management** (pharmacy, theatre) | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Facility registration** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **User authentication** | ✓ | ✓ | ✓ | ✓ | ✓ (Cloudflare auth) | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **RBAC / Role-based access** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Row-level security** | ✓ | N/A | ✓ | ✓ | N/A | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Email sending** (Resend) | ✓ | N/A | ✓ | N/A | ✓ (API key configured) | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **File uploads** (R2) | ✓ | ✓ | ✓ | ✓ | ✓ (R2 bucket) | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Job queue processing** | ✓ | N/A | ✓ | ✓ | ✓ (Cloudflare Queues) | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Health check endpoint** | ✓ | N/A | ✓ | N/A | N/A | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Observability** (traces, logs) | ✓ | N/A | ✓ | N/A | ✓ (Cloudflare) | ✓ | ✓ | ✓ | **OPERATIONAL** |

### B. Platform Administration

| Module | Code exists | UI exists | API exists | Database ready | Integration configured | Security verified | Production deployed | End-to-end tested | Actual status |
|--------|------------|-----------|------------|----------------|----------------------|-------------------|---------------------|-------------------|---------------|
| **Platform operator console** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Facility administration** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Global price catalogue** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Role management** | ✓ | ✓ | ✓ | ✓ | ✓ (Cloudflare) | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Permissions matrix** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Audit logs** (price_history) | ✓ | N/A | ✓ | ✓ | N/A | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Observability panels** | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Schema migration management** | ✓ | N/A | ✓ | ✓ | N/A | ✓ | ✓ | ✓ | **OPERATIONAL** |

### C. Core Hospital Operations

| Module | Code exists | UI exists | API exists | Database ready | Integration configured | Security verified | Production deployed | End-to-end tested | Actual status |
|--------|------------|-----------|------------|----------------|----------------------|-------------------|---------------------|-------------------|---------------|
| **Patient registration** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Clinical consultations** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Prescriptions** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Inventory management** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Billing** | ✓ | ✓ | ✓ | ✓ | N/A | ✓ | ✓ | limited | **PARTIALLY OPERATIONAL** |
| **Payments** (Yo! / LivePay) | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_PAYMENTS=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **Pharmacy/drugshop** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_PHARMACY=false) | ✓ | ✓ | limited | **IMPLEMENTED BUT DISABLED** |

### D. Extended Capabilities

| Module | Code exists | UI exists | API exists | Database ready | Integration configured | Security verified | Production deployed | End-to-end tested | Actual status |
|--------|------------|-----------|------------|----------------|----------------------|-------------------|---------------------|-------------------|---------------|
| **Laboratory** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_LAB=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **PACS / Radiology** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_DICOMWEB=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **Telehealth** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_TELEMEDICINE=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **Medical devices** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_DEVICES=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **AI / Clinical decision support** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_AI=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **Public health reporting** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_PUBLIC_HEALTH=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **EHMIS / DHIS2** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_EHMIS=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **Ledger anchoring** | ✓ | N/A | ✓ | ✓ | ⚠ (FEATURE_LEDGER_ANCHORING=false) | ✓ | ✗ | ⚠ | **BLOCKED BY INFRASTRUCTURE** |
| **Terminology service** | ✓ | N/A | ✓ | ✓ | ⚠ (no licensed provider) | ✓ | ✗ | ⚠ | **BLOCKED BY LICENCE OR CONTRACT** |

### E. External Integrations

| Module | Code exists | UI exists | API exists | Database ready | Integration configured | Security verified | Production deployed | End-to-end tested | Actual status |
|--------|------------|-----------|------------|----------------|----------------------|-------------------|---------------------|-------------------|---------------|
| **Resend email** | ✓ | N/A | ✓ | N/A | ✓ (API key in secrets) | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **R2 object storage** | ✓ | ✓ | ✓ | ✓ | ✓ (bucket configured) | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **Hyperdrive (PostgreSQL)** | ✓ | N/A | ✓ | ✓ | ✓ (Kamatera VPS) | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **VPC / PACS** | ✓ | ✓ | ✓ | ✓ | ⚠ (PACS on VPC, conformance pending) | ✓ | ✓ | ⚠ | **CONFIGURATION AVAILABLE — EXTERNAL SERVICE UNAVAILABLE** |
| **Cloudflare Queues** | ✓ | N/A | ✓ | ✓ | ✓ (jobs, dlq configured) | ✓ | ✓ | ✓ | **OPERATIONAL** |
| **LivePay / Yo! payments** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_PAYMENTS=false, YO_MODE=disabled) | ✓ | ✗ | ⚠ | **BLOCKED BY FEATURE FLAG** |
| **Ollama AI (sandbox)** | ✓ | ✓ | ✓ | ✓ | ⚠ (AI_MODE can be sandbox) | ✓ | ✗ | ⚠ | **BLOCKED BY FEATURE FLAG** |
| **Ollama AI (live)** | ✓ | ✓ | ✓ | ✓ | ⚠ (FEATURE_AI=false, no AI_TOKEN in prod secrets) | ✓ | ✗ | ⚠ | **BLOCKED BY FEATURE FLAG + CREDENTIALS** |
| **FHIR external writes** | ✓ | ✓ | ✓ | ✓ | ⚠ (FHIR_EXTERNAL_WRITES_ENABLED=false) | ✓ | ✗ | ⚠ | **BLOCKED BY FEATURE FLAG** |

---
*Matrix compiled 2026-11-27. Status based on code inspection, configuration review, and production deployment verification. "Code exists" means the feature has database tables, API routes, and/or backend implementation. "UI exists" means React components/pages are present. "API exists" means Hono routes are registered. "Database ready" means migration tables/columns exist. "Production deployed" means the Worker version in production supports the feature.*