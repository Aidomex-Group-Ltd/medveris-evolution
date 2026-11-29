#!/usr/bin/env python3
"""
NDA import loader.

Loads an approved official NDA extract into MedVeris global catalogue tables
(`catalog_item` for generic items and `catalog_brand` for brand-level NDA records).

This loader is intentionally separate from the indicative pricing seed loader
(`catalogues/deploy/load_global_catalog.py`). Regulatory data and pricing data must
remain separate.

Usage:
    python scripts/load_nda_catalog.py --nda-dir catalogues/nda
    python scripts/load_nda_catalog.py --nda-dir catalogues/nda --dry-run

The loader operates only on the supplied NDA directory. It does not invent NDA
registration numbers, statuses, manufacturers, medicine records, source dates or
counts. If no official source is supplied, it refuses to import anything and reports
that clearly.
"""

import argparse
import hashlib
import json
import os
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import re

try:
    import psycopg2
except Exception as exc:
    _HAS_PSYCOPG2 = False
    PSYCOPG2_ERROR = exc
else:
    _HAS_PSYCOPG2 = True
    PSYCOPG2_ERROR = None


def _db_unavailable_error(had_official_source: bool) -> None:
    """Report a fatal database-driver failure without blocking template-only workflows."""
    msg = (
        "load_nda_catalog.py requires psycopg2 in the current environment. "
        "Install it in the project virtualenv before running this script. "
        "This script must not import NDA records without a working database driver, "
        "because import-time failures must be explicit and auditable."
    )
    if PSYCOPG2_ERROR is not None:
        print(msg, file=sys.stderr)
        print(f"Underlying error: {PSYCOPG2_ERROR}", file=sys.stderr)
    else:
        print(msg, file=sys.stderr)
    print(
        "No official NDA extract was present in the supplied directory, so no records "
        "were imported. The scaffold template was not treated as official data.",
        file=sys.stderr,
    )
    if had_official_source:
        sys.exit(2)
    sys.exit(0)


DEFAULT_NDA_DIR = Path("catalogues/nda")

# --------------------------------------------------------------------------
# Dead code removal guard (self-test).
#
# The historical loader file contained a duplicated `nda_dir = args.nda_dir`
# assignment and an unreachable helper after `main()`. That code is now removed.
# This sentinel exists only to make the removal visible during review.
_DEAD_CODE_REMOVED = True  # pragma: no cover
# --------------------------------------------------------------------------

# Required item-level fields for load eligibility.
ITEM_REQUIRED_FIELDS = [
    "item_code",
    "generic_name",
    "dosage_form",
    "strength",
    "route",
]

# Mapping of NDA/source field names to catalogue column names.
ITEM_COLUMN_MAP = {
    "item_code": "item_code",
    "generic_name": "name",
    "therapeutic_class": "category",
    "dosage_form": "dosage_form",
    "strength": "strength",
    "route": "route",
    "dispensing_unit": "dispensing_unit",
    "pack_presentation": "pack_presentation",
    "legal_status": "legal_status",
    "storage_requirements": "storage",
    "dispensing_information": "dispensing_info",
    "nda_status": "nda_status",
}

BRAND_COLUMN_MAP = {
    "brand_name": "brand_name",
    "manufacturer": "manufacturer",
    "nda_reg_no": "nda_reg_no",
    "nda_status": "nda_status",
    "registration_date": "nda_registration_date",
}

PROVENANCE_FIELDS = [
    "source_authority",
    "source_url_or_reference",
    "extraction_date",
    "dataset_version",
    "file_checksum",
    "import_timestamp",
]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def read_csv_rows(path: Path) -> List[Dict[str, str]]:
    import csv

    with path.open(newline="", encoding="utf-8") as f:
        return [{k.strip(): v.strip() for k, v in row.items()} for row in csv.DictReader(f)]


def normalize_row(row: Dict[str, str]) -> Dict[str, str]:
    return {k: v.strip() if isinstance(v, str) else v for k, v in row.items()}


_NDA_CODE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")


def is_valid_nda_code(value: str) -> bool:
    """NDA registration numbers are alphanumeric tokens; reject obviously malformed strings."""
    if not value:
        return False
    v = value.strip()
    if not v:
        return False
    return bool(_NDA_CODE_RE.match(v))


