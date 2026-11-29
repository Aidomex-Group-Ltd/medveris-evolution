# NDA import pending report scaffold for catalogues/nda/reports/pending.py.
#
# This is the template for the pending report produced by the validator and loader. The actual
# report is written by the scripts at runtime. This file is the documented schema and example
# so the pending report structure is stable and reviewable.

EXAMPLE_PENDING_ROW = {
    "nda_reg_no": "NDA-TEMPLATE-001",
    "reason": "template-only; not an official source; not imported",
    "status": "pending",
    "source_dir": "catalogues/nda/templates",
    "source_provenance": "Template fixture (not an official source)",
    "notes": "This row is from the synthetic template and is not an official NDA record. It is listed as pending so the validator can demonstrate the pending report without importing anything.",
}

# The pending report must be kept per import batch. It must record rows that could not be
# imported because they could not be reconciled to an existing catalog_item and catalog_brand,
# or because the official source was not present. The pending report is not an import result;
# it is a record of what was deferred.

# For template-only validation, the pending report must list the template rows as pending and
# must not import them.

