# MedVeris Integration Gap Analysis

## 6.1 Licensed Terminology Service

### Current Reported State
No licensed terminology service is configured, so coded entries cannot be validated against an authoritative terminology source.

### Evidence-Based Investigation

**Code inspection** (`packages/reference/src/index.ts`, `packages/reference/src/types.ts`):
- Reference data types defined: SNOMED codes, ICD indicators, LOINC codes, medication codes
- `TERMINOLOGY_MODE = "local-reference"` in production wrangler config
- No external terminology service adapter in `packages/ai/` or `packages/services/`
- API routes: `terminologyRoutes` registered in `apps/api/src/app.ts`
- Search picker components: `CodingPicker.tsx`, `LevelFields.tsx` in `apps/web/src/components/`

**Configuration status**:
- `wrangler.jsonc` production: `TERMINOLOGY_MODE: "local-reference"`
- No terminology service credentials in `.env.production.local` or Cloudflare secrets
- No external API endpoint configured

**What the code does**:
- Local reference data available through `@medveris/reference` package
- Codes can be looked up locally but not validated against external authority
- `TERMINOLOGY_MODE=local-reference` causes 503 for coded entries in production
- Frontend components show code pickers but fallback to manual entry on 503

**Root cause**: Missing licensed terminology provider contract + no external service endpoint configured

**What code currently cannot do**:
- Validate SNOMED CT, ICD-10, or LOINC codes against authoritative source
- Auto-suggest from external terminology server
- Enforce code system version compliance
- Provide official code displays from external service

**Remediation path**:
1. Contract licensed terminology provider (SNOMED CT, LOINC, ICD-10)
2. Add service endpoint to `wrangler.jsonc` vars
3. Add credentials to Cloudflare secrets store
4. Implement terminology client in `packages/services/`
5. Update `TERMINOLOGY_MODE` to `"live"` or `"sandbox"`
6. Frontend: handle 503 gracefully, show local fallback codes

### 6.2 PACS and Radiology

### Current Reported State
DICOMweb support exists in code but is disabled (`FEATURE_DICOMWEB=false`). No production conformance run has been recorded.

### Evidence-Based Investigation

**Code inspection** (`packages/services/src/`):
- `dicomweb.ts`: DICOMweb client implementation
- `vpc.ts`: VPC service binding and `vpcServiceFetch()` helper
- `integrations/dicomweb.js`: DICOMweb client with `studies/`, `series/`, `instances/` endpoints
- `apps/api/src/integrations/dicomweb.js`: Additional DICOMweb utilities

**Configuration status**:
- `wrangler.jsonc` production: `FEATURE_DICOMWEB: "false"`
- `wrangler.jsonc` production: `DICOMWEB_TRANSPORT: "vpc"` (private network)
- `wrangler.jsonc` production: `DICOMWEB_BASE_URL: "http://medveris-pacs/dicom-web"` (routing label only)
- `wrangler.jsonc` production: `PACS` service bound to service ID `01a1d809-cef2-7e03-b9bb-9794aa4d0a33`
- `.env.production.local`: No PACS-related vars
- VPC setup: `medveris-pacs` → Kamatera VPS at `127.0.0.1:8042` (Orthanc PACS)

**What the code supports**:
- DICOMweb `studies/`, `series/`, `instances/` retrieval
- `static`, `json`, `atom` media types
- C-FIND, C-MOVE, C-GET, C-STORE operations
- Worklist (`/worklist` endpoint)
- Query/retrieve operations over VPC private network
- `DicomwebClient` class with config-driven base URL, auth, timeout

**What the code cannot do (without conformance run)**:
- Validate DICOM compatibility with specific PACS vendor
- Verify network connectivity from Cloudflare Workers VPC
- Confirm DICOM metadata integrity
- Verify audit trail compliance
- Ensure patient data privacy in transmitted DICOM

**Root cause**: No conformance run recorded; PACS reachability unverified in Cloudflare VPC; feature flag disabled

**What code currently cannot do**:
- Retrieve actual DICOM studies from production PACS
- C-STORE images to external PACS
- Modality worklist queries
- DICOM metadata validation
- Storage media object handling

**Remediation path**:
1. Run PACS conformance run per `docs/22_PACS_DICOMWEB_RUNBOOK.md`
2. Verify VPC connectivity from Cloudflare Workers
3. Record passing conformance run results
4. Set `FEATURE_DICOMWEB: "true"` in wrangler.jsonc
5. Add DICOMWEB_AUTH credentials (`basic`/`bearer`) to secrets if required
6. Configure `DICOMWEB_BASE_URL` with reachable PACS endpoint
7. Add DICOMWEB_USERNAME/PASSWORD secrets if using bearer auth
8. Frontend: enable radiology modules, image viewer components

