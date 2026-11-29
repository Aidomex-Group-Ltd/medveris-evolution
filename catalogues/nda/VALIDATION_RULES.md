# NDA import validation rules

The validator under `scripts/validate_nda_catalog.py` runs before any load and produces
eight reports. No records are loaded until validation passes or the importer explicitly
accepts the reported issues.

## Principle

Validation is about completeness, consistency and provenance, not about inventing data.
If the supplied source does not provide a field, that is recorded as missing and reported
where mandatory. If it is missing and not mandatory, it is allowed, but never invented.

## Reports

1. **Valid-record report** — records that pass validation and are eligible for import.
2. **Duplicate-record report** — records that duplicate an existing item_code or brand
   within the supplied batch, or that duplicate an already-imported record if this is a
   re-import.
3. **Duplicate NDA registration-number report** — two different records in the supplied
   batch that claim the same `nda_reg_no`, if applicable.
4. **Missing-mandatory-field report** — records missing one or more mandatory fields.
5. **Registration-status report** — distribution of `nda_status` values in the supplied
   batch, including unknown/missing status.
6. **Manufacturer consistency report** — records where brand and/or manufacturer data is
   inconsistent, missing, or where the same brand is supplied with different manufacturers
   in the same batch.
7. **Strength and dosage-form parsing report** — records where strength or dosage form
   could not be parsed cleanly, or where format issues were detected.
8. **Rejected-record report** — records that are not eligible for import and why.

## Mandatory fields

For generic medicine catalogue items:

- `item_code`
- `generic_name`
- `dosage_form`
- `strength`
- `route`

If any mandatory field is missing, the record is rejected and listed in the
missing-mandatory-field report and the rejected-record report.

For brand records:

- `brand_name` is required.
- `manufacturer`, `nda_reg_no`, `nda_status`, `registration_date`, and `source_reference`
  are optional where the source does not supply them.

## Duplicate checks

- The same `item_code` must not appear more than once in the supplied batch unless the
  source explicitly signals a genuine update, and even then the conflict must be reported.
- The same brand name must not be attached to the same `catalog_item_id` more than once.
- If two records in the batch claim the same `nda_reg_no`, that is reported separately
  as a duplicate NDA registration-number issue.

## Registration-status rules

- `nda_status` is validated as supplied. If missing, it is recorded as missing/unknown
  and reported in the registration-status report.
- Do not emit a status that was not present in the source.

## Manufacturer consistency

- If a brand name appears with more than one manufacturer in the same batch, that is
  flagged for review.
- Missing manufacturer is reported as missing, not as an inconsistency requiring a guess.

## Strength and dosage-form parsing

- Strength and dosage form are checked for presence and basic parseability.
- Records with unparseable strength or dosage form are flagged in the parsing report.
- Parsing issues do not automatically reject a record unless they affect a mandatory field
  or a required mapping.

## Rejected-record report

The rejected-record report lists:

- record identifier (for example `item_code` or brand + item_code)
- reason for rejection
- which field(s) caused it

Rejection reasons may include:

- missing mandatory field
- unparseable required field
- duplicate conflict that cannot be resolved automatically
- provenance problem where the source cannot be trusted for the required fields

Where possible, rejection reasons are specific and actionable.

## Count reporting

Counts are calculated from the supplied source only. They are not assumed from memory and
not fixed in advance.

## No official source yet

If no official extract is supplied:

- validate the templates under `templates/`
- report that no official records were imported
- do not create records, registration numbers, statuses, manufacturers, dates, or counts

This is the expected current state.
