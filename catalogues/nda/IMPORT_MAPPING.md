# NDA import field mapping

This document describes how a supplied NDA extract maps into MedVeris global catalogue
tables.

## Scope

- Generic medicine catalogue items are loaded into `catalog_item`.
- Brand-level regulatory records are loaded into `catalog_brand`.
- Source provenance is recorded in `SOURCE_PROVENANCE.md` and in the import report.

This mapping is for regulatory identity and reference data only. It is **not** a billing
price import. Pricing fields (selling price, unit cost, markup, pricing basis, etc.) come
from the global catalogue seed/source and from facility-specific price lists, not from the
NDA extract.

## Generic medicine item mapping

| Source field | MedVeris target | Notes |
| --- | --- | --- |
| `item_code` | `catalog_item.item_code` | Must be unique at GLOBAL scope. |
| `generic_name` | `catalog_item.name` | Primary display name for the generic item. |
| `therapeutic_class` | `catalog_item.category` | Store as therapeutic class / category. |
| `dosage_form` | `catalog_item.dosage_form` | Raw dosage form string from source. |
| `strength` | `catalog_item.strength` | Raw strength string from source. |
| `route` | `catalog_item.route` | Route of administration. |
| `dispensing_unit` | `catalog_item.dispensing_unit` | Smallest billable/dispensing unit. |
| `pack_presentation` | `catalog_item.pack_presentation` | Pack presentation. |
| `legal_status` | `catalog_item.legal_status` | Legal/regulatory status from source. |
| `controlled_status` | `catalog_item.controlled` | Boolean: `Y`/true vs `N`/false. |
| `storage_requirements` | `catalog_item.storage` | Free-text storage requirements. |
| `dispensing_information` | `catalog_item.dispensing_info` | Adult dose / counselling / cautions etc. |
| `nda_status` | `catalog_item.nda_status` | Default: `Unverified - match to NDA register` unless source supplies a status. |
| source reference | audit metadata + `SOURCE_PROVENANCE.md` | Required for provenance. |

Required item-level mandatory fields:

- `item_code`
- `generic_name`
- `dosage_form`
- `strength`
- `route`

If any required field is missing, the record is rejected and reported.

## Brand record mapping

| Source field | MedVeris target | Notes |
| --- | --- | --- |
| `brand_name` | `catalog_brand.brand_name` | One row per brand per item. |
| `manufacturer` | `catalog_brand.manufacturer` | If supplied. |
| `nda_reg_no` | `catalog_brand.nda_reg_no` | If supplied. |
| `nda_status` | `catalog_brand.nda_status` | If supplied. |
| `registration_date` | `catalog_brand.nda_registration_date` | If supplied. |
| `source_reference` | audit metadata + `SOURCE_PROVENANCE.md` | Required for provenance. |

Brand-level NDA information is optional at the MedVeris catalogue level. It is joined in
for display purposes only when available.

## Optional item-level fields

These may be supplied where available in the source:

- `category` (therapeutic class) where not already mapped from `therapeutic_class`
- `min_level` / facility level suitability, if source provides it
- `ven` classification, if applicable
- `legal_status`
- `controlled`
- `storage`
- `dispensing_info`

If the source does not provide them, do not invent them.

## Source metadata fields

Each import batch must carry:

- source authority
- source URL or supplied document reference
- extraction date
- dataset version
- file checksum
- import timestamp

These are recorded in provenance, not in catalogue rows.

## Items to avoid

- Do not map indicative prices into billing-approved prices.
- Do not infer a billing price from an NDA register entry.
- Do not invent NDA registration numbers, statuses, manufacturers or dates.
- Do not assume a fixed total record count; calculate counts from the supplied source only.

## Validation outputs expected from this mapping

1. Valid-record report.
2. Duplicate-record report.
3. Duplicate NDA registration-number report.
4. Missing-mandatory-field report.
5. Registration-status report.
6. Manufacturer consistency report.
7. Strength and dosage-form parsing report.
8. Rejected-record report.

The validator under `scripts/validate_nda_catalog.py` produces these reports before any
load is attempted.