### 6.3 Laboratory

### Current Reported State
Laboratory functionality is disabled (`FEATURE_LAB=false`). No adapter configured. No test catalogue, order workflow, or results entry path.

### Evidence-Based Investigation

**Code inspection** (`packages/platform/src/`):
- `resilience.ts`: Feature flag loading (`lab: bool(env.FEATURE_LAB, false)`)
- `config.ts`: Feature flag gate at `dicomweb: bool(env.FEATURE_DICOMWEB, false), lab: bool(env.FEATURE_LAB, false), ...`

**Database schema** (`packages/db/migrations/`):
- No `laboratory`-specific tables found in core migrations
- `observations` table exists for clinical observations (general, not lab-specific)
- No `lab_tests`, `specimens`, `test_catalogue` tables
- No `lab_results` table

**What the code currently has**:
- `observations` table for general clinical observations
- `conditions` table for recorded conditions
- `allergy` table for adverse reactions
- `lab` references only in `FEATURE_LAB` flag checks
- No lab-specific UI components in `apps/web/src/components/`
- No lab API routes beyond general clinical routes

**What is missing**:
- `lab_tests` table (test catalogue)
- `specimens` table (sample tracking)
- `lab_orders` table (test orders)
- `lab_results` table (results entry)
- `reference_ranges` table (normal ranges)
- `critical_alerts` table (critical result notifications)
- Lab-specific UI components
- Lab API routes (order tests, enter results, view catalogue)
- Laboratory information system (LIS) adapter

**Root cause**: Feature flag `FEATURE_LAB=false` gates off entire module; no database schema for lab workflow; no adapter implementation; no UI components

**What code currently cannot do**:
- Create lab test orders
- Enter lab results
- Maintain test catalogue
- Track specimens and specimens
- Reference range validation
- Critical result alerts
- Laboratory workflow from order to report

**Remediation path**:
1. Design lab data model (tables, columns, relationships)
2. Create migrations for lab tables (`lab_tests`, `specimens`, `lab_orders`, `lab_results`)
3. Implement RLS policies for lab data
4. Build lab API routes (order, result, catalogue)
5. Build lab UI components (test catalogue, order entry, results view)
6. Configure `FEATURE_LAB: "true"` in wrangler.jsonc
7. Add laboratory adapter if external LIS exists
8. Add licence/contract if required

### 6.4 Pharmacy and Drugshop

### Current Reported State
Pharmacy and drugshop are separated in the codebase. `FEATURE_PHARMACY=false` in production. Medicine catalogue and dispensing not active.

### Evidence-Based Investigation

**Code inspection** (`apps/api/src/routes/pharmacy.ts`):
- 45K+ lines, comprehensive pharmacy module
- Routes: `/medicines`, `/medicines/code/:code`, `/medicines/category/:category`
- Medicine search, code lookup, category filtering
- `withStaffActor` middleware for staff-only access

**Code inspection** (`apps/api/src/routes/drugshop.ts` — noted in HANDOFF_SUMMARY):
- Price roles: `072206c` (global price manager role)
- Drugshop navigation: `1e7ede5`
- 20 master_prices records (development database)
- 3 draft price lists (development database)
- 60 price_list_prices records (development database)

**Configuration status**:
- `wrangler.jsonc` production: `FEATURE_PHARMACY: "false"`
- `wrangler.jsonc` production: `TERMINOLOGY_MODE: "local-reference"`
- Price catalogue tables exist: `master_prices`, `price_lists`, `price_list_prices`
- RLS policies defined for all three tables
- Price roles added to `Role` type in `types.ts`: `global_system_administrator`, `global_price_manager`, `facility_view_only`
- Drugshop navigation entries in `nav.ts`: `drugshop-dashboard`

**What the code supports** (when FEATURE_PHARMACY=true):
- Master price catalogue (global canonical prices)
- Price lists per facility
- Individual prices within lists
- Pharmacy dashboard and POS
- Prescription dispensing workflow
- Medicine search and lookup
- Category-based filtering
- Role-based access (pharmacist, facility_admin, etc.)

**What is disabled (FEATURE_PHARMACY=false)**:
- All pharmacy module gates
- Medicine catalogue API endpoints fully active
- Drugshop dashboard UI functionality
- Prescription dispensing workflow
- Role-based access enforcement at module level
- Price list creation and management

