# NDA import instructions

These instructions describe how to run validation and how to load an official NDA
extract once one is supplied. They apply to the scaffold under `catalogues/nda/`.

## Prerequisites

- A MedVeris database connection is available for the loader.
- The validator runs offline on the supplied source files under `catalogues/nda/`.
- The loader runs against a database and requires an official source file to be present
  and to pass validation first.

## Run validation

Validate the supplied source files under `catalogues/nda/`:

```bash
python scripts/validate_nda_catalog.py --nda-dir catalogues/nda
```

If you want to point the validator at a different directory:

```bash
python scripts/validate_nda_catalog.py --nda-dir /path/to/nda/source
```

The validator will:

- read the supplied source templates/files under the given directory
- check mandatory fields, duplicates, duplicate NDA registration numbers, manufacturer
  consistency, strength/dosage-form parse issues, and provenance completeness
- write reports into `catalogues/nda/reports/` and/or `reports/` under the scanned
  source directory, depending on implementation

If no official source is supplied, the validator should:

- validate the templates under `templates/`
- report that no official records were imported
- not invent or infer NDA registration numbers, statuses, manufacturers, medicine records,
  or counts

## Run the loader

Load an approved official extract:

```bash
python scripts/load_nda_catalog.py --nda-dir catalogues/nda
```

Equivalent form with an explicit path:

```bash
python scripts/load_nda_catalog.py --nda-dir /path/to/nda/source
```

The loader should:

- read the output of the validator
- load only records marked eligible after validation
- persist brand-level NDA information into `catalog_brand`
- persist generic item data into `catalog_item` where applicable
- record provenance in `SOURCE_PROVENANCE.md` and in the import report

## Dry-run

If supported, run a dry-run to preview what would be loaded without writing to the
database:

```bash
python scripts/load_nda_catalog.py --nda-dir catalogues/nda --dry-run
```

A dry-run should still validate first and refuse to proceed if validation issues block
loading.

## What must not happen

- Do not load indicative prices as approved billing prices.
- Do not infer billing prices from NDA registration data.
- Do not invent NDA registration numbers, statuses, manufacturers, medicine records, or
  dates.
- Do not assume a fixed record count; compute counts from the supplied source.
- Do not silently import a file that has not been validated.

## Reports to expect

After validation, you should see:

1. Valid-record report
2. Duplicate-record report
3. Duplicate NDA registration-number report
4. Missing-mandatory-field report
5. Registration-status report
6. Manufacturer consistency report
7. Strength and dosage-form parsing report
8. Rejected-record report

After loading, you should also have:

- updated `SOURCE_PROVENANCE.md` or an import report with source authority, URL/document
  reference, extraction date, dataset version, file checksum, import timestamp, and record
  counts from the supplied source
- a validation report referencing the loaded batch

## Handling the "no official source" case

If the official NDA extract is not yet available:

1. Run the validator against the scaffold/templates only.
2. Treat the result as "no official records imported".
3. Do not attempt a load unless an official source file is present.

That is the intended state of this scaffold today.

## Clean re-import

If an official extract is reused or re-issued, re-run validation before re-loading.
Duplicate behavior should be documented in the duplicate-record report so the importer
can decide how to handle updates, not guess.
