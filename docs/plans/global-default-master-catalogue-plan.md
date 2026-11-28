# Global Default Master Catalogue — revised plan

Revised plan for the pasted request, written to the user's approved decisions and seven required design corrections. This is a review artifact, not an implementation or a commit. It does not propose any migration, code change, or deployment here; those wait on separate approval, and the Cloudflare staging Worker 1101 investigation stays on a separate track.

## 1. Scope of this plan

A centralized Global Default Master Catalogue covering all four initial categories — **Medicines, Medical supplies, Consumables, Healthcare services** — that is:

- centrally managed by authorized MedVeris administrators,
- automatically available to every newly registered facility across Basic / Standard / Professional through additive registration configuration,
- adoptable by each facility into its own editable facility catalogue,
- usable in POS, billing, pharmacy, and inventory through optional explicit mappings onto the existing substrate,
- separable by tenant, editable by a facility without affecting the global master or other facilities,
- backed by JSON import, validation, duplicate detection, selective import, and audit,
- governed by strict multi-tenant isolation and audit.

The underlying deliverable is **integrate, don't rebuild**: extend the existing authoritative tables wherever practical rather than duplicating them.

## 2. Four-category global catalogue source-of-truth matrix

This answers your Section 1 directly. Every category has one authoritative global substrate; the facility layer is a separate editable working copy or reference, and facility-specific presentation/units/pricing stays with the facility layer.

### 2.1 Medicines

- **Global source of truth for item identity and regulatory data:** a new global regulatory medicine master table (proposed). This is the only new global master. It holds the medicine's identity, regulatory metadata, and regulatory status, and it is separate from pricing.
- **Global source of truth for default pricing identity:** existing `master_prices`, referenced by `code`. It is **not** regulatory and does not become regulatory.
- **Global vs facility scope:** the global regulatory medicine master is global; the facility sees it through facility read access and adopts a facility catalogue item into its own facility catalogue.
- **How a facility browses:** the facility reads the global regulatory medicine master (and the global pricing master where relevant) under the default read access provisioned at registration, with the same deliberate non-regulatory framing already used by `global-medicines.ts`.
- **How a facility adopts:** the facility selects a global medicine and creates a new facility catalogue item that references the global regulatory medicine master and, optionally, a facility price-list price. Adoption creates facility-owned rows; it does not modify the global master.
- **How facility-specific data is maintained:** the facility catalogue item carries the facility's own name/description/packaging/units presentation; facility-specific pricing lives in the existing facility price-list path (`price_list_prices`) against the facility's own default price list; facility-specific regulatory conclusions are not stored on the global master.
- **How regulatory information is kept separate:** regulatory metadata and regulatory status live only on the global regulatory medicine master and, at facility level, on the existing `facility_registrations` regulatory-documentation record. `master_prices` never carries regulatory status; the global regulatory master is never inferred to be approved from the presence of a code, registration identifier, or manufacturer name alone.

### 2.2 Medical supplies

- **Global source of truth:** reuse the existing global pricing master `master_prices` for the global supply identity and default pricing where a supply is represented there; reuse the existing inventory classification model where supplies are inventory items; do not introduce a duplicate global supply master unless review identifies a gap `master_prices` + existing classification cannot cover.
- **Global vs facility scope:** global where represented in `master_prices`; facility-scoped where the facility adopts or creates its own facility catalogue item.
- **How a facility browses:** facility reads the global supply rows it is entitled to under default read access, then adopts a facility catalogue item for the ones it wants.
- **How facility-specific data is maintained:** facility catalogue item for facility presentation/packaging/units; facility price-list path for facility pricing.
- **How regulatory information is kept separate:** medical supplies do not get a pharmaceutical regulatory master in this first implementation; if a supply later needs regulatory tracking, it is added in its own table, not folded into the medicine regulatory master or into `master_prices`.

### 2.3 Consumables

- **Global source of truth:** same shape as medical supplies — reuse the existing global pricing master `master_prices` for the global identity and default pricing where applicable, and reuse existing inventory classification for the inventory/pharmacy identity where the facility stocks it.
- **Global vs facility scope:** global where represented in `master_prices`; facility-scoped through the facility catalogue item.
- **How a facility browses and adopts:** same browse/adopt model as supplies.
- **How facility-specific data is maintained:** facility catalogue item for presentation/packaging/units; facility price-list path for pricing.
- **How regulatory information is kept separate:** consumables are not pharmaceutical regulatory items in this first implementation; any future consumable regulatory metadata goes in its own table, not into the medicine master or `master_prices`.

### 2.4 Healthcare services

- **Global source of truth:** reuse the existing `service_catalog` substrate where it already represents services/procedures/supplies/pharmacy items. The existing table already has `category`, `item_type`, `price`, `currency`, `price_status` (`test`/`approved`), approval/deactivation fields, versioned `service_price_history`, and the invoice-items price guard. It is tenant-scoped today, so the global catalogue relationship for services is established through the global reference path and facility adoption rather than by turning `service_catalog` into a global table.
- **Global vs facility scope:** `service_catalog` is currently tenant-scoped; the global catalogue experience for services is provided through the global search/projection path and facility adoption of a facility catalogue item that references the relevant global reference. The plan does not duplicate `service_catalog`; it reuses it and adds the global/adoption layer above it.
- **How a facility browses:** facility reads the global service/procedure items available to it through the global catalogue read path.
- **How a facility adopts:** facility creates a facility catalogue item that references the relevant global reference and, where relevant, a facility price-list price.
- **How facility-specific data is maintained:** facility catalogue item for presentation; facility price-list path for facility-specific pricing; existing `service_catalog` continues to be the authoritative billing/service substrate.
- **How regulatory information is kept separate:** services/procedures do not carry pharmaceutical regulatory status in this first implementation; the regulatory split applies to medicines.

### 2.5 Why this is reuse, not duplication

- The global regulatory medicine master is new only because medication regulatory identity is genuinely separate from pricing and is not covered by any existing global table.
- `master_prices` stays the global pricing master and is not duplicated.
- `service_catalog` stays the service/supply/pharmacy-item substrate and is not duplicated; the global catalogue experience is layered above it.
- The facility price-list and price-history machinery (`price_lists`, `price_list_prices`, `price_history`) is reused exactly as it is.
- The facility catalogue item table is the only new facility-side table in this first implementation; it is the facility's own editable working copy/reference, not a duplicate of any global table.

## 3. Regulatory medicine master — corrected design

This answers your Section 2.

### 3.1 Separation from the pricing master

The global regulatory medicine master is a separate table from `master_prices`. Reason: NDA approval is not pricing. `master_prices` remains the global pricing identity only and continues to be projected with `regulatoryStatus: "unverified"` where regulatory status is shown from pricing rows, exactly as `global-medicines.ts` already does.

### 3.2 Regulatory states

Only these three states are used on the global regulatory medicine master:

- `unverified` — imported or created item with no authoritative evidence establishing approval.
- `pending` — submitted for regulatory review where the platform supports a review workflow for that item.
- `verified` — authoritative evidence supports the approval/registration status recorded on the item.

An imported item defaults to `unverified` unless authoritative evidence supports a `verified` status. The presence of an item, a registration number, or a manufacturer name alone is never sufficient to infer NDA approval.

### 3.3 Provenance fields for verified records

For verified records, the global regulatory medicine master carries provenance fields appropriate to the evidence:

- regulatory source/authority,
- registration identifier where available,
- verification date,
- verifying authority or authorized reviewer,
- source reference,
- effective dates and status history where appropriate.

Status history is supported by an audit/event trail on the global regulatory master rather than by rewriting the current row into something it is not.

## 4. Default price-list workspace — exact table and uniqueness design

This answers your Section 3.

### 4.1 The authoritative table

The authoritative table for facility price lists is the existing **`price_lists`** table from `packages/db/migrations/121_global_price_catalogue.sql`. There is no separate `facility_price_lists` table; the migration review confirms `price_lists` is the only price-list table and it is the one with the facility write grants and the existing lifecycle.

The existing lifecycle encoded on `price_lists.status` is the one reused here: `DRAFT` / `VALIDATED` / `PENDING_APPROVAL` / `APPROVED` / `PUBLISHED` / `EXPIRED` / `ARCHIVED` — implemented in `global-catalogue.ts` today and preserved unchanged.

### 4.2 Default workspace shape

At successful registration, the facility receives:

- exactly one default price list row in `price_lists`,
- status `DRAFT`,
- owned by the facility (`facility_id` set to the new tenant id, with `tenant_id` set for the workspace context),
- `source_type` indicating the default provisioning origin,
- `source_reference` identifying the registration/provisioning event,
- no fabricated `price_list_prices` rows.

### 4.3 Idempotent creation guard

The safest uniqueness design is a single deferred upsert guarded by the registration transaction. Concretely:

- Within the registration transaction, after the workspace/tenant exists, run an upsert that inserts the default price list only when the facility does not already have its default price list.
- The uniqueness predicate is: exactly one default price list for that facility, identified by a stable combination such as `facility_id` plus a fixed `source_type`/`source_reference` pair, or a dedicated `is_default` flag enforced as “at most one per facility”.
- The upsert is written so that a retry or re-registration does not create a second default price list: it selects the existing default price list and only inserts when none exists.

The recommended concrete constraint is not a broad unique on `facility_id` alone (because facilities legitimately have multiple price lists later), but an explicit “one default per facility” rule implemented as either:

- a partial unique index on `(facility_id)` where `is_default = true`, with a small default-price-list flag added to `price_lists` if the existing schema is enhanced for that, or
- a transactional select-first upsert guarded by the registration transaction and the existing `price_lists_code_key` unique constraint using a stable generated default price-list code per facility.

The plan section that follows proposes the partial unique index approach because it is the most explicit, least error-prone guard: “at most one default price list per facility,” enforced by the database, not by arace-prone application check.

## 5. Subscription plan mapping — confirmed

This answers your Section 4.

### 5.1 Actual plan table

The subscription plan table is `subscription_plans` from `packages/db/migrations/035_pricing_subscriptions_usage.sql`. The plan code constraint is:

```
code text NOT NULL CHECK (code IN ('trial','basic','standard','advanced','enterprise'))
```

The approved approved-version constraint is:

```
CREATE UNIQUE INDEX subscription_plans_one_approved ON subscription_plans(code) WHERE status = 'approved';
```

### 5.2 Actual seed

The approved seed in that migration is:

- `trial` → name `Free trial`, status `approved`.
- `basic` → name `Basic`, status `approved`.
- `standard` → name `Standard`, status `approved`.
- `advanced` → name `Professional`, status `approved`.
- `enterprise` → name `Enterprise`, status `draft`.

The production DB confirms these four approved rows exist exactly as seeded: `trial`, `basic`, `standard`, `advanced` (named “Professional”).

### 5.3 Confirmed mapping

The mapping for this first implementation is:

- Basic → `basic`
- Standard → `standard`
- Professional → `advanced`

This mapping is confirmed against the actual seeded plan table. It does not introduce a new plan code and it does not silently change any existing subscription entitlement; it maps the request's marketing names onto the existing approved plan codes. The provisioning hook applies to eligible plans using these existing codes.

## 6. Facility catalogue and price relationship

This answers your Section 5.

### 6.1 What is linked

The new facility catalogue item table has an optional nullable link to the facility's own facility price-list price in `price_list_prices`. That link is a foreign key to `price_list_prices.id` only when the facility has associated that catalogue item with a price.

### 6.2 Why the foreign key is safe

`price_list_prices.id` is the primary key of the existing `price_list_prices` table, and `price_list_prices.price_list_id` references `price_lists(id) ON DELETE CASCADE`. The write policy on `price_list_prices` restricts writes to price lists owned by the calling user's active facility `facility_admin`/`finance` membership. So a facility catalogue item can reference only a price row that already belongs to a price list, and the existing policy scope already ensures that a facility writes only its own price-list prices.

### 6.3 What the relationship is and is not

- It remains facility-scoped: a facility catalogue item references a price from the facility's own price list.
- It never connects a facility to another facility's price, because `price_list_prices` write scope is already facility-scoped by `price_lists.facility_id`.
- It respects the existing approval/publication lifecycle, because the linked price row carries `approval_status`, `requires_approval`, `approved_by`, `approved_at`, and effective dates exactly as today.
- It allows catalogue items to exist without a price: the link is nullable, so a facility catalogue item can be created before any facility price is set.
- It never modifies `master_prices` when a facility changes its price: facility price changes go through `price_list_prices` and `price_history`, and the existing code already does not mutate `master_prices` for facility pricing.

Inventory/pharmacy/POS mapping columns are deferred to a later integration increment, per your instruction.

## 7. Corrected entity relationship diagram