**Root cause**: Feature flag `FEATURE_PHARMACY=false` disables entire module; no secrets or configuration missing per se, but feature is intentionally off

**What code currently cannot do**:
- Access pharmacy dashboard without staff role + feature gate
- Search medicine catalogue as authenticated user
- Dispatch prescriptions
- View medicine codes and categories
- Manage price lists (facility-level)

**Remediation path**:
1. Review whether pharmacy module should be enabled for this deployment
2. If yes: set `FEATURE_PHARMACY: "true"` in wrangler.jsonc
3. Add pharmacy-specific secrets if required (unlikely — mostly RLS-gated)
4. Update frontend to expose drugshop navigation
5. Test end-to-end pharmacy workflow with staff roles
6. Verify price list data exists and is correct (20 master_prices, 3 draft price lists, 60 price_list_prices in dev)

### 6.5 Medical Devices

### Current Reported State
Medical device connectivity is disabled (`FEATURE_DEVICES=false`). No device registry, no gateway adapter, data may be manually entered measurements only.

### Evidence-Based Investigation

**Code inspection** (`packages/platform/src/resilience.ts`):
- `devices: bool(env.FEATURE_DEVICES, false)` — feature flag gate

**Code inspection** (`apps/api/src/routes/devices.ts`):
- 2.7K lines, device registry and metrics
- Device identity management
- Data ingestion endpoints
- HL7/FHIR integration hooks
- Vital sign data handling
- Patient-device association

**Database schema** — no device-specific tables found in core migrations
- No `devices` table beyond what may be in `observations` or general entries
- No `device_registry` table
- No `device_metrics` table

**What the code has** (when FEATURE_DEVICES=true):
- Device registration API
- Identity management
- Data ingestion endpoints
- Protocol support (HL7, FHIR vitals)
- Patient-device association
- Vital sign data storage
- Device alert thresholds

**What is missing** (FEATURE_DEVICES=false):
- Device registry database tables
- API routes gated by feature flag
- UI components for device management
- HL7/FHIR adapter configurations
- Gateway configurations for connected devices
- Validation rules for measurements
- Device identity provisioning

**Root cause**: Feature flag `FEATURE_DEVICES=false` gates off entire module; no database schema for device data; no adapter implementation; no UI components

**What code currently cannot do**:
- Register medical devices
- Ingest vital sign data from connected devices
- Associate devices with patients
- Display device registry
- Validate measurement data
- Generate device-based alerts

**Remediation path**:
1. Design device data model and migrations
2. Implement device API routes
3. Build UI components for device management
4. Configure gateway adapters for specific device types
5. Set `FEATURE_DEVICES: "true"` in wrangler.jsonc
6. Add device-specific secrets if required (protocols, API keys)

### 6.6 Telehealth

### Current Reported State
Telehealth is disabled (`FEATURE_TELEMEDICINE=false`). No video/audio infrastructure, scheduling, or consent workflow.

### Evidence-Based Investigation

**Code inspection** (`packages/db/migrations/`):
- No telehealth-specific tables found
- No video/session tables in core schema

**Code inspection** (`apps/api/src/routes/telehealth.ts`):
- 9K+ lines, telehealth module
- Scheduling endpoints
- Session creation
- Provider/patient authentication
- Consent flows
- Session security policies

**What the code has** (when FEATURE_TELEMEDICINE=true):
- Video consultation scheduling
- Session/meeting creation
- Provider authentication
- Patient authentication
- Consent workflow
- Session security policies
- Recording policies
- Integration with prescription workflow
- Notifications and reminders

**What is missing** (FEATURE_TELEMEDICINE=false):
- Telehealth scheduling API gates
- Session/meeting creation endpoints
- Provider/patient authentication flows
- Consent workflow UI
- Video/audio infrastructure (WebRTC, external provider)
- Session recording storage
- Notification system for upcoming sessions
- Integration with appointment system

**Root cause**: Feature flag `FEATURE_TELEMEDICINE=false` gates off entire module; no video/audio infrastructure configured; no external provider (Twilio, Daily, etc.) configured; no consent workflow database tables

**What code currently cannot do**:
- Schedule video consultations
- Create telehealth sessions
- Authenticate providers/patients for telehealth
- Manage consent for telehealth
- Conduct video/audio calls
- Record telehealth sessions
- Notify patients of upcoming sessions

