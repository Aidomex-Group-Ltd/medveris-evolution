CATALOGUE_PARENT = "catalog-item"

# Manifest of NDA import mappings: which official source column maps to which
# catalog_nda table column. This file is the single source of truth for field-level
# NDA provenance, ahead of any loader implementation.
#
# NDA records are regulatory artifacts. They must be imported from a verified official
# source only, reconciled to the authoritative catalog item by code, and never fabricated
# or inferred from indicative prices, facility overrides or supplier data. Where an
# official source does not supply a field, the loader leaves it null and records the
# source limitation in SOURCE_PROVENANCE.md and in the import report.

MAPPINGS = [
    # source_file, source_key, table, column, provenance, notes
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "nda_reg_no",
        "table": "catalog_nda",
        "column": "nda_reg_no",
        "provenance": "Ministry of Health / Pharmacy and Poisons Board registration extract",
        "notes": "Primary NDA registration number. Must match catalog_item.code exactly or be rejected.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "medicine_name",
        "table": "catalog_nda",
        "column": "medicine_name",
        "provenance": "Official NDA registration record",
        "notes": "Official NDA medicine name, used for source reconciliation only.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "brand_name",
        "table": "catalog_nda",
        "column": "brand_name",
        "provenance": "Official NDA registration record",
        "notes": "Official NDA brand name, matched to catalog_brand.brand_name.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "manufacturer",
        "table": "catalog_nda",
        "column": "manufacturer",
        "provenance": "Official NDA registration record",
        "notes": "Official NDA manufacturer of record.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "registration_date",
        "table": "catalog_nda",
        "column": "nda_registration_date",
        "provenance": "Official NDA registration extract",
        "notes": "Date the NDA was registered in YYYY-MM-DD form.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "status",
        "table": "catalog_nda",
        "column": "nda_status",
        "provenance": "Official NDA registration extract",
        "notes": "Registration status as recorded by the official source.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "dosage_form",
        "table": "catalog_nda",
        "column": "dosage_form",
        "provenance": "Official NDA registration record",
        "notes": "Dosage form from the official source.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "strength",
        "table": "catalog_nda",
        "column": "strength",
        "provenance": "Official NDA registration record",
        "notes": "Strength from the official source.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "route",
        "table": "catalog_nda",
        "column": "route",
        "provenance": "Official NDA registration record",
        "notes": "Route of administration from the official source.",
    },
    {
        "source_file": "official_nda_extract.csv",
        "source_key": "pack_presentation",
        "table": "catalog_nda",
        "column": "pack_presentation",
        "provenance": "Official NDA registration record",
        "notes": "Pack presentation from the official source.",
    },
]

# Resolution rules used by the loader and the validator.
FIELDS = {
    "nda_reg_no": {
        "required": True,
        "unique": True,
        "format": "non-empty string",
        "reconcile_to": "catalog_item.code",
        "reconcile_rule": "one source nda_reg_no must map to exactly one catalog item code",
        "notes": "Primary reconciliation key. If the official source does not supply nda_reg_no, the record is held in reports/audit only and is not imported.",
    },
    "nda_status": {
        "required": False,
        "allowed": ["Registered", "Conditional", "Suspended", "Withdrawn", "Renewed", "Not registered", None],
        "notes": "If the official source uses a different set of status values, the loader must map them to one of the above or leave the field null and record the divergence in SOURCE_PROVENANCE.md.",
    },
    "nda_registration_date": {
        "required": False,
        "format": "YYYY-MM-DD",
        "notes": "Must be a valid calendar date. Null is acceptable where the source does not supply it.",
    },
    "medicine_name": {"required": False, "format": "non-empty string"},
    "brand_name": {"required": False, "format": "non-empty string"},
    "manufacturer": {"required": False, "format": "non-empty string"},
    "dosage_form": {"required": False, "format": "non-empty string"},
    "strength": {"required": False, "format": "non-empty string"},
    "route": {"required": False, "format": "non-empty string"},
    "pack_presentation": {"required": False, "format": "non-empty string"},
}

# Loader behavior notes:
# - The loader must never invent, infer or synthesize NDA data.
# - Any source row that cannot be reconciled to an existing catalog_item and catalog_brand
#   row must be reported in reports/audit as pending, not inserted.
# - Any source row that maps to a catalog_item row that the current tenant/context is not
#   authorized to touch must be rejected and logged.
# - Indicative pricing seed data is explicitly out of scope for this loader. The NDA loader
#   imports into catalog_nda only, and does not update catalog_item.selling_price,
#   catalog_list, catalog_default_pricelist or any billing price table.

