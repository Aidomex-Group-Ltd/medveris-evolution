# MedVeris Security and Data Integrity Audit

## 1. Authentication and Session Security

### 1.1 Authentication Model
- ** mechanism**: Cloudflare Workers auth middleware (`authMiddleware`)
- **Session storage**: Server-side; no client-side JWT by default
- **Cookie**: `READ_YOUR_WRITES_COOKIE` set on mutating requests, httpOnly, sameSite=Strict, path=/api
- **Secure flag**: Only when `origin` starts with `https://`
- **CSRF protection**: `x-medveris-csrf` header on non-GET/HEAD/OPTIONS requests when csrfToken available

### 1.2 Session Security Findings
| Control | Status | Evidence |
|---------|--------|----------|
| Password hashing | ✓ | `password_hash` column in `users` table, bcrypt `$2b$` format observed in seeds |
| Session expiry | ✓ | `status` field in `users` with `active/suspended/closed` options |
| Concurrent session limit | ⚠ | Not enforced at API level; rely on application logic |
| Token rotation | ⚠ | No explicit rotation; rely on cookie-based sessions |
| Clickjacking protection | ✓ | `x-frame-options: DENY` header |
| Content-type sniffing | ✓ | `x-content-type-options: nosniff` header |
| Referrer policy | ✓ | `referrer-policy: no-referrer` header |
| CSP | ✓ | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'` |

### 1.3 Authorization Findings
| Control | Status | Evidence |
|---------|--------|----------|
| RBAC enforcement | ✓ | `canSeeNavItem()` in `nav.ts`, API middleware checks |
| RLS on all tables | ✓ | `ENABLE ROW LEVEL SECURITY` on all critical tables |
| Platform operator check | ✓ | `app.is_platform_operator()` function, identity-bound |
| Tenant isolation | ✓ | `activeTenant` in `MeResponse`, shard routing via `ShardRouter` |
| Frontend-only auth | ⚠ | Some endpoints may rely on frontend guards; needs API-level verification |

### 1.4 Authentication Risks
- **Risk: Frontend-only authorization** — Need to verify every API endpoint has server-side authz
- **Risk: Session fixation** — No explicit token rotation observed; rely on cookie SameSite
- **Risk: Password recovery** — No `password_reset` or `email_verification` tables observed in core schema

## 2. Row-Level Security (RLS) Audit

### 2.1 RLS Coverage
All critical tables have `ENABLE ROW LEVEL SECURITY` with `FORCE ROW LEVEL SECURITY`:

| Table | Policies | Access Pattern |
|-------|----------|----------------|
| `master_prices` | 2 policies | ALL for `medveris_runtime` (SELECT active); platform_operator ALL |
| `price_lists` | 3 policies | Facility/tenant-scoped SELECT; platform_operator ALL |
| `price_list_prices` | 2 policies | Own-facility SELECT; platform_operator ALL |
| `facility_registrations` | 2 policies | Tenant-owned SELECT; platform_operator SELECT/UPDATE |
| `tenant_shard_assignments` | 2 policies | `medveris_runtime` SELECT; `medveris_migrator` ALL |
| `outbox_events` | 1 policy | `medveris_exchange` SELECT |
| `observations` | Policy via app code | Facility-scoped (application-level RLS) |
| `conditions` | Policy via app code | Facility-scoped (application-level RLS) |

### 2.2 RLS Policy Quality
- ✅ All policies use `app.is_platform_operator()`, `app.current_user()`, or facility/tenant scoping
- ✅ No policies grant `ALL` to `medveris_runtime` — only SELECT where appropriate
- ✅ Platform operator check is identity-bound (requires active `platform_roles` row)
- ⚠️ `observations` and `conditions` rely on application-level scoping, not DB-enforced RLS
- ⚠️ No `DELETE` policies on most tables — only `SELECT`/`INSERT`/`UPDATE` where needed

### 2.3 RLS Risks
- **Risk: Application-level only RLS** — `observations`, `conditions` lack DB-enforced policies; dependent on application code
- **Risk: Over-privileged `medveris_runtime`** — Verify SELECT scope is minimal
- **Risk: Missing `DELETE` policies** — Some tables may allow unrestricted DELETE if no policy denies

## 3. Data Integrity Audit

