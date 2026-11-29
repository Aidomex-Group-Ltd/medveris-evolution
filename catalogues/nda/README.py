# NDA catalogue scaffold for catalogues/nda/README.md equivalent.

# Purpose:
# This directory is the authoritative scaffold for importing and validating National Drug
# Authority (NDA) medicine registration data into MedVeris. It holds the import mapping,
# source provenance, validation rules, import instructions, templates and reports.

# Relationship to the rest of MedVeris:
# - NDA data is regulatory metadata about registered medicines, brands and manufacturers.
# - It is kept in catalog_nda, separate from catalog_item, catalog_brand, catalog_list,
#   catalog_default_pricelist, master_prices, price_lists, price_list_prices, service_catalog
#   and invoice_items.
# - NDA registration numbers are reconciled to catalog_item by code, and brand NDA data is
#   reconciled to catalog_brand.brand_name.
# - NDA data does not replace or repurpose any pricing table. Indicative prices remain
#   indicative; approved billing prices remain governed by the billing path until separately
#   approved.
# - Free billing behavior (Free (GoU/donor)) is governed by catalog_item.pricing_basis and the
#   billing path, not by this scaffold.

# Directory contents:
# - IMPORT_MAPPING.py: field-level NDA import mapping.
# - SOURCE_PROVENANCE.py: expected official source and provenance rules.
# - VALIDATION_RULES.py: validator and loader validation rules.
# - IMPORT_INSTRUCTIONS.py: import workflow, prerequisites, approvals and rollback.
# - templates/: sample template fixture for validator-only validation when no official source
#   is present.
# - reports/: import reports, audit and pending records.

# Constraints:
# - No NDA records are imported until the official source is supplied and authorized.
# - No NDA data is invented, inferred or synthesized.
# - No pricing or billing table is touched by this scaffold.
# - The validator and loader operate with --nda-dir catalogues/nda and validate only the
#   template when the official source is unavailable.

