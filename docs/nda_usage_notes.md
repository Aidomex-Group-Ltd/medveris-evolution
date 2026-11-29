# NDA validator and loader usage notes

These scripts are intentionally separate from the indicative pricing seed
loader (`catalogues/deploy/load_global_catalog.py`). Regulatory data and
pricing data must remain separate.

## Validator (template-only in this branch)

    python3 scripts/validate_nda_catalog.py --nda-dir catalogues/nda

This branch has no official NDA extract, so the validator only exercises the
scaffold template. Validated template rows are reported as pending and are
not imported.

## Loader (gated on an official source + a real database)

    python3 scripts/load_nda_catalog.py --nda-dir catalogues/nda --dry-run
    python3 scripts/load_nda_catalog.py --nda-dir catalogues/nda --dsn "$DATABASE_URL"

The loader will refuse to import anything when:
- no official source file (`items.*` or `brands.*`) is present in the
  supplied directory, or
- the database driver is unavailable and no official source is present.

When no official source is present, the loader prints:

    No official source found in the supplied NDA directory.
    Nothing was imported.

and exits successfully. It must never invent NDA registration numbers,
statuses, manufacturers, dates, or counts.

When an official extract is available, run the validator against it first,
review the pending/rejected reports, and then run the loader with a real DSN.
The `--dry-run` flag does not change the "no official source" behaviour: a
dry run with no official source still imports nothing.

## Provenance

Every import run writes a provenance report under `catalogues/nda/reports/`.
For template-only validation, that report records zero imported rows and the
reason.