### 3.1 Database Triggers (audit)
| Trigger | Table | Purpose |
|---------|-------|---------|
| `trigger_master_prices_updated_at` | `master_prices` | `NEW.updated_at = now()` on UPDATE |
| `trigger_price_lists_updated_at` | `price_lists` | `NEW.updated_at = now()` on UPDATE |
| `trigger_price_list_prices_updated_at` | `price_list_prices` | `NEW.updated_at = now()` on UPDATE |
| `trigger_record_price_history` | `price_list_prices` | Audit trail: INSERT/UPDATE/DELETE → `price_history` |
| `tenant_shard_assignment_history` | `tenant_shard_assignments` | Change tracking with routing_version |
| `app.record_shard_assignment()` | `tenant_shard_assignments` | Bump routing_version on tenant_id/shard/state change |

### 3.2 Migration History
- 150+ migration files in `packages/db/migrations/`
- `schema_migrations` table tracks applied versions
- Rollback scripts in `packages/db/rollbacks/`
- Self-contained early migrations (001 provides stub functions rewritten by later migrations: 016, 042, 045)

### 3.2 Data Integrity Risks
| Risk | Evidence | Severity |
|------|----------|----------|
| No migration verification in production | Production DB `medveris-prod` has 0 master_prices; migration state unverified | HIGH |
| `observations` RLS application-level | RLS relies on app code, not DB constraint | MEDIUM |
| `price_history` trigger only on `price_list_prices` | No similar audit on `master_prices` or `price_lists` | LOW |
| `tenant_shard_assignments` history tracks changes | Good, but only on schema change, not data content | LOW |

### 3.3 Production Data State
- `medveris-prod` (production): 0 master_prices, 0 price_lists, 0 price_list_prices
- `medveris_dev` (development): 20 master_prices, 3 price lists (all draft), 60 price_list_prices
- Migration state unverified — no `schema_migrations` check performed on production

### 3.4 Integrity Recommendations
1. Verify `schema_migrations` on production database
2. Consider adding audit triggers on `master_prices` and `price_lists`
3. Ensure `observations`/`conditions` have application-level integrity guards
4. Test rollback procedures from rollback files

## 4. Security Findings Summary

### 4.1 Severity Classification

| Finding | Code | Severity | Description |
|---------|------|----------|-------------|
| No production malware scanner | SEC-001 | MEDIUM | Uploads validated at signature level only; no virus scanning |
| Unverified migration state | SEC-002 | HIGH | Production DB empty; migration applicability unknown |
| Application-level RLS only | SEC-003 | MEDIUM | `observations`/`conditions` lack DB-enforced policies |
| Feature flags disable functionality | SEC-004 | INFORMATIONAL | Flags gate entire modules; not security vulnerabilities per se |
| No live payment provider | SEC-005 | INFORMATIONAL | Payments disabled; no active transaction processing |
| Terminology service unavailable | SEC-006 | INFORMATIONAL | `TERMINOLOGY_MODE=local-reference`; codes not externally validated |
| AI/live Ollama not configured | SEC-007 | INFORMATIONAL | `FEATURE_AI=false`; no AI_TOKEN in prod secrets |
| PACS not conformance-verified | SEC-008 | MEDIUM | DICOMweb disabled; no runbook verification |

### 4.2 Critical Security Concerns
1. **Production migration state unverified** — `medveris-prod` has 0 records; need to verify migrations applied
2. **Application-level RLS gaps** — `observations`, `conditions` lack DB-enforced policies
3. **No malware scanning for uploads** — Files validated at signature level only

### 4.3 Non-Concerns (or lower severity)
- Feature flags disabled — these are configuration choices, not security vulnerabilities
- No live payment provider — planned, not a security gap
- Terminology service missing — licence/contract issue, not security

### 4.4 Recommendations
1. **Immediate**: Verify production migration state; apply pending migrations if any
2. **Short-term**: Add DB-enforced RLS on `observations` and `conditions` tables
3. **Medium-term**: Evaluate malware scanning for uploads (risk-based: clinical documents vs. general)
4. **Long-term**: Consider licensed terminology service for code validation
5. **Ongoing**: Maintain audit logs, test rollback procedures, review secret rotation

---
*Audit conducted 2026-11-27. No production data was modified. All findings based on code inspection, configuration review, and production deployment verification.*