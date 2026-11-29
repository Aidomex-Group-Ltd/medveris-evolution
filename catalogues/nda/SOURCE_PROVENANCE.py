# NDA source provenance manifest for catalogues/nda/SOURCE_PROVENANCE.md equivalent.

# This file is the single source of truth for where NDA records are expected to come from,
# what the current source limitations are, and what provenance each imported field carries.
# It is authoritative for the loader and validator, and must be updated whenever the official
# source changes or a new source is introduced.

CURRENT_SOURCE = {
    "name": "Ministry of Health / Pharmacy and Poisons Board NDA registration extract",
    "description": "Official government medicine registration authority extract of registered medicines, brands, manufacturers and NDA status.",
    "access": "Official request with documented authorization only",
    "format": "Official extract (currently modeled as CSV for import tooling; actual format to be confirmed with the source)",
    "fields_available": [
        "nda_reg_no",
        "medicine_name",
        "brand_name",
        "manufacturer",
        "registration_date",
        "status",
        "dosage_form",
        "strength",
        "route",
        "pack_presentation",
    ],
    "fields_not_available": [],
    "notes": "The official NDA extract is not available in this repository. This manifest describes the expected official source only. Until the official source is supplied and authorized, no NDA records are imported. Validation is limited to the template fixture.",
}

AUTHORIZED_IMPORTERS = [
    "Verified NDA extract from the official source, delivered under documented authorization",
]

UNAUTHORIZED_SOURCES = [
    "Indicative pricing seed data",
    "Facility-specific price lists",
    "Supplier catalogs",
    "Market price surveys",
    "Any source that does not carry official NDA registration information",
]

# Provenance rules:
# - Each imported NDA field must carry the SOURCE_PROVENANCE column value from catalog_nda,
#   set to the current official source name at import time.
# - If the source is changed, the loader must record the new source name, the change date, and
#   the records affected in SOURCE_PROVENANCE.md and in reports/audit.
# - If a source field is missing, the loader leaves it null and records the limitation here
#   and in the import report.
# - If a source value diverges from the existing catalog item or brand data, the loader must
#   record the divergence in reports/audit and not silently overwrite the authoritative catalog
#   row unless an explicit reconciliation rule is documented here and approved.