```
[global regulatory medicine master]          [master_prices]  (existing global pricing master)
  id PK                                        code PK
  code UNIQUE                                      | (no FK to regulatory master; separate identities)
  name, generic_name, active_ingredient,            |
  strength, dosage_form, route, pack_size,           |
  packaging_unit, manufacturer, country_of_           |
  manufacture, nda_registration_number,               |
  regulatory_status, registration_status,             |
  regulatory_source, registration_identifier,         |
  verified_at, verified_by, source_reference,         |
  therapeutic_category, pharmacological_class,        |
  description, effective_from, effective_to,          |
  active, created_by, created_at, updated_by, updated_at

        1
        |
        | optional link (facility catalogue item -> global regulatory medicine master)
        |
        v
[facility catalogue item]  (NEW, facility-scoped)
  id PK
  facility_id FK -> tenants.id
  global_regulatory_id FK/nullable -> global regulatory medicine master.id
  price_list_price_id FK/nullable -> price_list_prices.id  (existing table)
  code
  name
  description
  category  (medicine | medical-supply | consumable | healthcare-service)
  subcategory
  unit_type
  is_service
  packaging_config
  created_by, created_at, updated_by, updated_at

        | optional explicit link at stock/receipt/migration time (deferred)
        v
[inventory_items]  (existing tenant-scoped inventory/pharmacy item identity)
  id PK, tenant_id, item_code, name, ..., classification, medicine_id FK,
  generic_name, brand_name, strength, form, base_unit, unit_cost, selling_price,
  tax_rate, prescription_only, dispensing_scope, ...

[price_lists]  (existing facility price list)
  id PK, code, name, facility_id, tenant_id, source_type, source_reference,
  status, effective_from, effective_to, approved_by, approved_at, active, ...

  1
  |
  | facility price item
  v
[price_list_prices]  (existing)
  id PK, price_list_id -> price_lists(id) ON DELETE CASCADE,
  master_price_code, name, description, category, unit_type, is_service,
  price, currency, cost, markup_percent, is_active, requires_approval,
  approval_status, approved_by, approved_at, effective_from, effective_to, ...

[service_catalog]  (existing service/procedure/supply/pharmacy-item substrate)
  id PK, tenant_id, code, name, category, item_type, price, currency,
  price_status, approved_by, approved_at, active, version, ..., unit_of_measure
```

Key points in the corrected diagram:

- The global regulatory medicine master is new and is the only new global master.
- `master_prices` remains the global pricing master and is not merged with the regulatory master.
- The facility catalogue item optionally links upward to the global regulatory medicine master and optionally links to the facility's own `price_list_prices` row. Both links are optional; both are facility-scoped by construction.
- `service_catalog` is reused for the services/procedures/supplies/pharmacy-item substrate; the global catalogue experience is layered above it.
- No single shared facility product record spans POS/pharmacy/inventory/billing in this first implementation.

## 8. Registration transaction and idempotency design

This refines Section 5 of the earlier plan to the exact design your Section 3 requires.

### 8.1 What registration auto-provisions

At successful registration, inside the same transactional boundary as workspace creation:

1. Create exactly one default price list row in `price_lists` for the new facility, status `DRAFT`, with a stable provisioning origin recorded in `source_type`/`source_reference` (or the proposed `is_default` flag), and no fabricated prices.
2. Ensure the facility catalogue container exists for the new facility (the new facility catalogue item table is naturally keyed by `facility_id`, so the container is the absence/presence of rows for that facility).
3. Grant default read access to the global master catalogue for the facility context.
4. Do not insert any facility catalogue items, prices, regulatory facts, or inventory/pharmacy items.

### 8.2 Exact uniqueness and transactional guard

Use a deferred upsert guarded by the registration transaction plus a database-level “at most one default price list per facility” rule:

- Add a small flag on `price_lists` indicating the row is the facility's default provisioning price list.
- Add a partial unique index: `CREATE UNIQUE INDEX price_lists_one_default_per_facility ON price_lists(facility_id) WHERE is_default = true;`
- In the registration transaction, upsert the default price list using that flag. If the facility already has a default price list (for example from a retry), the upsert finds it and does not insert a second one.

This makes the “exactly one default price-list workspace per facility” rule enforceable by the database, not by a race-prone application check.

### 8.3 Idempotency semantics

- Retry or re-registration must not create duplicate default price lists or duplicate facility catalogue containers.
- Idempotency means “ensure the container and the default workspace exist exactly once, with no fabricated content,” not “re-seed items on retry.”

## 9. RLS policies and permission definitions

This answers your Section 6 and preserves your Section 6 requirements.

### 9.1 Global regulatory medicine master

- Read: default read access for eligible facilities (provisioned at registration), plus the existing platform read behavior for inactive rows restricted to platform operators where that pattern applies.
- Write: platform-operator-only, through the existing platform-operator path. No facility writes the global regulatory master from its own membership context.
- No facility gets write access to the global regulatory master.

### 9.2 Global pricing master

Unchanged: `master_prices_read` plus `master_prices_platform_operator` remain authoritative. Active rows readable; platform-operator write only.

### 9.3 Facility catalogue item table (new)

- Read: facility-scoped — a facility reads only its own facility catalogue items.
- Write: facility-scoped — a facility creates, updates, and deletes only its own facility catalogue items, gated by the owning facility's active membership.
- The optional link to `price_list_prices` does not broaden write scope, because the referenced price row is already created through the existing facility price-list path.

### 9.4 Facility price lists

Unchanged:
- `price_lists_facility_read`, `price_lists_facility_write`, `price_lists_platform_operator` remain authoritative on `price_lists`.
- `price_list_prices_read`, `price_list_prices_write` remain authoritative on `price_list_prices`.
- `price_history_insert` and the existing price-history trigger remain authoritative.
- Migration 148 facility write grants remain as they are.

### 9.5 Inventory, pharmacy, POS substrate

Unchanged: any deferred mapping columns/link tables inherit the existing table policies and do not broaden write access.

### 9.6 Permission names

Use the existing RBAC surface:

- Global catalogue administration: existing platform-operator path via `isPlatformOperator`, plus the existing platform price-administration roles (`global_system_administrator`, `global_price_manager`, `country_price_administrator`) as the restricted admin surface.
- Facility catalogue read: part of the default read access provisioned at registration; facility-scoped reads follow facility RLS.
- Facility catalogue adopt/edit: facility-scoped write on the new facility catalogue item table.
- Facility price work: existing `PRICE_LIST_ROLES` / `PRICE_LIST_READ_ROLES` / `canFacilityPrice` / `facilityPricePermissionsFor`.

### 9.7 What platform operators must not get

Global catalogue management must not give platform operators unrestricted access to facility pricing or inventory. Concretely:

- Platform operators keep their existing elevated path for the global regulatory master and the global pricing master.
- Platform operators do not get a blanket write path into facility `price_list_prices`, facility catalogue items, or inventory rows. Facility price/edit paths remain facility-scoped; if platform operators ever need a targeted facility price action, it goes through an explicit audited facility-scoped path, not through a global write grant.

## 10. Final API contracts and endpoint ownership

### 10.1 Global regulatory medicine master administration (platform operator only)

Owned by the existing global-catalogue admin pattern in `global-catalogue.ts`:

- Create/update/withdraw regulatory medicine master rows, platform-operator-only.
- Structured JSON import per category, with validation, stable identifiers, duplicate detection, rejection of fabricated NDA registration numbers, and explicit rejection of representing unverified entries as verified.
- Audit on every change, with actor, action, resource type, resource id, and relevant metadata.

### 10.2 Global catalogue browse (facility-scoped read access)

- Facility reads the global regulatory medicine master and the global pricing master where relevant under default read access.
- Every medicine projection carries `regulatoryStatus: "unverified"` unless a verified source supplies status, with the existing notice that catalogue entries are priced items, not regulatory approvals.

