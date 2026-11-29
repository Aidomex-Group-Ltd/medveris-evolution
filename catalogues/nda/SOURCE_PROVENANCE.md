# NDA source provenance

Every NDA import batch must be traceable. This file defines the provenance fields we
record and how they are attached to an import.

## Required provenance fields

For each supplied source file or document:

- **Source authority** — the body that issued the extract (for example, the regulator
  or official source of the NDA medicine register). State the authority exactly as
  declared in the supplied source; do not infer an authority.
- **Source URL or supplied document reference** — where the file came from, or the
  reference supplied with it. If no URL is provided, record the supplied document
  reference.
- **Extraction date** — the date the source file was extracted or issued, as declared
  in the source.
- **Dataset version** — the version string supplied by the source, if any.
- **File checksum** — a checksum (for example SHA-256) computed from the supplied file
  at import time.
- **Import timestamp** — the UTC timestamp when the batch was imported into MedVeris.

## Recording location

- Provenance is written to `SOURCE_PROVENANCE.md` for human readability.
- Each load run also produces an import report under `reports/` that includes the same
  metadata for that batch.
- The loader records an import timestamp and the file checksum it computed.

## Rules

- Do not infer a source authority, source URL, extraction date, dataset version, or
  checksum from memory.
- If a field is unavailable in the supplied source, record that it was not provided.
- Do not invent a previous import record or a prior dataset version.
- If no official source file has been supplied, state that clearly and record no
  provenance claims.

## Current state

No official NDA extract has been supplied to this scaffold yet.

Therefore:

- No source authority has been recorded.
- No source URL or document reference has been recorded.
- No extraction date, dataset version, file checksum or import timestamp has been
  recorded.
- No NDA medicine records have been imported.

When an official source is supplied, the validator must be run first, then the loader
may import only if the validation reports allow it. The provenance fields above will be
filled from the supplied source, not invented.

## Example (illustrative only, do not treat as real data)

The following is a **template** of how provenance is recorded once a real source is
provided; the values shown are placeholders and must be replaced with the actual
supplied values.

- Source authority: _(to be supplied)_
- Source URL / document reference: _(to be supplied)_
- Extraction date: _(to be supplied)_
- Dataset version: _(to be supplied)_
- File checksum: _(to be supplied)_
- Import timestamp: _(to be supplied)_
- Records imported: _(calculated from supplied source only)_
- Validation report: _(path to generated report)_