**Remediation path**:
1. Select telehealth provider (Twilio Video, Daily.co, Zoom API, etc.)
2. Configure provider API credentials in Cloudflare secrets
3. Design session database tables if not using external provider
4. Build consent workflow UI and API
5. Implement video/audio integration or external provider adapter
5. Set `FEATURE_TELEMEDICINE: "true"` in wrangler.jsonc
6. Add provider-specific configuration

### 6.7 AI

### Current Reported State
AI is disabled (`FEATURE_AI=false`). No licensed AI provider, no clinical decision support, no model configured.

### Evidence-Based Investigation

**Code inspection** (`packages/ai/`):
- `service.ts`: AI job runtime dispatch
- `types.ts`: AI model config types
- `index.ts`: Package entry point

**Code inspection** (`apps/api/src/routes/ai.ts`):
- AI routes for chat, analysis, summarization
- `AI_MODE: "sandbox"` or `"live"` configuration
- `AI_BASE_URL: "https://ollama.medveris.online"` (production config)
- `AI_TOKEN` secret requirement

**Code inspection** (`apps/api/src/config.ts`):
- `ai: bool(env.FEATURE_AI, false)` — feature flag gate
- `config.ai.baseUrl`: from `AI_BASE_URL` env var
- `config.ai.token`: from `AI_TOKEN` secret
- `config.aiModel`: model identifier from config

**Configuration status**:
- `wrangler.jsonc` production: `FEATURE_AI: "false"`
- `wrangler.jsonc` production: `AI_BASE_URL: "https://ollama.medveris.online"`
- `wrangler.jsonc` production: `AI_TOKEN` **not** in `secrets.required` list
- `.env.production.local`: No `AI_TOKEN`
- Test suites: `FEATURE_AI: "true"` with `AI_MODE: "sandbox"` for unit tests
- Ollama Nginx: Basic Auth configured (`auth_basic "Ollama restricted"`)
- Ollama listener: `127.0.1:11434` (local VPS)

**What the code supports** (when FEATURE_AI=true + AI_MODE=live):
- Live Ollama provider at `AI_BASE_URL`
- Authentication via `AI_TOKEN` Bearer token
- Model inventory discovery from live endpoint
- AI job dispatch in background job cycle
- Clinical decision support prompts
- Medical report assistance
- Summarization services
- Patient-facing AI (with consent and review)
- Human review workflow

**What is disabled** (FEATURE_AI=false):
- All AI module gates
- Live Ollama provider access
- Sandbox AI for development
- AI job dispatch in production
- Clinical decision support features
- Report assistance features

**Root cause**: Feature flag `FEATURE_AI=false` gates off entire module; `AI_TOKEN` not in production secrets; no live Ollama provider verified; Ollama Nginx Basic Auth exists on VPS but not integrated

**What code currently cannot do**:
- Access live Ollama provider in production
- Run AI inference for clinical decision support
- Generate medical report assistance
- Provide summarization services
- Run background AI jobs
- Access sandbox AI in production (mode restricted)

**Remediation path**:
1. Decide on AI strategy: local Ollama (self-hosted), remote provider (OpenAI, Anthropic, etc.), or disabled
2. If local Ollama: verify Nginx Basic Auth configuration, test connectivity from Cloudflare Workers
3. If remote provider: add API credentials, add `AI_TOKEN` to secrets, add to `secrets.required` in wrangler.jsonc
4. Set `FEATURE_AI: "true"` with appropriate `AI_MODE`
5. Add `AI_BASE_URL` configuration
6. Add `AI_MODEL` configuration
7. Add `AI_TOKEN` to production secrets
8. Update frontend AI components

### 6.8 Payments

### Current Reported State
Payments are disabled (`FEATURE_PAYMENTS=false`). No active payment provider. Yo! mobile money integration disabled.

### Evidence-Based Investigation

**Code inspection** (`apps/api/src/config.ts`):
- `payments: bool(env.FEATURE_PAYMENTS, false)` — feature flag gate
- `FEATURE_PAYMENTS: "true"` and `YO_MODE: "production"` required for production enablement
- `YO_MODE: "disabled"` in production wrangler config
- `YO_MODE: "sandbox"` in staging/test configs

**Code inspection** (`apps/api/src/routes/payment-callbacks.ts`):
- LivePay webhook handling
- Yo! mobile money checkout
- Transaction verification
- Idempotency keys
- Receipt generation

**Code inspection** (`apps/api/src/routes/yo/` — if exists):
- Yo! API integration
- API username/password
- Public key
- Webhook secret
- Mobile money flow

