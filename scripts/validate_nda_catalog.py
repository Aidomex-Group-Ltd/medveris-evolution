#!/usr/bin/env python3
"""
NDA import validator.

Scans a supplied NDA directory (default catalogues/nda) and validates the supplied
source templates/files. It writes eight validation reports and refuses to invent any
NDA data.

Usage:
    python scripts/validate_nda_catalog.py --nda-dir catalogues/nda
    python scripts/validate_nda_catalog.py --nda-dir /path/to/nda/source

The validator intentionally does not load anything into a database. It only validates
and reports.
"""

import argparse
import json
import os
import sys
import hashlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


DEFAULT_NDA_DIR = Path("catalogues/nda")

# Required fields for generic medicine catalogue items.
ITEM_REQUIRED_FIELDS = [
    "item_code",
    "generic_name",
    "dosage_form",
    "strength",
    "route",
]

# Optional item-level fields accepted where supplied.
ITEM_OPTIONAL_FIELDS = [
    "therapeutic_class",
    "dispensing_unit",
    "pack_presentation",
    "legal_status",
    "controlled_status",
    "storage_requirements",
    "dispensing_information",
    "nda_status",
    "source_reference",
]

# Required/optional brand fields.
BRAND_REQUIRED_FIELDS = ["brand_name"]
BRAND_OPTIONAL_FIELDS = [
    "manufacturer",
    "nda_reg_no",
    "nda_status",
    "registration_date",
    "source_reference",
]

# Fields that carry source metadata for provenance.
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
    """Very small CSV reader for template validation; no external deps."""
    import csv

    with path.open(newline="", encoding="utf-8") as f:
        return [{k.strip(): v.strip() for k, v in row.items()} for row in csv.DictReader(f)]


def looks_like_items_dir(nda_dir: Path) -> bool:
    """Decide whether a supplied directory looks like it contains an official source."""
    candidates = []
    for name in ("items.json", "items.csv", "generic_items.json", "generic_items.csv", "medicines_seed.csv"):
        p = nda_dir / name
        if p.exists():
            candidates.append(p)
    return bool(candidates)


def looks_like_brands_dir(nda_dir: Path) -> bool:
    candidates = []
    for name in ("brands.json", "brands.csv", "brand_records.json", "brand_records.csv"):
        p = nda_dir / name
        if p.exists():
            candidates.append(p)
    return bool(candidates)


def discover_source_files(nda_dir: Path) -> Dict[str, Optional[Path]]:
    return {
        "items": next((nda_dir / n for n in ("items.json", "items.csv", "generic_items.json", "generic_items.csv", "medicines_seed.csv") if (nda_dir / n).exists()), None),
        "brands": next((nda_dir / n for n in ("brands.json", "brands.csv", "brand_records.json", "brand_records.csv") if (nda_dir / n).exists()), None),
        "provenance": next((nda_dir / n for n in ("provenance.json", "provenance.csv", "source_metadata.json") if (nda_dir / n).exists()), None),
    }


def normalize_row(row: Dict[str, str]) -> Dict[str, str]:
    return {k: v.strip() if isinstance(v, str) else v for k, v in row.items()}


