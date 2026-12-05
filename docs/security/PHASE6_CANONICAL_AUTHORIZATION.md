# Phase 6: Canonical authorization decision point

Status: implemented behind `AUTHZ_ENFORCEMENT`, default `off`. Date: 2026-12-05.
Decisions: DEC-01 C (hybrid bridge; legacy role bundles stay authoritative until a recorded cut-over), DEC-02 C.

## What exists

| Piece | Location |
|---|---|
| Route → action resolver | `packages/authz/src/matrix/route-resolver.ts` (`resolveRouteBinding`, `canonicalRoutePath`) |
| Coverage-gap bindings | `packages/authz/src/matrix/actions/enhancements.ts` (17 actions, all `legacy`) |
| New exemptions | `/api/health`, `/public/billing-documents/:token`, `/me/capabilities` |
| Decision point | `apps/api/src/auth/canonical-authorization.ts`, mounted after `authMiddleware` |
| Coverage test | `tests/unit/authz-route-coverage.test.ts`: every route in the live Hono table (805 unique) resolves |
| Mode test | `tests/integration/authz-enforcement.test.ts` |

Resolution prefers the pattern with the most literal segments, then a non-wildcard, then a specific method over `ALL`.
So `/patients/discover` never resolves as `/patients/:key`, and `GET /fhir/r4/AuditEvent/:id` beats `ALL /fhir/r4/*`.

## Modes

- **off** (default): the middleware returns immediately. Behaviour is byte-identical to before this phase.
- **shadow**: computes `decideAction()` for the resolved entry, lets the route run, then compares.
  - When the outcomes disagree it emits `authz.shadow_divergence` (metric) and `authz_shadow_divergence` (log).
  - Each record carries the method, pattern, action, reason, status and kind: `canonical-stricter`, `canonical-looser` or `unmapped`.
  - The response is never changed (integration-tested).
- **enforce**:
  - Unregistered actions get 403.
  - A canonical denial on an entry with `status: "canonical"` gets 403 before the route runs.
  - `legacy` and `unresolved` entries keep their route predicates until each is promoted in a reviewed change.

The shadow actor carries roles, tenant, patient, MFA, platform roles and unit/department scope. Resource context is route-level only (no row lookup), so care-team, ownership and separation-of-duties checks that need the row stay in the route and in RLS. Expect `canonical-looser` divergences on those until resource resolvers are added per domain.

## Cut-over procedure (not performed)

1. Run `shadow` in staging and collect divergences for at least one full business cycle.
2. For each action with zero unexplained divergences, promote the matrix entry to `canonical` in a reviewed commit.
3. Switch to `enforce` only by recorded release decision. RLS stays the database backstop throughout.

## Deliberately not done

- **No RLS migration.** `app.has_permission` / `app.in_scope` SQL functions were planned. They are deferred because no policy would use them yet, and an unused security function is review surface without benefit. They should land together with the first RLS policy that needs them.
- **No responsibility-based enforcement.** It stays off, per the roadmap.

## FHIR, DICOM and terminology

- **FHIR R4** (`/fhir/r4/*`):
  - Specific read bindings exist for AuditEvent, Consent, DocumentReference, Organization, Patient, Practitioner, PractitionerRole, Provenance and metadata.
  - The `ALL /fhir/r4/*` catch-all binds to `integration.r4._.manage`. In `enforce` mode it protects every other resource type, including the clinical resource reads (Encounter, Observation, Condition, AllergyIntolerance), which have no specific binding yet.
  - External writes and bulk export remain disabled by configuration (`FHIR_EXTERNAL_WRITES_ENABLED`, `FHIR_BULK_EXPORT_ENABLED`).
  - SMART-on-FHIR scopes are not yet mapped to matrix permissions. When they are, a scope should narrow, never widen, the resolved permission.
- **DICOMweb**: radiology image access binds to `radiology.images.view` through the radiology routes. The PACS proxy keeps its own tenant-bound study lookup, and `FEATURE_DICOMWEB` stays off.
- **Terminology**:
  - `/terminology/*` reads are bound per operation (`$lookup`, `$validate-code`, `$expand`, `$translate`, autocomplete and fields).
  - `/public/terminology/status` is a documented public exemption.
