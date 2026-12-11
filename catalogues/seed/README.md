# Global default price list (seed)

The global catalogue every facility falls back to. A facility's own price (set in **Billing → Price lists → Catalogue prices**, or published on one of its price lists) replaces the global price for that facility only.

| File | What it is |
|---|---|
| `medveris_global_price_list.csv` | One row per unique item; the input to migration 200 |
| `Medveris_Global_Master_Price_List.xlsx` | The same rows as a master price list workbook: summary tab, one tab per department, consolidated master tab |
| `build_report.txt` | Dropped duplicates and rows with no level of care, from the last build |
| `medveris_global_brands.csv` | NDA brand records, only present once an NDA register extract has been supplied |

## Sources (`catalogues/sources/`)

- **Essential Medicines and Health Supplies List for Uganda (EMHSLU) 2023**, Ministry of Health: medicines (Section A), general and specialist health supplies (B–C), the laboratory test menu by level of care and laboratory supplies (D). Gives identity, level of care and VEN class. It has **no prices**.
- **Medveris_Hospital_Procedure_Price_List.xlsx**: 2017 fee guideline ranges from the Uganda Medical and Dental Associations (USAID/Cardno report) for consultations, procedures and imaging.
- **NDA National Drug Register (human medicines)**: not yet included. nda.or.ug refuses automated downloads, so the register PDF has to be saved by hand. Convert it with `nda_register_to_json.py`, then rebuild with `--nda-json`.

## Pricing rules

- Procedures: midpoint of the 2017 range × `--adjustment-factor` (default 1.00), rounded to the nearest 500 UGX. The 2017 range is kept in each item's notes.
- Medicines, supplies and lab tests: no public price source exists, so they are listed at 0 with `needs_pricing` ("Verify Price"). Each facility prices them before billing them.
- No NDA registration data is inferred.

## Codes and duplicates

Codes use department prefixes: `PHM` medicines, `CON` consumables, `LAB` laboratory tests, `LSP` laboratory supplies, `SRV` clinical services and procedures. Items are de-duplicated on name + dosage form + strength or specification (and on category + section + service + practitioner level for procedures). The first occurrence is kept with the lowest level of care seen. Codes follow source order, so a rebuild from the same sources gives the same codes.

## Rebuild

```bash
python3 -m venv /tmp/pricelist-venv && /tmp/pricelist-venv/bin/pip install pdfplumber openpyxl
/tmp/pricelist-venv/bin/python scripts/build_global_price_list.py            # optional: --nda-json nda.json --adjustment-factor 1.45
python3 scripts/generate_global_price_seed_migration.py --out packages/db/migrations/<next>_global_price_list_seed.sql
```

A rebuild after migration 200 has shipped goes into a **new** migration number. The seed migration upserts GLOBAL rows by code and never touches facility prices.