### 10.3 Facility catalogue adopt/configure/edit (facility-scoped)

- Adopt: facility creates a facility catalogue item that references the global regulatory medicine master and, optionally, a facility price-list price.
- Configure packaging/units: edits the facility catalogue item's own packaging/units presentation.
- Edit: facility edits its own catalogue item's name/description/category presentation/active state/notes.
- Add custom item: facility creates its own catalogue item not present in the global master.
- Clone additional global items: additive; does not touch the master or other facilities.

### 10.4 Facility price set/edit

- Done through the existing facility price-list path (`price_list_prices`), optionally linked from the facility catalogue item.
- Existing approval lifecycle, price history, and facility RLS apply unchanged.

### 10.5 Selective import and controlled global update

- Global update does not overwrite facility customizations.
- Facility selective import is explicit and additive.

### 10.6 POS/billing integration (deferred integration layer)

- Build on top of the existing substrate and search path.
- Selection returns the facility catalogue item and, where present, the facility price-list price and any recorded stock/availability, without merging identities.
- Services/procedures use the existing `service_catalog` + service-order/billing path with facility-specific pricing from the facility price list where present.

## 11. Migration rollforward and rollback scripts

This is the proposed diff for review. Nothing here is applied.

### 11.1 Migration A — global regulatory medicine master

Forward:

- Create the global regulatory medicine master table with the Section 3 columns, `id` PK, `code` UNIQUE, `regulatory_status` CHECK against `unverified`/`pending`/`verified`, provenance fields for verified records, effective date/status history support via audit, `active` semantics, platform-operator write policy, and facility-readable read policy under the default-read-access model.
- Audit on every change.

Rollback:

- Drop the table and any dependent objects, after confirming no facility data references it yet.

### 11.2 Migration B — facility catalogue item table

Forward:

- Create the facility catalogue item table, facility-scoped, with optional FK to the global regulatory medicine master and optional FK to `price_list_prices.id`, facility RLS, facility-admin/finance-scoped write, and the `category` set you approved.

Rollback:

- Drop the table only after confirming no live facility workflow depends on it in production.

### 11.3 Migration C — default price-list uniqueness support

Forward:

- Add a small `is_default` flag to `price_lists` (nullable/optional, default false) and a partial unique index `price_lists_one_default_per_facility` on `(facility_id) WHERE is_default = true`.

Rollback:

- Drop the index and the column after confirming no live path depends on the flag.

### 11.4 Registration provisioning change (code, not schema-first)

- Extend the registration transaction or its immediate follow-up to upsert the default price list using the Section 8 guard, ensure the facility catalogue container exists, and grant default global read access, with no fabricated items/prices.
- This is a code change; its rollback is a code rollback, because the schema additions in Migration C are additive and content-free at registration.

### 11.5 Deferred mapping migration

- Inventory/pharmacy/POS mapping columns/link tables are deferred to a later increment and are not part of this first reviewed diff.

## 12. Tests for all 13 original acceptance criteria

1. Newly registered Basic facility receives the global catalogue — assert the new Basic facility has default read access, an empty facility catalogue, and exactly one default `DRAFT` price list, with no fabricated catalogue items.
2. Newly registered Standard facility receives the global catalogue — same assertions for Standard.
3. Newly registered Professional facility receives the global catalogue — same assertions for Professional, using the confirmed Professional → `advanced` mapping.
4. Each facility receives an independent catalogue — assert one facility's catalogue items and prices are invisible/unmodifiable from another facility.
5. Facilities can edit own prices without changing the global master — assert a facility price change updates `price_list_prices` and `price_history`, leaves `master_prices` and the global regulatory master untouched.
6. Facilities can clone additional products from the global master — assert adopt/clone creates a new facility catalogue item referencing the global master, with the global master untouched.
7. POS dropdown searches return relevant medicines and supplies — assert the search path returns relevant global items without inferring regulatory approval.
8. Strengths and dosage forms are distinguishable — assert the regulatory master stores strength/dosage form/route and search/results surface them.
9. Selected products auto-retrieve facility selling price — assert selection returns the facility catalogue item and, where present, the facility price-list price.
10. Services and procedures selectable through billing/POS workflow — assert service/procedure selection works through the existing `service_catalog` + billing path with facility-specific pricing where present.
11. Pharmacy and POS share appropriate inventory records — for the first implementation, assert no single shared facility product record is created across POS/pharmacy/inventory/billing; mappings are deferred.
12. Catalogue updates do not overwrite facility customizations — assert global update does not mutate facility catalogue items or facility prices; facility selective import is explicit and additive.
13. Tenant isolation and audit logs work correctly — assert facility-scoped RLS on facility catalogue items, existing RLS on price lists and inventory/pharmacy substrate, and audit on every catalogue-related write.

## 13. Regression coverage

The implementation must not regress:

- The approved licence-as-documentation behavior (Drugshop platform access without an NDA licence; `POST /dispenses` still refuses Drugshops and is audited; Drugshop medicine sale still requires verified licence + OTC + not prescription-only).
- The existing price-list approval lifecycle, price history, facility isolation, and RLS on `master_prices`, `price_lists`, `price_list_prices`, `price_history`, `facility_item_availability`, `inventory_items`, `service_catalog`, and the pharmacy/inventory tables.
- The existing `regulatoryStatus: "unverified"` framing on global medicine projections and the explicit notice.
- The existing platform-operator-only platform review for `facility_registrations`, including reviewer cannot verify own facility and cannot verify an expired licence, decisions never change platform access, and every decision is audited.

## 14. Out of scope for this plan

- No migration applied, no code changed, no deployment made from this plan.
- The Cloudflare staging Worker 1101 investigation stays separate and is resolved/verified independently before staging is declared healthy.
- No unification of POS/pharmacy/inventory/billing behind a single shared facility product record in this first implementation.
- No fabrication of items, prices, or regulatory information; no automatic seeding of facility catalogue items at registration.
- No weakening of RLS or multi-tenant isolation.

## 16. Decisions resolved in this revision

1. Four-category global catalogue source-of-truth matrix — Section 2.
2. Regulatory medicine master with `unverified`/`pending`/`verified` and provenance fields, separate from pricing — Section 3.
3. Default price-list workspace is the existing `price_lists` table, exactly one per facility, `DRAFT`, idempotent via a deferred upsert plus a partial unique index — Section 4 and Section 8.
4. Subscription plan mapping confirmed against the actual seeded `subscription_plans` table: Basic → `basic`, Standard → `standard`, Professional → `advanced` — Section 5.
5. Facility catalogue item optionally links to the facility's own `price_list_prices.id`; facility-scoped; respects the existing approval lifecycle; nullable; never touches `master_prices` — Section 6 and Section 7.
6. Security and audit retained; platform operators get no unrestricted facility pricing/inventory access — Section 9.