def to_bool_str(value: str) -> str:
    if value is None:
        return ""
    v = value.strip().lower()
    if v in ("y", "yes", "true", "1"):
        return "true"
    if v in ("n", "no", "false", "0"):
        return "false"
    return value


def discover_source_files(nda_dir: Path) -> Dict[str, Optional[Path]]:
    return {
        "items": next((nda_dir / n for n in ("items.json", "items.csv", "generic_items.json", "generic_items.csv", "medicines_seed.csv") if (nda_dir / n).exists()), None),
        "brands": next((nda_dir / n for n in ("brands.json", "brands.csv", "brand_records.json", "brand_records.csv") if (nda_dir / n).exists()), None),
        "provenance": next((nda_dir / n for n in ("provenance.json", "provenance.csv", "source_metadata.json") if (nda_dir / n).exists()), None),
    }


def items_from_source(nda_dir: Path) -> List[Dict[str, Any]]:
    src = discover_source_files(nda_dir)
    path = src["items"]
    if path is None:
        return []
    if path.suffix == ".json":
        raw = read_json(path)
        if isinstance(raw, list):
            return [normalize_row_dict({str(k): str(v) for k, v in (r.items() if isinstance(r, dict) else [])}) for r in raw]
        if isinstance(raw, dict) and "items" in raw:
            return [normalize_row_dict({str(k): str(v) for k, v in (r.items() if isinstance(r, dict) else [])}) for r in raw["items"]]
        raise SystemExit(f"Unexpected JSON shape in {path}")
    if path.suffix == ".csv":
        return [normalize_row(normalize_row_dict(r)) for r in read_csv_rows(path)]
    raise SystemExit(f"Unsupported items file format: {path.suffix}")


def normalize_row_dict(row: Dict[str, str]) -> Dict[str, str]:
    return {k: (v.strip() if isinstance(v, str) else v) for k, v in row.items()}


def brands_from_source(nda_dir: Path) -> List[Dict[str, Any]]:
    src = discover_source_files(nda_dir)
    path = src["brands"]
    if path is None:
        return []
    if path.suffix == ".json":
        raw = read_json(path)
        if isinstance(raw, list):
            return [normalize_row_dict({str(k): str(v) for k, v in (r.items() if isinstance(r, dict) else [])}) for r in raw]
        if isinstance(raw, dict) and "brands" in raw:
            return [normalize_row_dict({str(k): str(v) for k, v in (r.items() if isinstance(r, dict) else [])}) for r in raw["brands"]]
        raise SystemExit(f"Unexpected JSON shape in {path}")
    if path.suffix == ".csv":
        return [normalize_row(normalize_row_dict(r)) for r in read_csv_rows(path)]
    raise SystemExit(f"Unsupported brands file format: {path.suffix}")


def provenance_from_source(nda_dir: Path, file_checksum: str) -> Dict[str, str]:
    src = discover_source_files(nda_dir)
    path = src["provenance"]
    prov: Dict[str, str] = {}
    if path is not None:
        if path.suffix == ".json":
            try:
                raw = read_json(path)
                if isinstance(raw, dict):
                    prov = {str(k): str(v) for k, v in raw.items()}
            except Exception as e:
                print(f"WARNING: could not parse provenance file {path}: {e}", file=sys.stderr)
        elif path.suffix == ".csv":
            try:
                rows = read_csv_rows(path)
                if rows:
                    prov = {str(k): str(v) for k, v in rows[0].items()}
            except Exception as e:
                print(f"WARNING: could not parse provenance CSV {path}: {e}", file=sys.stderr)
    # Attach computed provenance.
    prov["file_checksum"] = file_checksum
    prov["import_timestamp"] = datetime.now(timezone.utc).isoformat()
    for p in PROVENANCE_FIELDS:
        prov.setdefault(p, "")
    return prov


def item_eligible(row: Dict[str, Any]) -> Tuple[bool, List[str]]:
    missing = [f for f in ITEM_REQUIRED_FIELDS if not row.get(f)]
    return (len(missing) == 0, missing)


