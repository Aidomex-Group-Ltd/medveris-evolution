# NDA import instructions for catalogues/nda/IMPORT_INSTRUCTIONS.md equivalent.

# This file is the single source of truth for the import workflow, the commands to run, the
# prerequisites, the approvals required, and the rollback plan. It is the step-by-step
# companion to the static scaffold documents and the validator/loader scripts.

# Workflow:
# 1. Obtain the official NDA extract from the authorized source described in SOURCE_PROVENANCE.py.
#    This step is external to the repository and requires documented authorization.
# 2. Place the official extract in catalogues/nda/input/ under a versioned directory.
#    Do not place anything except the official extract in that directory.
# 3. Run the validator against the input directory:
#      python scripts/validate_nda_catalog.py --nda-dir catalogues/nda/input
#    Fix any validation failures before proceeding. Do not import failed records.
# 4. Review the validation report and the audit/pending report. Confirm that every imported
#    record reconciles to an existing catalog_item and catalog_brand, or is explicitly listed
#    as pending in the report.
# 5. Obtain sign-off for the import from the authorized reviewer. Record the approval in
#    reports/audit with the reviewer name, date and the import batch id.
# 6. Run the loader:
#      python scripts/load_nda_catalog.py --nda-dir catalogues/nda/input
#    The loader inserts into catalog_nda only and reports the imported rows, the skipped rows
#    and the pending rows.
# 7. Review the loader report and the audit/import report. Confirm that no pricing or billing
#    table was touched.
# 8. Keep the input directory for traceability and archive the import report with the approval.

# Prerequisites:
# - A verified official NDA extract from an authorized source.
# - An approved import batch id recorded in reports/audit.
# - A reviewer sign-off for the import.

# Approvals:
# - NDA imports are regulatory imports. They require approval from the authorized reviewer
#   before the loader runs. The approval must be recorded in reports/audit.

# Rollback:
# - If an import causes a problem, the rollback is: delete the imported catalog_nda rows for
#   that batch id and re-run the validator to confirm the database is back to the pre-import
#   state. The rollback must be recorded in reports/audit.
# - If the official source is later found to be incorrect, the records can be revoked by the
#   same rollback procedure and the source limitation recorded in SOURCE_PROVENANCE.py.

# What this workflow does not do:
# - It does not import indicative pricing.
# - It does not import or modify catalog_item.selling_price or pricing_basis.
# - It does not import facility price lists.
# - It does not touch billing tables.
# - It does not invent, infer or synthesize NDA data.