## 17. Decisions still needed from you before implementation

1. Confirm the global regulatory medicine master column set and provenance vocabulary.
2. Confirm the optional `is_default` flag approach on `price_lists` for the “one default price list per facility” guard, or prefer a select-first upsert without a new column.
3. Confirm the facility catalogue item’s optional link to `price_list_prices.id` is acceptable in this first implementation.
4. Confirm approval to proceed with migrations and code, versus further revision.

## 18. Proposed migration diff for review

### Pending first reviewed diff

- `packages/db/migrations/NNN_global_regulatory_medicine_master.sql` + rollback — new global regulatory medicine master table; `id` PK, `code` UNIQUE, `regulatory_status` CHECK (`unverified`/`pending`/`verified`), provenance fields for verified records, effective date/status history via audit, `active` semantics, platform-operator write RLS, facility-readable read policy under default read access.
- `packages/db/migrations/NNN_facility_catalogue_items.sql` + rollback — new facility catalogue item table; facility-scoped; optional FK to global regulatory medicine master; optional FK to `price_list_prices.id`; facility RLS; facility-admin/finance-scoped write; approved `category` set.
- `packages/db/migrations/NNN_default_price_list_uniqueness.sql` + rollback — optional `is_default` flag on `price_lists` and partial unique index `price_lists_one_default_per_facility` on `(facility_id) WHERE is_default = true`.

### Not in this diff

- No inventory/pharmacy/POS mapping columns yet (deferred).
- No change to `master_prices`, `price_lists`, `price_list_prices`, `price_history`, `service_catalog`, or `facility_registrations` meaning.
- No fabricated items, prices, or regulatory information.
- No production migration applied, no code deployed, no production modified.

## 2. Existing table vs proposed table reconciliation

This part answers your correction A and correction B directly. The reconciliation is based on the actual production schema as of this review, not on the plan's earlier assumptions.

### 2.1 Existing authoritative tables (reuse, do not duplicate)

- **`master_prices`** — existing global canonical price catalogue. Columns: `id`, `code`, `name`, `description`, `category`, `subcategory`, `unit_type`, `is_service`, `base_price`, `currency`, `effective_from`, `effective_to`, `active`, `created_by`, `created_at`, `updated_by`, `updated_at`. Unique key on `code`. No status beyond `active`. Platform operator write only; active rows readable; inactive rows restricted to platform operators. This is the existing pricing identity. It is **not** a regulatory table and must not become one.

- **`price_lists`** — existing facility-adopted price lists with the `DRAFT → VALIDATED → PENDING_APPROVAL → APPROVED → PUBLISHED → EXPIRED/ARCHIVED ` lifecycle. Columns include `facility_id`, `tenant_id`, `source_type`, `source_reference`, `status`, `effective_from`, `effective_to`, `approved_by`, `approved_at`, `active`. RLS: facility read, platform operator all, facility write only for an owning facility's `facility_admin`/`finance` membership.

- **`price_list_prices`** — existing facility-specific prices with `master_price_code` for linkage to `master_prices`, `price`, `currency`, `cost`, `markup_percent`, `is_active`, `requires_approval`, `approval_status`, `approved_by`, `approved_at`, effective dates. This is the existing facility price + approval state and the existing price-history anchor.

- **`price_history`** — existing change history for facility price rows, with previous/new price, actor, change type, reason, approval-status before/after. Trigger inserts as the calling role.

- **`facility_item_availability`** — existing facility-per-item availability/billable configuration already linked to `price_list_prices`. Read and write scoped to the owning facility's `facility_admin`/`finance`/`clinical` membership.

- **`service_catalog`** — existing services/procedures/supplies/pharmacy-item substrate, tenant-scoped, with `category` restricted to consultation/procedure/laboratory/imaging/pharmacy/bed/other plus a few clinical department types, `price`, `currency`, `price_status` (`test`/`approved`), approval fields, deactivation fields, versioned `service_price_history`, and an `invoice_items` price guard. This is the existing authoritative place for healthcare services and procedures and a reuse candidate for those categories.

- **`inventory_items`** — existing inventory/pharmacy/POS item identity, tenant-scoped, with `classification`, `medicine_id` FK (with `classification <> 'medicine' OR medicine_id IS NOT NULL`), generic/brand/strength/form, `base_unit`, unit cost, selling price, tax rate, `prescription_only`, `dispensing_scope`, lot/expiry tracking, reorder threshold, and the full inventory ledger (`inventory_item_units`, `inventory_lots`, `inventory_movements`, `inventory_balances`) already RLS-hardened to `is_inventory_staff()`.

- **`medicines`**, **pharmacy sale tables** (`pharmacy_sales`, `pharmacy_sale_lines`, etc.), **`stock_lots`**, **`stock_movements`** — existing pharmacy/pharmacy-sale and stock substrate; already RLS-hardened and tenant-scoped.

- **`facility_registrations`** — authoritative registration/licence/regulatory-documentation table, with `status` including `recorded/verified/rejected/expired/withdrawn`, optional `document_reference`, optional `verification_notes`, and the platform review RLS policies added by migration 150. This is the existing authoritative place for NDA regulatory-documentation status at facility level; it is not pricing and not global catalogue.

- **Auth surface** — `apps/api/src/routes/global-catalogue.ts` already implements platform `master_prices` management gated by `isPlatformOperator`, and facility price-list create/duplicate/items/add/patch/transition/history via `requirePriceReader`/`requirePriceWriter` + `PRICE_LIST_READ_ROLES`/`PRICE_LIST_ROLES`/`canFacilityPrice`/`facilityPricePermissionsFor`. `apps/api/src/routes/global-medicines.ts` already projects every `master_prices` row with `regulatoryStatus: "unverified"` plus an explicit notice. `packages/authz/src/permissions.ts` already defines `global_system_administrator`, `global_price_manager`, and `country_price_administrator` alongside `PRICE_LIST_ROLES`. The approved decision was to use existing platform operators through a restricted admin surface and not invent a new role unless necessary; the existing RBAC surface already supports that.

### 2.2 Tables that exist and should be extended, not replaced

- **Global regulatory master for NDC/NDA-type medicine identity**: the current `master_prices` carries only pricing identity and deliberately shows `regulatoryStatus: "unverified"`. The corrected requirement is a separate regulatory master. The right substrate is a **new regulatory medicine master table**, not an extension of `master_prices`, because NDA approval is not pricing and unverified entries must not be represented as approved.

- **Facility catalogue items**: the corrected model is a **new facility catalogue item table** as the facility's own editable working copy/reference, with an **optional nullable link to the global regulatory master**. This satisfies the approved lightweight identity model: separate identities, optional explicit mappings, no shared facility product record across POS/pharmacy/inventory/billing in this first implementation.