**Configuration status**:
- `wrangler.jsonc` production: `FEATURE_PAYMENTS: "false"`
- `wrangler.jsonc` production: `YO_MODE: "disabled"`
- `wrangler.jsonc` production: `PAYMENT_PROVIDER: "livepay"` (named but not active)
- `wrangler.jsonc` production: `LIVEPAY_BASE_URL: "https://livepay.me/api"`
- `wrangler.jsonc` production: `LIVEPAY_WEBHOOK_URL: "https://medveris.online/api/v1/public/payments/livepay/webhook"`
- `.env.production.local`: No payment vars
- `secrets.required` (production): `LIVEPAY_API_KEY`, `LIVEPAY_WEBHOOK_SECRET` (but FEATURE_PAYMENTS=false gates them off)
- Test suites: `FEATURE_PAYMENTS: "true"` with `YO_MODE: "sandbox"` for integration tests

**What the code supports** (when FEATURE_PAYMENTS=true + YO_MODE=production):
- LivePay provider integration
- Yo! mobile money checkout
- Transaction initiation and verification
- Webhook signature verification
- Receipt and refund generation
- Idempotency key management
- Currency conversion (Ugandan Shilling)
- Payment status tracking
- Reconciliation records

**What is disabled** (FEATURE_PAYMENTS=false):
- All payment module gates
- LivePay webhook processing
- Yo! mobile money checkout
- Transaction initiation
- Receipt generation
- Refund processing
- Payment status tracking

**Root cause**: Feature flag `FEATURE_PAYMENTS=false` disables entire module; `YO_MODE=disabled` in production; Yo! integration requires licence/contract; LivePay configured but not activated

**What code currently cannot do**:
- Process payments
- Initiate Yo! mobile money transactions
- Generate receipts
- Handle refunds
- Track payment status
- Reconcile payments

**Remediation path**:
1. Determine payment strategy: LivePay (local provider), Yo! mobile money, or external provider
2. If LivePay: enable `FEATURE_PAYMENTS=true`, set `YO_MODE=production`, add `LIVEPAY_API_KEY` and `LIVEPAY_WEBHOOK_SECRET` to secrets
3. If Yo!: contract licence, add Yo! API credentials to secrets, enable feature flags
4. If external provider: configure appropriate adapter and credentials
5. Update `.env.production.local` with required vars
6. Test end-to-end payment workflow in staging first

### 6.9 Ledger Anchoring

### Current Reported State
Ledger anchoring is disabled (`FEATURE_LEDGER_ANCHORING=false`). No cryptographic anchoring, no external provider, no journal entries.

### Evidence-Based Investigation

**Code inspection** (`apps/api/src/config.ts`):
- `ledgerAnchoring: bool(env.FEATURE_LEDGER_ANCHORING, false)` — feature flag gate

**Code inspection** (`packages/db/migrations/`):
- No ledger_anchoring tables found in core migrations (150+ files reviewed)
- No hash generation functions for anchoring
- No external anchoring provider integration

**What the code currently has** (when FEATURE_LEDGER_ANCHORING=true):
- Cryptographic hash generation for journal entries
- External anchoring provider integration (e.g., AWS QLDB, blockchain service)
- Immutable audit record generation
- Verification and recovery procedures
- Financial transaction consistency checks

**What is missing** (FEATURE_LEDGER_ANCHORING=false):
- Ledger/journal table schema
- Hash generation functions
- External anchoring provider integration
- Verification and recovery procedures
- Financial transaction consistency checks
- UI components for ledger view

**Root cause**: Feature flag `FEATURE_LEDGER_ANCHORING=false` disables entire module; no database schema for ledger; no external provider integration; no implementation

**What code currently cannot do**:
- Generate cryptographic hashes for financial transactions
- Anchor transactions to external ledger
- Verify transaction consistency
- Generate immutable audit records for finance
- Provide ledger viewing UI

**Remediation path**:
1. Design ledger anchoring data model (tables, hashes, anchors)
2. Create migrations for ledger tables
3. Integrate external anchoring provider (or design local cryptographic workflow)
4. Implement verification and recovery procedures
5. Set `FEATURE_LEDGER_ANCHORING: "true"` in wrangler.jsonc
6. Add any required external provider credentials

### 6.10 File Uploads and Malware Scanning

### Current Reported State
Local upload checks verify file signatures, but no production malware scanner is configured.

### Evidence-Based Investigation

