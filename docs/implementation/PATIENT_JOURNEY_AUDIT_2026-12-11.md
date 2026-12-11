# End-to-end patient journey: audit and gap checklist (2026-12-11)

**Base:** `origin/master` `05dd55c` (PRs #53 telehealth and #54 price-list import merged; migration ledger to 203 on master, 202 pending in PR #52).
**Branch:** `feat/patient-journey-e2e`. First new migration: `204`.
**Governance:** `ENHANCEMENTS.md` and `docs/architecture/PHASE0_ENHANCEMENTS_DECISION_LOG.md` are authoritative. DEC-07 is deferred, so this work does not touch the identifier schema (`patients.patient_number`, migration 161) or how identifiers are allocated. `FEATURE_UNIVERSAL_BILLING`, `FEATURE_SIX_AREA_NAVIGATION` and `AUTHZ_ENFORCEMENT` stay off or in shadow mode.

Each row records what the audit actually found on master and what this branch does about it. "Exists" means verified by reading code and running its tests, not assumed.

## 1. Environments

| Item | Finding |
|---|---|
| Production / staging | Both run master `5100d90` (ledger to 201) per the 2026-12-11 release record. Master has since gained 203 (#54); 202 (#52) is approved but unmerged and queued behind medveris-93's release. |
| Release route | Local scripts over SSH tunnels to `medveris-contabo` (see the release-route memory). GitHub deploy workflows cannot reach staging PACS or the loopback production DB. |
| Test DB used here | A private throwaway Postgres 14 container (`medveris-journey-test`, 127.0.0.1:55441), rebuilt with `db:setup`, `db:migrate` and `db:seed`, so no other session's test run is touched. |

## 2. Patient registry

| Requirement | Finding on master | Action |
|---|---|---|
| One registry per tenant, permanent UUID | Global MPI `patients` plus `tenant_patient_links`; UUID and immutable `public_id` | Exists |
| Tenant-unique patient number | Migration 161 (MVS sequence, unique index) | Exists; **not changed (DEC-07)** |
| Duplicate detection | `findPossibleDuplicates`, override with reason, candidate review queue, merge workflow | Exists |
| Safe concurrent registration | Advisory locks on idempotency key and name+DOB, unique-violation handling | Exists |
| Search by number, name, DOB | `/patients/discover` (purpose-bound, audited, rate-limited, field projection) | Exists |
| Search by **phone** | Not searched by discovery | **Gap: add** (the phone is matched but never returned) |
| Search by **encounter** | Not possible | **Gap: add** exact encounter-UUID lookup, scoped to the tenant |
| Active encounter context in results | Not returned | **Gap: add** (state, opened-at and ID only; no reason or clinical content) |

## 3. Encounter journey

| Stage | Route(s) on master | Finding |
|---|---|---|
| Reception, registration | `POST /reception/patients`, `/patients/enroll` | Exists |
| Encounter, check-in | `POST /encounters` (creates `arrived`), appointment check-in, queue entry | Exists |
| Nursing/triage | `POST /encounters/:id/triage`, `/triage/complete` | Exists |
| Doctor | Clinical entries (auto-starts `in-progress`), `POST /encounters/:id/transitions` | Exists |
| Lab / radiology | `POST /diagnostic-orders`, results, finalize, radiology reports and sign | Exists |
| Review | Results visible on encounter timeline and orders | Exists |
| Pharmacy | `POST /medication-orders`, review, `POST /dispenses` (idempotent, lot-checked) | Exists |
| Billing/cashier | `GET/POST /encounters/:id/billable|bill`, invoices, payments, cash, mobile money | Exists |
| Discharge/follow-up | Transition to `completed`, follow-ups, referrals, inpatient discharge | Exists |
| Medical records | Patient workspace, records role, timeline | Exists |
| Database-enforced lifecycle | None: `encounters.state` is a CHECK list only; any writer could reopen a closed encounter | **Gap: add migration 204 guard** |

## 4. Server-side role permissions

| Requirement | Finding | Action |
|---|---|---|
| Per-tenant roles: reception, nurse, doctor, lab, radiology, pharmacist, billing, cashier, records, tenant admin | All exist as legacy role bundles (`receptionist`, `nurse`, `clinician`, `laboratory`/`lab_validator`, `radiology`/`radiographer`/`radiologist`, `pharmacist`, `billing_officer`, `finance` as cashier, `records`, `facility_admin`). There is no separate `cashier` role: `finance` and `billing_officer` take payments. | No new role (DEC-01 C: legacy bundles stay authoritative) |
| Search does not grant record access | Discovery projects fields by purpose; the workspace composes sections by role; clinical and finance routes keep their own role checks | Exists; **add cross-department negative tests** |

## 5. Post-commit events

The outbox already exists: rows are written in the business transaction, so an event exists only if the work commits; delivery is leased with retries, reclaim and dead-lettering; the consumer de-duplicates through `processed_outbox_events`; and `outbox_events.idempotency_key` is unique.

| Spec event | On master | Action |
|---|---|---|
| `patient.registered` | none (only `patient.enrolled` for linking an existing identity) | **add** |
| `patient.updated` | no demographic edit route exists | **cannot emit: outstanding (no source action)** |
| `encounter.created` | emitted | keep |
| `encounter.checked_in` | none | **add** (encounter created `arrived`, planned→arrived) |
| `triage.completed` | `encounter.triaged` | **add** canonical name alongside |
| `consultation.started` / `completed` | none | **add** (entering / leaving `in-progress`) |
| `lab.order.created` / `radiology.order.created` | `diagnostic.order.created` (both types) | **add** typed names alongside |
| `lab.result.verified` | `lab.result.finalized` | **add** alongside |
| `radiology.report.verified` | `radiology.report.final` | **add** alongside |
| `prescription.created` | none for clinical medication orders; `pharmacy.prescription.issued` in POS | **add** |
| `prescription.dispensed` | `medication.dispensed` | **add** alongside |
| `invoice.created`, `payment.received` | emitted with these names | keep |
| `encounter.discharged` | none | **add** (encounter completed by transition, inpatient discharge or ED disposition) |

Existing event names are kept because consumers and replay tooling key on them. Journey events carry IDs only (no names, phone numbers, complaints or results) and a deterministic idempotency key, so a retried request cannot write the same journey event twice.

## 6. Data integrity

| Requirement | Finding | Action |
|---|---|---|
| Tenant/patient/encounter FKs | FKs exist; the encounter's patient is not checked against the tenant's registry | **add guard: encounter patient must be linked to the tenant** |
| Status transitions | Enforced only in application code | **add `encounters` state guard** (terminal states final; never back to `planned`) |
| Indexes | No index for "active encounter of a patient in a tenant" | **add partial index** |
| Unique constraints | Idempotency, one open encounter per appointment/queue entry, one invoice line per recommendation/supply, dispense idempotency | Exist |
| Additive and backward-compatible | | 204 adds only triggers and an index; rollback file provided |

## 7. Tenant security gate

| Requirement | Finding | Action |
|---|---|---|
| No cross-tenant patient/encounter access, including guessed UUIDs | Routes filter on `tenant_id` and on `tenant_patient_links`; forced RLS on tenant tables. `patients` itself is a global MPI readable by staff, so the link check is what isolates | **add tests with another tenant's real UUIDs** |
| Tenant from membership, not client | `auth.activeTenant` from the session membership | Exists; covered by tests |
| Sensitive actions audited | Hash-chained audit on registration, search, discovery, encounter, orders, results and billing | Exists |
| No patient data in logs, errors or search responses | Discovery projects fields; request errors log code and path only | Journey events carry IDs only; **add test** that phone and encounter searches do not echo the phone |

## 8. Frontend

| Requirement | Finding | Action |
|---|---|---|
| Shared patient search in every department | `PatientPicker` (recent + purpose-bound discovery) in 19 pages; `QueuesPage` still lists `/patients/recent` only | **switch `QueuesPage` to `PatientPicker`**; picker hint and options show phone search and the active visit |
| Active encounter context, worklists, loading/empty/error states, responsive layout | `EncounterPicker`, department work queues and visit board exist with these states | Exists |

## 9. Encounter charges

| Requirement | Finding | Action |
|---|---|---|
| Approved tenant prices only | `/encounters/:id/bill` charges `service_catalog.price` only when `price_status = 'approved'`, the item is active and not Free; DB trigger `invoice_item_test_price` backs it up | Exists |
| Cost vs selling price | Invoice lines use the selling `price`; unit cost lives in inventory/POS tables only | Exists |
| Unverified prices never billable | `price_status` gate plus DB guard; #54 limits billable price-list lines to `approved_operational` | Exists |
| No duplicate charges / stock deductions | Unique `invoice_items_recommendation_once` / `_supply_once`; dispense idempotency key; lot row lock | Exists; **covered in the journey test** |

## 10–14

Tests, the release report and the release steps are tracked in `docs/implementation/PATIENT_JOURNEY_RELEASE_REPORT_2026-12-11.md`.