- **Facility price and approval state**: reuse `price_lists` + `price_list_prices` + `price_history` exactly as they are. No new price-list structure. Facility price work continues to never mutate `master_prices`.

- **Regulatory verification status**: reuse the existing **`facility_registrations`** documentation/verification model for the facility-level regulatory record (NDA reference, verification status, reviewer notes), not a new global regulatory table for facility-level status. A facility's authority to dispense a regulated medicine is still decided at transaction time from the facility's verified regulatory record and the item's dispensing classification, not from whether the item appears in a catalogue.

- **Inventory and pharmacy item mappings**: attach optional explicit mapping columns/link tables onto the existing inventory/pharmacy substrate (`inventory_items`, `medicines`, stock tables) at stock creation/receipt/migration time. Do not unify POS/pharmacy/inventory/billing behind one shared facility product record in this first implementation.

### 2.3 What is genuinely new

Only two genuinely new structures are needed in this first implementation:

1. A **global regulatory medicine master** table. Purpose: authoritative regulatory identity and NDA/registration metadata for medicines. This is the only new global master; the existing `master_prices` stays the global pricing master.
2. A **facility catalogue item** table. Purpose: each facility's own editable working copy/reference for catalogue items it has adopted or created, with an optional nullable link to the global regulatory master and, where relevant, an optional link to a facility price-list price.

Every other surface — facility price lists, price history, services/procedures substrate, inventory/pharmacy item substrate, registration regulatory documentation, audit, RLS, existing price-list approval lifecycle — is reused and extended, not duplicated.

## 3. Sources of truth

This is your correction B.

- **Global catalogue item identity** — global regulatory medicine master row by its own stable id; for non-medicine categories, the existing `service_catalog` or inventory classification is the substrate as appropriate.
- **Global pricing identity** — existing `master_prices` row by `code`; not regulatory.
- **Facility catalogue item identity** — new facility catalogue item row by its own id; the facility's editable copy/reference, optionally linked to a global regulatory master.
- **Facility price and approval state** — existing `price_lists` + `price_list_prices` + `price_history` for the facility's own price list and price approval lifecycle.
- **Regulatory verification status** — existing `facility_registrations` regulatory-documentation record for the facility, plus the item-level `dispensing_scope`/`prescription_only` classification already on `inventory_items`. Global catalogue visibility is never, by itself, regulatory approval.
- **Inventory and pharmacy item mappings** — optional explicit links on the existing inventory/pharmacy substrate created at stock creation/receipt/migration time.

The hard rule that flows from this: **a medicine can be visible in a facility catalogue and still be undispensable there** until the facility's regulatory record is verified and the item is within OTC/non-prescription dispensing scope. Catalogue presence is never authorization to dispense.

## 4. Entity relationship diagram

This is the final model for the first implementation under the approved lightweight identity decisions.

```
[global regulatory medicine master]
  id PK
  code UNIQUE
  name, generic_name, active_ingredient, strength, dosage_form, route, pack_size, packaging_unit,
  manufacturer, country_of_manufacture, nda_registration_number, regulatory_status, registration_status,
  therapeutic_category, pharmacological_class, description, effective_from, effective_to, active,
  created_by, created_at, updated_by, updated_at

      1
      |
      | optional link (facility catalogue item -> global regulatory master)
      |
      v
[facility catalogue item]
  id PK
  facility_id FK -> tenants.id  (facility's own workspace)
  global_regulatory_id FK/nullable -> global regulatory medicine master.id
  code
  name
  description
  category  (medicine | medical-supply | consumable | healthcare-service)
  subcategory
  unit_type
  is_service
  base_reference_code  (nullable; e.g. master_prices.code or service_catalog.code where used)
  packaging_config  (facility's editable packaging/units representation)
  created_by, created_at, updated_by, updated_at

      1
      |
      | optional explicit link at stock/receipt/migration time
      |
      v
[inventory_items]  (existing)
  id PK, tenant_id, item_code, name, ..., classification, medicine_id FK, base_unit,
  generic_name, brand_name, strength, form, unit_cost, selling_price, tax_rate,
  prescription_only, dispensing_scope, ...

[price_lists]  (existing)
  id PK, code, name, facility_id, tenant_id, status, effective_from, effective_to, ...

  1
  |
  | facility price item
  v
[price_list_prices]  (existing)
  id PK, price_list_id, master_price_code, name, category, unit_type, is_service,
  price, currency, cost, markup_percent, is_active, approval_status, approved_by, approved_at, ...
```

Notes on the diagram:

- The global regulatory master and the global pricing master are separate. A medicine has a regulatory master row and may also have a `master_prices` pricing row, but the two are not merged.
- A facility catalogue item is not a global row. A facility adopts or creates its own catalogue item; that item may reference a global regulatory master and may reference a facility price-list price, but those links are optional and explicit.
- Inventory, pharmacy, POS, and billing continue to use their existing substrate identities. Where a facility wants a mapping between a catalogue item and an inventory/pharmacy item, it is recorded as an optional explicit mapping at stock creation/receipt/migration time, not by merging the identities.
- Services/procedures are served from `service_catalog` where that is the authoritative substrate, with facility-specific pricing carried in the facility price list path, not by duplicating a services master.

## 5. Registration transaction and idempotency design

This is your correction C.

### 5.1 What registration auto-provisions

Every successfully registered facility automatically receives:

1. **One default facility price-list workspace** — an empty, draft facility price list owned by the facility, ready for the facility to populate or for the platform to seed selectively. No fabricated prices.
2. **An empty facility catalogue** — the facility's own catalogue container exists from registration, but contains no fabricated catalogue items.
3. **Default read access to the global master catalogue** — so the facility can browse global items and adopt the ones it wants.
4. **The ability to adopt global items into its own catalogue** — an explicit adopt action, not an automatic population.

What is **not** done at registration: no facility catalogue items are seeded, no prices are fabricated, no regulatory information is invented, no inventory/pharmacy items are created up front.

### 5.2 Transactional shape

Registration already runs inside a single transaction in `createWorkspace`-style path. The catalogue provisioning additions are additive, non-blocking, and must be part of the same transactional boundary as the workspace creation so that a facility either gets its default price-list workspace and empty catalogue or none of it:

- insert the default facility price list row (draft, owned by the new tenant/facility),
- ensure the facility catalogue container exists for the new tenant,
- grant default global-master read access for the facility context,
- do not insert any catalogue item rows.

### 5.3 Idempotency

- The provisioning step is guarded by the existing registration identity. If the registration path is retried or a reconciliation pass runs, it must not create duplicate default price lists or duplicate facility catalogue containers for the same facility.
- The safe shape is: look up the default facility price list by a stable predicate on the facility (for example, its code/name convention or a dedicated flag on the price list) and insert only if absent; the facility catalogue container is naturally keyed by facility.
- Idempotency does not mean “seed items on retry.” It means “ensure the container and default workspace exist exactly once, with no fabricated content.”