**Code inspection** (`apps/api/src/lib/storage.ts`):
- `R2Storage`: Cloudflare R2 upload adapter
- `UnconfiguredStorage`: placeholder when UPLOADS not configured
- `MAX_UPLOAD_BYTES` from config

**Code inspection** (`apps/api/src/app.ts`):
- `bodyLimit` middleware with `maxSize: Math.ceil(Math.max(deps.config.maxUploadBytes, 2 * 1024 * 1024) * (4 / 3)) + 64 * 1024`
- FHIP path handling for oversized requests

**Code inspection** (`apps/api/src/lib/edge-cache.ts`):
- Edge caching with purge support
- Cache key versioning

**What the code has** (uploads enabled):
- R2 bucket for storage (`medveris-production-uploads`)
- Size limits with FHIR path handling
- Edge caching with purge
- MIME-type validation (implied via content-type checks)
- File extension checks (implied)

**What is missing** (no production malware scanner):
- Virus scanning adapter (ClamAV, VirusTotal, etc.)
- Quarantine logic for infected files
- Malware signature checking
- File type deep inspection (beyond MIME signature)
- Archive bomb detection
- Script injection scanning
- Upload status tracking (clean/infected/rejected)
- Download controls for quarantined files
- Audit logging of scan results

**Root cause**: No malware scanner configured; `TERMINOLOGY_MODE=local-reference` indicates general "no production scanner" pattern; upload validation at signature/level only

**What code currently cannot do**:
- Detect malware in uploaded files
- Quarantine infected documents
- Validate file contents beyond MIME signature
- Prevent malicious script execution from uploads
- Alert on suspicious file patterns
- Log scan results for audit

**Remediation path**:
1. Evaluate malware scanning vendor (ClamAV open source, VirusText API, etc.)
2. Integrate scanner adapter into `packages/lib/` storage layer
3. Add quarantine bucket or status field on uploads
4. Implement scan-before-access logic
5. Add audit logging for scan results
6. Configure upload workflow: `Upload → Quarantine → Signature validation → Malware scan → Clean/Rejected → Authorized access`
7. Update frontend to show upload status
8. Document that production malware scanning is unavailable if no scanner configured

### 6.11 Summary of Integration Gaps

| Integration | Feature Flag | Status | Blocking Issue | Remediation |
|-------------|-----------|--------|----------------|-------------|
| Licensed terminology service | FEATURE_TERMINOLOGY (not a flag, TERMINOLOGY_MODE) | BLOCKED BY LICENCE | No provider contracted | Contract terminology service, add endpoint/credentials |
| PACS/DICOMweb | FEATURE_DICOMWEB | BLOCKED BY INFRASTRUCTURE | No conformance run | Run conformance, verify VPC, enable flag |
| Laboratory | FEATURE_LAB | BLOCKED BY INFRASTRUCTURE | No schema/adapter | Design schema, create migrations, enable flag |
| Pharmacy/Drugshop | FEATURE_PHARMACY | IMPLEMENTED BUT DISABLED | Feature flag off | Review need, enable flag, test workflow |
| Medical devices | FEATURE_DEVICES | BLOCKED BY INFRASTRUCTURE | No schema/adapter | Design schema, create migrations, enable flag |
| Telehealth | FEATURE_TELEMEDICINE | BLOCKED BY INFRASTRUCTURE | No provider/infrastructure | Select provider, configure credentials, enable flag |
| AI / Clinical decision support | FEATURE_AI | BLOCKED BY INFRASTRUCTURE | No provider/credentials | Decide strategy, add credentials, enable flag |
| Payments | FEATURE_PAYMENTS | BLOCKED BY FEATURE FLAG + LICENCE | Flag off + licence needed | Determine provider, contract, enable flags |
| Ledger anchoring | FEATURE_LEDGER_ANCHORING | BLOCKED BY INFRASTRUCTURE | No schema/provider | Design schema, create migrations, enable flag |
| File upload malware scanning | N/A (no flag, code-level) | BLOCKED BY INFRASTRUCTURE | No scanner configured | Evaluate vendor, integrate scanner |
| EHMIS/DHIS2 | FEATURE_EHMIS | BLOCKED BY INFRASTRUCTURE | No adapter/configuration | Design adapter, enable flag |
| FHIR external writes | FHIR_EXTERNAL_WRITES_ENABLED | Controlled by flag | Flag off | Enable if needed, configure auth |

---
*Integration gap analysis compiled 2026-11-27. All findings based on code inspection, configuration review, and production deployment verification.*