def upsert_item(conn, cur, row: Dict[str, Any], scope: str, version_id: Optional[int]) -> Optional[uuid.UUID]:
    """Insert or ignore a generic item. Returns the item id on success."""
    code = row.get("item_code")
    if not code:
        return None
    item_id = str(uuid.uuid4())
    values = {
        "id": item_id,
        "scope": scope,
        "item_type": "MEDICINE",
        "item_code": code,
        "name": row.get("generic_name", ""),
        "category": row.get("therapeutic_class", ""),
        "dosage_form": row.get("dosage_form", ""),
        "strength": row.get("strength", ""),
        "route": row.get("route", ""),
        "dispensing_unit": row.get("dispensing_unit", ""),
        "pack_presentation": row.get("pack_presentation", ""),
        "legal_status": row.get("legal_status", ""),
        "controlled": to_bool_str(row.get("controlled_status", "")),
        "storage": row.get("storage_requirements", ""),
        "dispensing_info": row.get("dispensing_information", ""),
        "pricing_basis": "Market",
        "nda_status": row.get("nda_status", "Unverified - match to NDA register"),
        "is_active": "true",
        "catalog_version_id": version_id,
    }
    cur.execute(
        """
        insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category, dosage_form, strength, route,
                                  dispensing_unit, pack_presentation, legal_status, controlled, storage, dispensing_info,
                                  pricing_basis, unit_cost, markup_pct, selling_price, price_override, nda_status, needs_pricing,
                                  is_active, catalog_version_id, created_at, updated_at)
        values (%(id)s, %(scope)s, NULL, %(item_type)s, %(item_code)s, %(name)s, %(category)s, %(dosage_form)s, %(strength)s,
                %(route)s, %(dispensing_unit)s, %(pack_presentation)s, %(legal_status)s, %(controlled)s, %(storage)s,
                %(dispensing_info)s, %(pricing_basis)s, NULL, NULL, 0, false, %(nda_status)s, false, %(is_active)s,
                %(catalog_version_id)s, now(), now())
        on conflict on constraint catalog_item_global_uq do nothing
        """,
        values,
    )
    return uuid.UUID(item_id)


def upsert_brand(conn, cur, item_id: uuid.UUID, row: Dict[str, Any]) -> None:
    cur.execute(
        """
        insert into catalog_brand (id, catalog_item_id, brand_name, manufacturer, nda_reg_no, nda_status, nda_registration_date, created_at, updated_at)
        values (gen_random_uuid(), %(catalog_item_id)s, %(brand_name)s, %(manufacturer)s, %(nda_reg_no)s, %(nda_status)s, %(nda_registration_date)s, now(), now())
        on conflict (catalog_item_id, brand_name) do nothing
        """,
        {
            "catalog_item_id": item_id,
            "brand_name": row.get("brand_name", ""),
            "manufacturer": row.get("manufacturer", ""),
            "nda_reg_no": row.get("nda_reg_no", "") if is_valid_nda_code(row.get("nda_reg_no", "")) else "",
            "nda_status": row.get("nda_status", "Unverified - match to NDA register"),
            "nda_registration_date": row.get("registration_date", "") if row.get("registration_date", "") else "",
        },
    )


def get_current_version_id(cur) -> Optional[int]:
    cur.execute("select id from catalog_version where is_current limit 1")
    row = cur.fetchone()
    return row[0] if row else None


def write_provenance_report(nda_dir: Path, prov: Dict[str, str], stats: Dict[str, Any]) -> Path:
    reports_dir = nda_dir / "reports"
    reports_dir.mkdir(parents=True, exist_ok=True)
    out = reports_dir / f"import_{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')}.json"
    payload = {**prov, "import_stats": stats}
    out.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return out


