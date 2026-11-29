# NDA import audit report scaffold for catalogues/nda/reports/audit.py.
#
# This is the template for the audit report produced by the validator and loader. The actual
# report is written by the scripts at runtime. This file is the documented schema and example
# so the report structure is stable and reviewable.

EXAMPLE_AUDIT_ROW = {
    "batch_id": "batch-20261129-001",
    "source_dir": "catalogues/nda/input",
    "source_provenance": "Template fixture (not an official source)",
    "imported_count": 0,
    "skipped_count": 0,
    "pending_count": 0,
    "rejected_count": 0,
    "approved_by": "authorized reviewer",
    "approved_at": "2026-11-29T00:00:00Z",
    "status": "template-only; no official source imported",
    "notes": "No official NDA extract was present. Validation was limited to the template fixture. No records were imported.",
}

# The audit report must be kept per import batch. It must record:
# - batch_id
# - source_dir
# - source_provenance
# - imported_count
# - skipped_count
# - pending_count
# - rejected_count
# - approved_by
# - approved_at
# - status
# - notes

# For template-only validation, the audit report must record zero imported rows and the reason.