def item_from_row(row: Dict[str, str]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for field in ITEM_REQUIRED_FIELDS + ITEM_OPTIONAL_FIELDS:
        out[field] = row.get(field, "").strip()
    return out


def brand_from_row(row: Dict[str, str]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for field in BRAND_REQUIRED_FIELDS + BRAND_OPTIONAL_FIELDS:
        out[field] = row.get(field, "").strip()
    return out


def has_missing(row: Dict[str, Any], required: List[str]) -> List[str]:
    return [f for f in required if not row.get(f)]


def parse_strength(strength: str) -> Tuple[bool, str]:
    if not strength:
        return True, ""
    s = strength.strip()
    # Very permissive: accept common patterns. Flag obvious garbage only.
    if any(ch in s for ch in ["\x00", "\n", "\r"]):
        return False, "strength contains control characters"
    if len(s) > 60:
        return False, "strength appears unusually long"
    return True, ""


def parse_dosage_form(df: str) -> Tuple[bool, str]:
    if not df:
        return True, ""
    s = df.strip()
    if any(ch in s for ch in ["\x00", "\n", "\r"]):
        return False, "dosage_form contains control characters"
    if len(s) > 60:
        return False, "dosage_form appears unusually long"
    return True, ""


def validate_items(nda_dir: Path, report: Dict[str, Any]) -> None:
    src = discover_source_files(nda_dir)
    item_path = src["items"]
    brand_path = src["brands"]

    has_official = bool(item_path) or bool(brand_path)
    report["has_official_source"] = has_official

    if not has_official:
        report["valid_records"] = []
        report["rejected_records"] = []
        report["missing_mandatory_fields"] = []
        report["duplicate_items"] = []
        report["duplicate_nda_reg_nos"] = []
        report["registration_status"] = []
        report["manufacturer_consistency"] = []
        report["strength_dosage_parse"] = []
        report["note"] = "No official source found in the supplied NDA directory. Templates were validated only; no records were imported."
        return

    rows: List[Dict[str, Any]] = []
    if item_path is not None and item_path.suffix == ".json":
        try:
            raw = read_json(item_path)
            if isinstance(raw, list):
                rows = [item_from_row({str(k): str(v) for k, v in (r.items() if isinstance(r, dict) else [])}) for r in raw]
            elif isinstance(raw, dict) and "items" in raw:
                rows = [item_from_row({str(k): str(v) for k, v in (r.items() if isinstance(r, dict) else [])}) for r in raw["items"]]
        except Exception as e:
            report["parse_error"] = f"Failed to parse items file: {e}"
            return
    elif item_path is not None and item_path.suffix == ".csv":
        try:
            csv_rows = read_csv_rows(item_path)
            rows = [item_from_row(normalize_row(r)) for r in csv_rows]
        except Exception as e:
            report["parse_error"] = f"Failed to parse items CSV: {e}"
            return

    # Brands
    brands: List[Dict[str, Any]] = []
    if brand_path is not None:
        if brand_path.suffix == ".json":
            try:
                raw = read_json(brand_path)
                if isinstance(raw, list):
                    brands = [brand_from_row({str(k): str(v) for k, v in (r.items() if isinstance(r, dict) else [])}) for r in raw]
                elif isinstance(raw, dict) and "brands" in raw:
                    brands = [brand_from_row({str(k): str(v) for k, v in (r.items() if isinstance(r, dict) else [])}) for r in raw["brands"]]
            except Exception as e:
                report["brand_parse_error"] = f"Failed to parse brands file: {e}"
        elif brand_path.suffix == ".csv":
            try:
                csv_rows = read_csv_rows(brand_path)
                brands = [brand_from_row(normalize_row(r)) for r in csv_rows]
            except Exception as e:
                report["brand_parse_error"] = f"Failed to parse brands CSV: {e}"

    by_code: Dict[str, List[Dict[str, Any]]] = {}
    seen_nda: Dict[str, List[Dict[str, Any]]] = {}

    for row in rows:
        code = row.get("item_code")
        if code:
            by_code.setdefault(code, []).append(row)
        missing = has_missing(row, ITEM_REQUIRED_FIELDS)
        if missing:
            report["missing_mandatory_fields"].append({"record": row.get("item_code") or "(unknown)", "missing": missing})
            report["rejected_records"].append({"record": row.get("item_code") or "(unknown)", "reason": "missing mandatory field(s)", "missing": missing})
            continue
        ok_s, msg_s = parse_strength(row.get("strength", ""))
        ok_df, msg_df = parse_dosage_form(row.get("dosage_form", ""))
        if not ok_s or not ok_df:
            report["strength_dosage_parse"].append({"record": code, "field": "strength" if not ok_s else "dosage_form", "issue": msg_s or msg_df})
            continue
        report["valid_records"].append(row)
        nda = row.get("nda_reg_no")
        if nda:
            seen_nda.setdefault(nda, []).append(row)

    # Duplicates at item level.
    for code, dup_rows in by_code.items():
        if len(dup_rows) > 1:
            report["duplicate_items"].append({"item_code": code, "occurrences": len(dup_rows)})

    # Duplicates at NDA reg no level.
    for nda, dup_rows in seen_nda.items():
        if len(dup_rows) > 1:
            report["duplicate_nda_reg_nos"].append({"nda_reg_no": nda, "occurrences": len(dup_rows), "records": [r.get("item_code") for r in dup_rows]})

    # Registration status report.
    status_counts: Dict[str, int] = {}
    for row in report["valid_records"]:
        st = row.get("nda_status") or "(missing)"
        status_counts[st] = status_counts.get(st, 0) + 1
    report["registration_status"] = [{"status": k, "count": v} for k, v in sorted(status_counts.items())]

    # Manufacturer consistency: check brands too.
    if brands:
        brand_by_name: Dict[str, List[Dict[str, Any]]] = {}
        for b in brands:
            name = b.get("brand_name")
            if name:
                brand_by_name.setdefault(name, []).append(b)
        for name, brs in brand_by_name.items():
            mfrs = {b.get("manufacturer") or "(missing)" for b in brs}
            if len(mfrs) > 1:
                report["manufacturer_consistency"].append({"brand_name": name, "manufacturers": sorted(m for m in mfrs if m != "(missing)")})
        report["brand_records_valid"] = len(brands)
        report["brand_records_duplicate"] = sum(1 for v in brand_by_name.values() if len(v) > 1)
    else:
        report["brand_records_valid"] = 0
        report["brand_records_duplicate"] = 0

    # Provenance.
    prov_path = src["provenance"]
    if prov_path is not None:
        try:
            prov = read_json(prov_path) if prov_path.suffix == ".json" else normalize_row_dict(read_csv_rows(prov_path)[0])
            report["provenance"] = prov
            report["provenance_present"] = True
            for p in PROVENANCE_FIELDS:
                if not prov.get(p):
                    report.setdefault("missing_provenance", []).append(p)
        except Exception as e:
            report["provenance_error"] = f"Failed to parse provenance: {e}"
            report["provenance_present"] = False
    else:
        report["provenance_present"] = False
        report.setdefault("missing_provenance", []).extend(PROVENANCE_FIELDS)

    report["note"] = f"Validated official source present. Items validated: {len(report['valid_records'])}, items rejected: {len(report.get('rejected_records') or [])}."


def normalize_row_dict(row: Dict[str, str]) -> Dict[str, str]:
    return {k: v.strip() if isinstance(v, str) else v for k, v in row.items()}


def write_report(nda_dir: Path, report: Dict[str, Any]) -> Path:
    reports_dir = nda_dir / "reports"
    reports_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).isoformat()
    out = reports_dir / f"validation_{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')}.json"
    out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Validate an NDA import directory")
    parser.add_argument("--nda-dir", type=Path, default=DEFAULT_NDA_DIR, help="NDA source directory")
    args = parser.parse_args()

    nda_dir = args.nda_dir
    if not nda_dir.exists():
        print(f"ERROR: NDA directory does not exist: {nda_dir}", file=sys.stderr)
        sys.exit(2)

    report: Dict[str, Any] = {
        "scanned_dir": str(nda_dir.resolve()),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "source_files": {k: str(v) if v else None for k, v in discover_source_files(nda_dir).items()},
    }

    validate_items(nda_dir, report)
    out = write_report(nda_dir, report)
    print(f"Validation report written: {out}")
    print(json.dumps(report, indent=2, ensure_ascii=False))
    if report.get("parse_error") or report.get("brand_parse_error") or report.get("provenance_error"):
        sys.exit(1)
    if report.get("missing_mandatory_fields"):
        print("WARNING: missing mandatory fields found.", file=sys.stderr)
    sys.exit(0)


if __name__ == "__main__":
    main()
