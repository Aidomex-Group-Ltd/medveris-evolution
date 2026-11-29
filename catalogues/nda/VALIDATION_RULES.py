# NDA import validation rules for catalogues/nda/VALIDATION_RULES.md equivalent.

# This file is the single source of truth for the validation rules applied by
# scripts/validate_nda_catalog.py and scripts/load_nda_catalog.py. The validator and
# loader both read these rules; the validator applies them at template time, the loader
# applies them at import time, and both report failures and warnings per the rules.

RULES = {
    "nda_reg_no": {
        "required": True,
        "type": "non-empty string",
        "unique": True,
        "reconcile": "must match an existing catalog_item.code or be reported as pending",
        "format_check": "must not be empty",
        "provenance_required": True,
    },
    "nda_status": {
        "required": False,
        "type": "string or null",
        "allowed_values": ["Registered", "Conditional", "Suspended", "Withdrawn", "Renewed", "Not registered", None],
        "notes": "If the source uses another status, the loader must map it to one of these or leave it null and record the divergence.",
    },
    "nda_registration_date": {
        "required": False,
        "type": "YYYY-MM-DD date string or null",
        "format_check": "must be a valid calendar date if supplied",
    },
    "medicine_name": {
        "required": False,
        "type": "non-empty string or null",
    },
    "brand_name": {
        "required": False,
        "type": "non-empty string or null",
    },
    "manufacturer": {
        "required": False,
        "type": "non-empty string or null",
    },
    "dosage_form": {
        "required": False,
        "type": "non-empty string or null",
    },
    "strength": {
        "required": False,
        "type": "non-empty string or null",
    },
    "route": {
        "required": False,
        "type": "non-empty string or null",
    },
    "pack_presentation": {
        "required": False,
        "type": "non-empty string or null",
    },
    "source_provenance": {
        "required": True,
        "type": "non-empty string",
        "notes": "Must be set to the current official source name from SOURCE_PROVENANCE.py at import time.",
    },
    "reconciliation": {
        "required": True,
        "notes": "Each imported NDA record must be tied to the authoritative catalog item by code. Records that cannot be reconciled are reported and not imported.",
    },
    "free_basis_independence": {
        "required": True,
        "notes": "This validator and loader do not import or modify indicative pricing, selling_price, pricing_basis or any billing price. NDA data is regulatory metadata only. Free (GoU/donor) billing behavior remains governed by catalog_item.pricing_basis and the billing path in finance.ts.",
    },
}

# Validator behavior:
# - When run against the scaffold templates, the validator checks that templates conform to
#   these rules and that the official source is not present in the template folder.
# - When run against an official dir with --nda-dir, the validator applies the same rules to
#   the source data before the loader imports anything.
# - Warnings are reported for missing optional fields and source limitations.
# - Errors are reported for missing required fields, bad formats, duplicate nda_reg_no and
#   unreconciled records.

# Loader behavior:
# - The loader applies the same rules at import time.
# - The loader rejects any source row that fails validation.
# - The loader does not invent, infer or synthesize any NDA data.
# - The loader does not update any pricing or billing table.