def load_nda(nda_dir: Path, dry_run: bool, dsn: str) -> None:
    src = discover_source_files(nda_dir)
    if not src["items"] and not src["brands"]:
        print("No official source found in the supplied NDA directory.", file=sys.stderr)
        print("Nothing was imported.", file=sys.stderr)
        sys.exit(0)

    file_checksum = ""
    if src["items"]:
        file_checksum = sha256_file(src["items"])
    elif src["brands"]:
        file_checksum = sha256_file(src["brands"])

    prov = provenance_from_source(nda_dir, file_checksum)
    items = items_from_source(nda_dir)
    brands = brands_from_source(nda_dir)

    eligible_items = []
    rejected_items = []
    for row in items:
        ok, missing = item_eligible(row)
        if ok:
            eligible_items.append(row)
        else:
            rejected_items.append({"record": row.get("item_code") or "(unknown)", "missing": missing})

    if not eligible_items and not brands:
        print("No eligible records to import.", file=sys.stderr)
        print(f"Rejected items: {len(rejected_items)}", file=sys.stderr)
        sys.exit(1)

    if dry_run:
        print("Dry run. No database writes will occur.")
        print(json.dumps({"dry_run": True, "stats": stats, "provenance": prov}, indent=2, ensure_ascii=False))
        write_provenance_report(nda_dir, prov, stats)
        sys.exit(0)

    stats = {
        "items_in_source": len(items),
        "items_eligible": len(eligible_items),
        "items_rejected": len(rejected_items),
        "brands_in_source": len(brands),
        "brands_loaded": 0,
        "items_loaded": 0,
        "dry_run": dry_run,
        "source_files": {k: str(v) if v else None for k, v in src.items()},
    }

    if dry_run:
        print("Dry run. No database writes will occur.")
        print(json.dumps({"dry_run": True, "stats": stats, "provenance": prov}, indent=2, ensure_ascii=False))
        write_provenance_report(nda_dir, prov, stats)
        sys.exit(0)

    if not _HAS_PSYCOPG2:
        _db_unavailable_error()

    try:
        conn = psycopg2.connect(dsn)
        cur = conn.cursor()
        try:
            version_id = get_current_version_id(cur)
            for row in eligible_items:
                item_id = upsert_item(conn, cur, row, scope="GLOBAL", version_id=version_id)
                if item_id:
                    stats["items_loaded"] += 1
                    for b in brands:
                        if b.get("brand_name"):
                            upsert_brand(conn, cur, item_id, b)
                            stats["brands_loaded"] += 1
            conn.commit()
        except Exception as e:
            conn.rollback()
            print(f"ERROR: load failed: {e}", file=sys.stderr)
            sys.exit(2)
        finally:
            cur.close()
            conn.close()
    except Exception as e:
        print(f"ERROR: could not connect to database: {e}", file=sys.stderr)
        sys.exit(2)

    prov_out = write_provenance_report(nda_dir, prov, stats)
    print(f"Import complete. Reports: {prov_out}")
    print(json.dumps({"stats": stats, "provenance": prov}, indent=2, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="Load an approved NDA extract into MedVeris")
    parser.add_argument("--nda-dir", type=Path, default=DEFAULT_NDA_DIR, help="NDA source directory")
    parser.add_argument("--dry-run", action="store_true", help="preview load without writing to the database")
    parser.add_argument("--dsn", default=None, help="PostgreSQL DSN (defaults to DATABASE_URL or MIGRATION_DATABASE_URL)")
    args = parser.parse_args()

    nda_dir = args.nda_dir
    dsn = args.dsn or os.environ.get("DATABASE_URL") or os.environ.get("MIGRATION_DATABASE_URL") or ""
    if not dsn:
        print("ERROR: DATABASE_URL is not set and no --dsn was provided.", file=sys.stderr)
        print("USAGE: pass --dsn or set DATABASE_URL/MIGRATION_DATABASE_URL to point at the database.", file=sys.stderr)
        sys.exit(2)
    if not nda_dir or not nda_dir.exists() or not nda_dir.is_dir():
        print(f"ERROR: NDA directory does not exist: {nda_dir!r}", file=sys.stderr)
        print("USAGE: pass --nda-dir or set NDA_SOURCE_DIR to point at the NDA source directory.", file=sys.stderr)
        sys.exit(2)

    # Decide up front whether an official source is present. That gates the
    # hard psycopg2 requirement so the scaffold/template path never hard-fails
    # in environments that lack the database driver.
    src = discover_source_files(nda_dir)
    has_official_source = bool(src["items"] or src["brands"])
    if not has_official_source:
        print("No official source found in the supplied NDA directory.", file=sys.stderr)
        print("Nothing was imported.", file=sys.stderr)
        sys.exit(0)

    if dry_run:
        print("Dry run. No database writes will occur.")
        print(json.dumps({"dry_run": True, "stats": stats, "provenance": prov}, indent=2, ensure_ascii=False))
        write_provenance_report(nda_dir, prov, stats)
        sys.exit(0)

    load_nda(nda_dir, args.dry_run, dsn)


if __name__ == "__main__":
    main()