### 5.4 Plan compatibility

The existing plan codes are `trial`, `basic`, `standard`, `advanced`, `enterprise`, with “advanced” seeded as **Professional** in the billing seed (`packages/db/migrations/035_pricing_subscriptions_usage.sql`). The request says Basic / Standard / Professional. The correct reconciliation for this first implementation is to map the request's three tiers onto the existing plan codes `basic`, `standard`, and `advanced`, and to make the provisioning hook apply to all eligible plans rather than invent a new plan code. That mapping is a product decision for review, not a schema invention.

## 6. RLS policies and permission names

This is your correction E and the isolation requirement.

### 6.1 Global master catalogue

- **Global regulatory medicine master**: read access for eligible facilities (default read access provisioned at registration), write access restricted to platform operators through the existing platform-operator path. No facility ever writes the global regulatory master from its own membership context.
- **Global pricing master (`master_prices`)**: unchanged. Active rows readable; platform-operator write only. Existing policy `master_prices_read` plus `master_prices_platform_operator` remain authoritative.
- Do not give facilities write access to the global regulatory master or the global pricing master.

### 6.2 Facility catalogue

- Facility catalogue items are facility-scoped: a facility reads and writes only its own catalogue items.
- Adopt action: a facility adds a new facility catalogue item that references a global regulatory master item and/or a global pricing reference, but the facility writes only its own catalogue table.
- Facility catalogue item edits (packaging/units, facility-specific presentation) affect only the facility's own catalogue item row.

### 6.3 Facility price lists

- Unchanged: facility price-list lifecycle, RLS, and permission model remain as they are today.
- `price_lists`, `price_list_prices`, `price_history`, and the facility write grants from migration 148 remain authoritative for facility pricing.
- Platform operators retain their existing elevated path for global catalogue administration; facility price editing remains facility-scoped and never mutates `master_prices`.

### 6.4 Inventory, pharmacy, POS mappings

- Any optional mapping columns/link tables on `inventory_items`, `medicines`, or stock tables inherit the existing table policies. We do not weaken them.
- The existing inventory/pharmacy/POS RLS already scopes rows to the facility context and the inventory-staff roles. New optional mapping columns must not broaden that.

### 6.5 Permission names

Use the existing RBAC surface rather than inventing a new catalogue role for the first implementation:

- Global catalogue administration: existing platform-operator path via `isPlatformOperator` plus the existing platform price-administration roles (`global_system_administrator`, `global_price_manager`, `country_price_administrator`) as the restricted admin surface.
- Facility catalogue read: part of the default read access provisioned at registration; facility-scoped catalogue reads follow facility RLS.
- Facility catalogue adopt/edit: facility-scoped write on the new facility catalogue item table, gated by the facility's membership context.
- Facility price work: existing `PRICE_LIST_ROLES` / `PRICE_LIST_READ_ROLES` / `canFacilityPrice` / `facilityPricePermissionsFor`.
- No new separate platform role is introduced in this first implementation unless review shows the existing RBAC cannot safely support restricted global catalogue administration. Current assessment: it can, through the existing platform-operator path plus the existing global price-administration roles.

## 7. API contracts and endpoint ownership

This is your correction D and the ownership piece.

### 7.1 Global master administration (platform operator only)

- Existing `global-catalogue.ts` already owns the platform master price management path. The new global regulatory master administration follows the same ownership pattern: platform-operator-only create/update/withdraw, with structured JSON import validation, duplicate detection by stable identifier, and audit on every change.
- Import contracts: validated JSON shape per category, stable identifiers, duplicate detection, rejection of fabricated NDA registration numbers, and explicit rejection of representing unverified entries as NDA-approved. The import path is an administration action, not a facility action.

### 7.2 Facility browse and adopt (facility-scoped)

- Facility browse of the global master catalogue: a facility reads the global regulatory master (and the global pricing master where relevant) under its default read access, with the same deliberate non-regulatory framing already in `global-medicines.ts` — every medicine projection carries `regulatoryStatus: "unverified"` unless a verified source supplies status, and the response includes an explicit notice that catalogue visibility is not dispensing authorization.
- Facility adopt: a facility selects a global item and creates a facility catalogue item that references the global regulatory master and/or a facility price list price. This creates the facility's own working copy; it does not mutate the global master.
- Facility configure packaging/units: edits the facility catalogue item's own packaging/units representation.
- Facility set its own price: done through the existing facility price-list path (`price_list_prices`), seeded from or alongside the adopted catalogue item where appropriate, without modifying the global master.

### 7.3 Facility catalogue editing

- Facility edits its own catalogue items (name, description, category presentation, packaging/units, active state, facility-specific notes).
- Facility can add a custom item not present in the global master as its own facility catalogue item.
- Facility can clone additional global items into its catalogue later; clone is additive and does not touch the master or other facilities.

### 7.4 Selective import and controlled global update

- Global update does not overwrite facility customizations. A facility may later choose to review and selectively import new or updated global items into its own catalogue, creating new facility catalogue items or flagging candidates, without disturbing the facility's existing customizations.
- There is no silent overwrite of a facility's catalogue item or price from a global update.

### 7.5 POS / billing integration contract

- POS/billing search and selection should return the facility's catalogue item where relevant and, where a facility has stock/inventory, the relevant stock/availability information, without merging identities.
- Services/procedures selection continues through the existing service-catalog/service-order/billing path, with facility-specific pricing from the facility price list where present.
- The existing dropdown/`/global-medicines/search` path is the starting point to extend for richer search; the corrected model does not build a parallel product-record layer for this first implementation.

## 8. Regulatory framing (corrections B, F, G together)

- Regulatory metadata must distinguish **verified, unverified, and pending**. Only authoritative evidence may establish NDA approval. Global catalogue visibility is never interpreted as authorization to dispense a medicine.
- The global regulatory master carries registration metadata and a regulatory status field, but a facility's authority to dispense a regulated medicine still depends on the facility's own verified regulatory record plus the item's dispensing classification at transaction time.
- Drugshop general platform access remains available without an NDA licence, per the approved licence-as-documentation decision. Regulatory restrictions apply only to transactions for which they are legally required; `POST /dispenses` still refuses Drugshops and is audited, and a Drugshop medicine sale still requires verified licence + OTC + not prescription-only.

## 9. Audit

- Global regulatory master changes: audited as platform catalogue governance actions, with actor, action, resource type, resource id, and relevant metadata (code, category, regulatory status changes).
- Facility adopt/edit/import decisions: audited as facility catalogue actions, with the facility context, the global item referenced where relevant, and the decision.
- Facility price changes: continue to use the existing `price_history` capture and audit path.
- Every catalogue-related write action is traceable to an actor and a facility or platform context; no silent global overwrite of facility state.

## 10. Migration rollforward and rollback scripts (proposed, not applied)

This section is the proposed diff for review. Nothing here has been applied.

### 10.1 Rollforward

