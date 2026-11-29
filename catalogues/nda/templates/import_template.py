# NDA import template fixture for catalogues/nda/templates/import_template.py.
#
# This is a synthetic template used only for validator validation when the official source is
# not available. It is not an official NDA extract and must not be imported. It demonstrates
# the expected template shape so the validator can exercise its rules without touching any
# official record.
#
# The template is validated by scripts/validate_nda_catalog.py when run with --nda-dir
# catalogues/nda. The validator must:
#  - Accept the template files as structurally valid.
#  - Reject any attempt to import the template into catalog_nda.
#  - Report that no official source was present and no records were imported.

EXAMPLE_TEMPLATE_ROW = {
    "nda_reg_no": "NDA-TEMPLATE-001",
    "medicine_name": "Template medicine name",
    "brand_name": "Template brand name",
    "manufacturer": "Template manufacturer",
    "nda_status": "Registered",
    "nda_registration_date": "2026-01-01",
    "dosage_form": "tablet",
    "strength": "250 mg",
    "route": "oral",
    "pack_presentation": "10 x 250 mg",
    "source_provenance": "Template fixture (not an official source)",
}

# The template must not be used as a source for import. The validator must flag any directory
# that contains only template files as "no official source present" and must not import it.


def is_template_only(directory: str) -> bool:
    """Return True when the named directory contains only template fixtures and no official
    NDA source files. This is the guard the validator uses to decide that validation must be
    template-only and that nothing may be imported."""
    import os
    if not os.path.isdir(directory):
        return True
    allowed = { 'import_template.py', '__init__.py', 'README.md', 'IMPORT_INSTRUCTIONS.md', 'IMPORTED_RECORDS.md', 'VALIDATION_REPORT.md' }
    for entry in os.listdir(directory):
        if entry.startswith('.'):
            continue
        ext = os.path.splitext(entry)[1].lower()
        if ext not in {'.py', '.md', '.csv', '.json', '.xml', '.xlsx', '.xls'}:
            continue
        if entry in allowed:
            continue
        return False
    return True
