# Patient identity compatibility matrix

- **Branch:** `fix/ci-plan-name-test`
- **Reviewed HEAD:** `75fc4d66c38e45ee0ba1b47d0ac74849203712bb`
- **Report date:** 2026-12-04

## Canonical baseline (preserved)

| Identifier | Scope | Mutability | Purpose | Status |
|---|---|---|---|---|
| `patients.id` (UUID) | database identity | immutable | canonical database identity | preserved |
| `patients.public_id` (`MV-XXXX-XXXX-XXXX-XXXX`) | system-wide | immutable | stable system identity; FHIR identifier; old cards/links resolve | preserved |
| `tenant_patient_links.local_mrn` | facility-specific | immutable once issued | human-readable facility record number | preserved |
| `patients.merged_into` / survivor | merge resolution | immutable after merge | preserves identity references and audit history | preserved |
| `patients.created_tenant_id` | origin facility | immutable | origin facility | preserved |

## Competing MVS identifiers (not approved)

| Identifier | Source | Status | Compatibility note |
|---|---|---|---|
| `patients.patient_number` (`MVS-XXX-000`) | MVS migration 161 | present in test DB; DEC-07 unresolved | treat as derived alias only if approved; do not replace `public_id` |
| `patients.patient_number_tenant_id` | MVS migration 161 | present in test DB | origin facility for MVS number |
| `patients.patient_number_assigned_at` | MVS migration 161 | present in test DB | assignment timestamp |
| `tenants.patient_id_prefix` | MVS migration 161 | present in test DB | permanent prefix |
| `tenant_patient_sequences` | MVS migration 161 | present in test DB | per-tenant sequence |

## Registration-path coverage

| Path | public_id | tenant link | local_mrn | patient_number trigger | FHIR/merge compatibility |
|---|---|---|---|---|---|
| Reception assisted registration | yes | yes | yes | yes (created_tenant_id) | public_id stable; merge preserves |
| Patient enrollment | existing patient | yes if missing | yes | unchanged | uses survivor public_id/patient_number |
| Emergency temporary registration | yes | yes | yes (fixed) | yes (created_tenant_id) | public_id stable; merge preserves |
| Data exchange import | yes | yes | yes | yes (created_tenant_id) | public_id stable |
| Auth self-registration | yes | no | no | no (created_tenant_id null) | no facility context; policy decision needed |
| Maternity newborn patient creation | yes (fixed) | yes (fixed) | yes (fixed) | yes (created_tenant_id) | public_id stable; merge preserves |

## Merge behavior

- `patient_enrollment_lookup` resolves both `public_id` and `patient_number` to the survivor.
- `merged_into` redirects to survivor; survivor retains `public_id`.
- FHIR facade uses `public_id` as identifier.
- Existing MRNs remain resolvable because lookups use stored values.

## Constraints and uniqueness

- `patients.public_id` unique.
- `tenant_patient_links (tenant_id, patient_id)` unique.
- `tenant_local_mrn_unique`: `(tenant_id, local_mrn)` unique where `local_mrn` not null.
- `patients.patient_number` unique where not null (MVS, test DB only).
- `patients.patient_number` format check `^MVS-[A-Z]{3}-[0-9]{3,}$` (test DB only).

## MRN double-hyphen defect

- `localMedicalRecordNumber("kampala-clinic", "MV-AAAA-BBBB-CCCC-7XYZ")` returns `MRN-KAMPALA--AAAABBBBCCCC7XYZ` because `facilitySlug.slice(0,8)` = `kampala-` and the template adds `-`.
- Impact: cosmetic only; stored MRNs remain resolvable; no uniqueness/security impact.
- Existing test asserts the current output; no format change made.
- Recommended future format (if approved): strip a trailing hyphen from the slug slice or use a normalized 8-char facility code, while preserving all existing MRNs and documenting legacy/new formats.
- Risk of changing generator: mixed old/new MRN formats, integration/search/report/patient-facing references may depend on exact stored strings; requires compatibility strategy and approval.

## FHIR and interoperability

- FHIR Patient identifier exposure uses `public_id` (and MVS `patient_number` where implemented in branch).
- DICOMweb/PACS and terminology facade rely on stable patient identity.
- No change made to FHIR identifiers in this pass.

## Outstanding

- DEC-07/DEC-08 unresolved.
- Auth self-registration tenant-link policy unresolved.
- Integration/concurrency tests for public ID and MRN uniqueness not yet added.