Proposed migration sequence, reviewed before any application:

1. New migration creating the **global regulatory medicine master** table, with the columns from section 4, a unique code, active/effective date semantics, platform-operator write policy, and facility-readable read policy under the default-read-access model. Rollback: drop table and any dependent objects, after confirming no facility data references it yet.
2. New migration creating the **facility catalogue item** table, facility-scoped, with optional links to the global regulatory master and to a facility price-list price, facility RLS, and facility-admin/finance-scoped write. Rollback: drop table only after confirming no facility workflow depends on it in production.
3. Additive registration provisioning hook: extend the registration transaction or its immediate follow-up to create the default facility price-list workspace and the empty facility catalogue container exactly once, with a stable idempotency guard. No rollback of fabricated content is needed because the hook fabricates nothing; the rollback concern is limited to the container/workspace creation itself and must be assessed against the existing registration rollback story.
4. Optional mapping columns/link tables on the existing inventory/pharmacy substrate only if review decides mappings are needed at this stage at all; otherwise defer to a later increment. If added, the migration must preserve existing policies and add nothing that broadens write access.

### 10.2 Rollback philosophy

- The first implementation's schema additions are additive and facility-content-free at registration, so rollback risk is limited to dropping new tables/columns and confirming no live path depends on them.
- Any new table that facilities begin writing to must have a tested code rollback path before its production migration is applied, because dropping a table a live Worker writes to requires a Worker rollback in addition to the SQL rollback.
- Do not apply any production migration from a tree that is not committed and release-gated; do not deploy from an uncommitted tree.

## 11. Implementation increments (after approval)

After review and approval, the build sequence is:

1. Global regulatory medicine master table + import/validation/governance contracts + platform-operator admin path + audit.
2. Facility catalogue item table + facility browse/adopt/configure/edit APIs + facility-scoped RLS.
3. Registration provisioning hook: default facility price-list workspace + empty facility catalogue + default global read access + adoptability, idempotent, no fabricated items/prices.
4. Controlled global update + selective facility import path, preserving facility customizations.
5. POS/billing/dropdown integration on top of the existing substrate and search path, without unifying identities in this first implementation.
6. Isolation and audit hardening plus test evidence.

## 12. Acceptance criteria mapping

The 13 original acceptance criteria map as follows in this model:

1. Newly registered Basic facility receives the global catalogue — registration provisioning hook gives default read access + empty catalogue + default price-list workspace; no fabricated items.
2. Newly registered Standard facility receives the global catalogue — same hook, same shape.
3. Newly registered Professional facility receives the global catalogue — same hook, with Professional mapped to the existing `advanced` plan for this first implementation.
4. Each facility receives an independent catalogue — facility catalogue items are facility-scoped; edits to one facility never affect another.
5. Facilities can edit own prices without changing the global master — facility price edits go through `price_list_prices`; `master_prices` and the global regulatory master are untouched.
6. Facilities can clone additional products from the global master — adopt/clone creates new facility catalogue items referencing the global master; the master is untouched.
7. POS dropdown searches return relevant medicines and supplies — extend existing search path over the global regulatory master and facility catalogue; return relevant items without inferring regulatory approval.
8. Strengths and dosage forms are distinguishable — the global regulatory master stores strength/dosage form/route, and search/results surface them without merging identities.
9. Selected products auto-retrieve facility selling price — selection returns the facility catalogue item and, where present, the facility price-list price and any stock/availability the facility has recorded.
10. Services and procedures selectable through billing/POS workflow — use existing `service_catalog` substrate and service-order/billing path with facility-specific pricing from the facility price list where present.
11. Pharmacy and POS share appropriate inventory records — optional explicit mappings on the existing inventory/pharmacy substrate; no single shared facility product record in this first implementation.
12. Catalogue updates do not overwrite facility customizations — global updates never write facility catalogue items or facility prices; facility selective import is explicit and additive.
13. Tenant isolation and audit logs work correctly — facility-scoped RLS on facility catalogue items, existing RLS on price lists and inventory/pharmacy substrate, audit on every catalogue-related write.

## 13. Regression coverage

In addition to the 13 criteria, the implementation must not regress:

- The existing licence-as-documentation behavior: Drugshop platform access still available without an NDA licence; `POST /dispenses` still refuses Drugshops and is audited; Drugshop medicine sale still requires verified licence + OTC + not prescription-only.
- The existing price-list approval lifecycle, price history, facility isolation, and RLS on `master_prices`, `price_lists`, `price_list_prices`, `price_history`, `facility_item_availability`, `inventory_items`, `service_catalog`, and the pharmacy/inventory tables.
- The existing `regulatoryStatus: "unverified"` framing on global medicine projections and the explicit notice that catalogue entries are not regulatory approvals.
- The existing platform-operator-only platform review for facility regulatory documentation on `facility_registrations`, including reviewer cannot verify own facility and cannot verify an expired licence, with decisions never changing platform access and every decision audited.

## 14. Out of scope for this plan

- No migration applied, no code changed, no deployment made from this plan.
- The Cloudflare staging Worker 1101 investigation stays separate and is resolved and verified independently before staging is declared healthy.
- No unification of POS/pharmacy/inventory/billing behind a single shared facility product record in this first implementation.
- No fabrication of items, prices, or regulatory information; no automatic seeding of facility catalogue items at registration.
- No weakening of RLS or multi-tenant isolation.

## 15. Decisions requested before implementation

Before any migration or code work:

1. Confirm the global regulatory medicine master columns and the regulatory status vocabulary (verified / unverified / pending and the exact meanings).
2. Confirm the mapping of Basic / Standard / Professional to the existing plan codes for registration provisioning.
3. Confirm whether any optional inventory/pharmacy mapping columns are wanted in this first implementation, or whether those mappings are deferred.
4. Confirm the facility catalogue item's optional link to a facility price-list price in this first implementation, or whether price linkage is deferred.
5. Confirm approval to proceed with migrations and code, versus further revision of this plan.

## 16. Proposed diff summary for review

If approved, the first reviewed implementation diff would be:

- A new migration for the global regulatory medicine master table with RLS and audit, and its rollback.
- A new migration for the facility catalogue item table with facility-scoped RLS and its rollback.
- A registration provisioning change that atomically creates the default facility price-list workspace and the empty facility catalogue container with a stable idempotency guard, and grants default global-master read access, without seeding any catalogue items or prices.
- New or extended API routes for global regulatory master administration, facility browse/adopt/configure/edit, and selective import, reusing the existing global-catalogue admin pattern and the existing price-list and service-catalog substrates.
- Extended search/dropdown contract on top of the existing path, with regulatory-aware but non-regulatory-concluding framing.
- Tests covering all 13 acceptance criteria and the regressions in section 13.

No proposed diff here changes `master_prices`'s meaning, duplicates the existing price-list or service/inventory substrate, weakens RLS, or fabricates content.
