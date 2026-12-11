#!/usr/bin/env python3
"""Build the Medveris global default price list from public Ugandan sources.

Sources (copies under catalogues/sources/):
  * Uganda-Essential-Medicines-Health-Supplies-List-2023.pdf (EMHSLU 2023, Ministry of Health):
    medicine and health-supply identity, level of care and VEN class. It carries no prices.
  * Medveris_Hospital_Procedure_Price_List.xlsx: 2017 Uganda Medical/Dental Association fee
    guideline ranges (min-max UGX) for consultations, procedures and imaging.
  * Optional --tariff (default catalogues/sources/reference_facility_tariff_2026.csv): a facility
    master price list (code, department, name, unit, unit_price, status) with current UGX prices.
  * Optional --nda-json: output of nda_register_to_json.py run on the NDA "National Drug Register -
    Human Medicines" PDF. Adds brand and NDA registration records to matching medicines.

Outputs (catalogues/seed/):
  * medveris_global_price_list.csv: one row per unique item, the input for migration 200
  * Medveris_Global_Master_Price_List.xlsx: the same rows laid out like a facility master price
    list (summary tab, one tab per department, consolidated master tab)
  * medveris_global_brands.csv: NDA brand records (only when --nda-json is given)

Pricing rules, stated so a reviewer can check every number:
  * Procedures: midpoint of the 2017 range x --adjustment-factor, rounded to the nearest 500 UGX.
    The min and max are kept alongside so the range stays visible.
  * Tariff rows (--tariff): the tariff's UGX price; a "5,000 - 7,000" range becomes its midpoint,
    rounded to 500 UGX, with the range kept. A tariff row that strictly matches one existing item
    (same name, dosage form and strength) prices that item if it has no price yet, instead of adding
    a second row; every other tariff row becomes a new item, appended so existing codes never move.
  * Medicines and supplies with no tariff price: the price is 0 and the row is marked
    needs_pricing / "Verify Price". A facility sets its own price before it can bill the item.
Nothing is invented: rows missing from a source are not created and no NDA data is inferred.

Duplicates: items are keyed on normalised (section, name, dosage form, strength/specification) for
the EML and (category, section, service, practitioner level) for procedures. Repeats keep the first
occurrence and take the lowest level of care seen; every dropped repeat is reported.

Usage:
  pip install pdfplumber openpyxl
  python3 scripts/build_global_price_list.py [--nda-json nda.json] [--adjustment-factor 1.0]
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from dataclasses import dataclass, field, asdict
from pathlib import Path

import openpyxl
import pdfplumber
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parent.parent
SOURCES = ROOT / "catalogues" / "sources"
SEED = ROOT / "catalogues" / "seed"
EML_PDF = SOURCES / "Uganda-Essential-Medicines-Health-Supplies-List-2023.pdf"
PROCEDURES_XLSX = SOURCES / "Medveris_Hospital_Procedure_Price_List.xlsx"
TARIFF_CSV = SOURCES / "reference_facility_tariff_2026.csv"
TARIFF_SOURCE = "Reference facility tariff 2026"

# Level-of-care order, lowest first. HC4E/RRE (eye-unit variants) map to their base level.
# GH (General Hospital) is an alias of H; UBTS items are held by the Uganda Blood Transfusion Service.
LEVELS = ["HC1", "HC2", "HC3", "HC4", "H", "RR", "NR", "UBTS"]
LEVEL_ALIASES = {"GH": "H", "NTRL": "NR"}  # NTRL: National TB Reference Laboratory
LEVEL_LABEL = {"HC1": "HC I", "HC2": "HC II", "HC3": "HC III", "HC4": "HC IV", "H": "General Hospital",
               "RR": "Regional Referral", "NR": "National Referral", "UBTS": "Blood Transfusion Service"}
# Columns of the EMHSLU laboratory test menu (Section D, Table 1), highest level first.
TEST_MENU_LEVELS = ["NR", "RR", "H", "HC4", "HC3"]
TEST_MENU_PAGES = range(71, 81)

# Department tabs, in the order and with the code prefixes of a facility master price list.
DEPARTMENTS = [
    ("PHM", "Pharmaceuticals", "Essential medicines (EMHSLU 2023, Section A); reference facility tariff 2026"),
    ("CON", "Medical Consumables", "General and specialist health supplies (EMHSLU 2023, Sections B-C); reference facility tariff 2026"),
    ("LAB", "Laboratory Tests", "Laboratory test menu by level of care (EMHSLU 2023, Section D, Table 1); reference facility tariff 2026"),
    ("LSP", "Laboratory Supplies", "Laboratory reagents and consumables (EMHSLU 2023, Section D)"),
    ("SRV", "Clinical & Procedures", "Consultations, procedures and imaging (UMA/UDA fee guidelines 2017); reference facility tariff 2026"),
]
ITEM_TYPE = {"PHM": "MEDICINE", "CON": "SUPPLY", "LAB": "SERVICE", "LSP": "SUPPLY", "SRV": "SERVICE"}


@dataclass
class Item:
    prefix: str
    category: str
    subcategory: str
    name: str
    dosage_form: str = ""
    strength: str = ""
    unit: str = ""
    min_level: str = ""
    ven: str = ""
    price: int = 0
    price_min: int | None = None
    price_max: int | None = None
    status: str = "Verify Price"
    source: str = ""
    source_ref: str = ""
    code: str = ""
    key: tuple = field(default=(), repr=False)


def clean(value) -> str:
    return re.sub(r"\s+", " ", str(value or "").replace("\n", " ")).strip()


def norm(value: str) -> str:
    return re.sub(r"[^a-z0-9%+./]", "", value.lower())


def level_of(raw: str) -> str:
    raw = clean(raw).upper().replace(" ", "")
    for alias, lvl in LEVEL_ALIASES.items():
        if raw.startswith(alias):
            return lvl
    for lvl in sorted(LEVELS, key=len, reverse=True):
        if raw.startswith(lvl):
            return lvl
    return ""


def ven_of(raw: str) -> str:
    raw = clean(raw).upper()
    return raw[:1] if raw[:1] in ("V", "E", "N") else ""


# The PDF drops the space between some words in headings; these are the ones it drops.
GLUED = {"ANDDRESSINGS": "AND DRESSINGS", "ANDTUBES": "AND TUBES", "RESPIRATORYTRACT": "RESPIRATORY TRACT",
         "OFJOINTS": "OF JOINTS", "NEUROSURGICALUSE": "NEUROSURGICAL USE", "PALLIATIVECARE": "PALLIATIVE CARE",
         "ANDANTI": "AND ANTI", "PACKINGBAGS": "PACKING BAGS", "SUPPLIESAND": "SUPPLIES AND",
         "ACCESSSORIES": "ACCESSORIES", "ANTIMIGRAINEMEDICINES": "ANTIMIGRAINE MEDICINES",
         "ACID-BASEDISTURBANCES": "ACID-BASE DISTURBANCES", "CHOLINESTERASEINHIBITORS": "CHOLINESTERASE INHIBITORS",
         "ORTHOPAEDICSUPPLIES": "ORTHOPAEDIC SUPPLIES", "OPHTHALMICSUPPLIES": "OPHTHALMIC SUPPLIES",
         "OPHTHALMOLOGICALPREPARATIONS": "OPHTHALMOLOGICAL PREPARATIONS", "CARDIOVASCULARMEDICINES": "CARDIOVASCULAR MEDICINES",
         "DIAGNOSTICAGENTS": "DIAGNOSTIC AGENTS"}


def title_case_heading(text: str) -> str:
    text = re.sub(r"^\d+(\.\d+)*\.?\s*", "", text).strip()
    for glued, spaced in GLUED.items():
        text = re.sub(glued, spaced, text, flags=re.I)
    # The PDF drops spaces between some words ("CARDIOVASCULARMEDICINES"); keep it readable.
    return re.sub(r"\s+", " ", text).strip().title()


def eml_items(pdf_path: Path, report: list[str]) -> list[Item]:
    """Parse EMHSLU 2023 tables. Heading rows (later cells empty) set category/subcategory."""
    items: list[Item] = []
    # Headings carry across tables and pages: (category, subcategory) per department.
    state: dict[str, tuple[str, str]] = {}
    with pdfplumber.open(pdf_path) as pdf:
        for page_no, page in enumerate(pdf.pages, 1):
            if page_no < 28:
                continue
            if page_no in TEST_MENU_PAGES:
                items.extend(test_menu_items(page, page_no, state))
                continue
            prefix = "PHM" if page_no <= 51 else ("CON" if page_no <= 70 else "LSP")
            for table in page.extract_tables() or []:
                category, subcategory = state.get(prefix, ("", ""))
                for raw in table:
                    cells = [clean(c) for c in raw]
                    if not cells or not cells[0]:
                        continue
                    if cells[0].upper() in ("MEDICINE", "ITEM DESCRIPTION"):
                        continue
                    filled = [c for c in cells[1:] if c]
                    if not filled:
                        head = cells[0]
                        if re.match(r"^\d+\.\s", head):
                            category, subcategory = title_case_heading(head), ""
                        elif re.match(r"^\d+\.\d", head):
                            subcategory = title_case_heading(head)
                        elif head.isupper() and len(head) > 3:
                            category, subcategory = title_case_heading(head), ""
                        elif head.lower().startswith("specialist"):
                            pass
                        else:
                            subcategory = head
                        continue
                    if prefix == "PHM":
                        if len(cells) < 5:
                            report.append(f"p{page_no}: skipped short medicine row {cells}")
                            continue
                        name, form, strength, lvl, ven = cells[0], cells[1], cells[2], cells[3], cells[4]
                        unit = form
                    else:
                        name, spec = cells[0], cells[1] if len(cells) > 1 else ""
                        lvl, ven = (cells[-2], cells[-1]) if len(cells) >= 4 else ("", "")
                        form, strength, unit = "", spec, spec
                    level = level_of(lvl)
                    if not level:
                        report.append(f"p{page_no}: no level of care for {name!r} ({lvl!r}); kept without level")
                    items.append(Item(
                        prefix=prefix, category=category or "Uncategorised", subcategory=subcategory,
                        name=name, dosage_form=form, strength=strength, unit=unit,
                        min_level=level, ven=ven_of(ven), source="EMHSLU 2023",
                        source_ref=f"page {page_no}",
                    ))
                state[prefix] = (category, subcategory)
    return items


LAB_HEADINGS = re.compile(r"^(ha?ematology|bacteriology|parasitology|microbiolog|serology|immunolog|"
                          r"(clinical )?(bio)?chemistry|blood (transfusion|bank)|histo|cyto|molecular|virology|"
                          r"mycology|urinalysis tests|endocrin|hormone|tumou?r markers?|toxicolog|special tests|genetics)", re.I)


def test_menu_items(page, page_no: int, state: dict) -> list[Item]:
    """Table 1 lists tests in five level-of-care columns; a test's level is the lowest column offering it."""
    out: list[Item] = []
    category = state.get("LAB", ("Laboratory", ""))[0]
    for table in page.extract_tables() or []:
        for raw in table:
            cells = [clean(c) for c in raw][:5]
            if not cells or "referral" in cells[0].lower():
                continue
            filled = [c for c in cells if c]
            if not filled:
                continue
            first = filled[0]
            single = len(set(norm(c) for c in filled)) == 1
            if single and len(first.split()) <= 4 and LAB_HEADINGS.match(first):
                category = first.title()
                continue
            for col, test in enumerate(cells):
                if not test or test.endswith(":") or len(test) < 3:
                    continue
                level = TEST_MENU_LEVELS[col] if col < len(TEST_MENU_LEVELS) else ""
                out.append(Item(prefix="LAB", category=category, subcategory="", name=test, unit="Per test",
                                min_level=level, source="EMHSLU 2023 test menu", source_ref=f"page {page_no}"))
    state["LAB"] = (category, "")
    return out


def round_500(value: float) -> int:
    return int(round(value / 500.0)) * 500


def procedure_items(xlsx_path: Path, factor: float) -> list[Item]:
    wb = openpyxl.load_workbook(xlsx_path, data_only=True, read_only=True)
    rows = list(wb["Procedure Price List"].iter_rows(values_only=True))[1:]
    items: list[Item] = []
    for n, r in enumerate(rows, 2):
        if not r or not r[2]:
            continue
        category, section, service, level = clean(r[0]), clean(r[1]), clean(r[2]), clean(r[3])
        lo, hi = r[4], r[5]
        lo = int(lo) if isinstance(lo, (int, float)) else None
        hi = int(hi) if isinstance(hi, (int, float)) else None
        values = [v for v in (lo, hi) if v is not None]
        price = round_500(sum(values) / len(values) * factor) if values else 0
        label = service if section.lower() in service.lower() else f"{section}: {service}"
        if level and level not in ("-", "Not specified"):
            label = f"{label} ({level})"
        items.append(Item(
            prefix="SRV", category=category, subcategory=section, name=label, unit="Per procedure",
            price=price, price_min=round_500(lo * factor) if lo is not None else None,
            price_max=round_500(hi * factor) if hi is not None else None,
            status="Active" if price else "Verify Price",
            source="UMA/UDA fee guidelines 2017", source_ref=f"Procedure Price List row {n}",
        ))
        items[-1].key = ("SRV", norm(category), norm(section), norm(service), norm(level))
    return items


def dedupe(items: list[Item], report: list[str]) -> list[Item]:
    seen: dict[tuple, Item] = {}
    out: list[Item] = []
    for item in items:
        if not item.key:
            item.key = (item.prefix, norm(item.name), norm(item.dosage_form), norm(item.strength))
        first = seen.get(item.key)
        if first is None:
            seen[item.key] = item
            out.append(item)
            continue
        if item.min_level and (not first.min_level or LEVELS.index(item.min_level) < LEVELS.index(first.min_level)):
            first.min_level = item.min_level
        if item.prefix == "LAB" and item.source_ref == first.source_ref:
            continue  # the same test offered at several levels on one test-menu page is one test
        report.append(f"duplicate dropped: {item.prefix} {item.name} | {item.dosage_form} | {item.strength} ({item.source_ref}; kept {first.source_ref})")
    return out


# Dosage-form words in tariff descriptions, mapped to a form class comparable with EMHSLU dosage forms.
FORM_WORDS = [
    ("injection", r"\b(inj|injection|infusion|vial|amp|ampoule)\b"),
    ("oral-solid", r"\b(tabs?|tablets?|caps?|capsules?)\b"),
    ("oral-liquid", r"\b(syrup|suspension|susp|mixture|oral solution)\b"),
    ("drops", r"\b(drops?)\b"),
    ("topical", r"\b(cream|ointment|gel|lotion)\b"),
    ("suppository", r"\b(suppositor(y|ies)|pessar(y|ies))\b"),
]
STRENGTH_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu|%)\b", re.I)
TARIFF_PREFIX = {"PHM": ["PHM"], "CON": ["CON", "LSP"], "LAB": ["LAB"], "SRV": ["SRV"]}


def form_class(text: str) -> str:
    low = text.lower()
    if "powder for injection" in low:
        return "injection"
    for name, pattern in FORM_WORDS:
        if re.search(pattern, low):
            return name
    return ""


def tariff_base_name(text: str) -> str:
    low = STRENGTH_RE.sub(" ", text.lower())
    for _, pattern in FORM_WORDS:
        low = re.sub(pattern, " ", low)
    return norm(re.sub(r"\b(per|test|scan|eye|ear|nasal)\b", " ", low))


def tariff_price(raw: str) -> tuple[int, int | None, int | None]:
    values = [int(v.replace(",", "")) for v in re.findall(r"\d[\d,]*", raw or "")]
    if not values:
        return 0, None, None
    if len(values) == 1:
        return values[0], None, None
    lo, hi = min(values), max(values)
    return round_500((lo + hi) / 2), lo, hi


def merge_tariff(items: list[Item], tariff_path: Path, report: list[str]) -> list[Item]:
    by_name: dict[tuple[str, str], list[Item]] = {}
    for item in items:
        by_name.setdefault((item.prefix, norm(item.name)), []).append(item)
    added: list[Item] = []
    priced = kept = 0
    for row in csv.DictReader(tariff_path.open(encoding="utf-8")):
        prefix = row["tariff_code"].split("-")[0]
        name = clean(row["name"])
        price, lo, hi = tariff_price(row["unit_price"])
        status = "Verify Price" if (row.get("status") or "").strip().lower().startswith("verify") or not price else "Active"
        strength_match = STRENGTH_RE.search(name)
        strength = norm(strength_match.group(0)) if strength_match else ""
        form = form_class(name)
        candidates = [i for p in TARIFF_PREFIX[prefix] for i in by_name.get((p, tariff_base_name(name)), [])]
        if form:
            candidates = [i for i in candidates if form_class(i.dosage_form) in ("", form)]
        if strength:
            candidates = [i for i in candidates if norm(i.strength) == strength]
        elif any(i.strength for i in candidates):
            candidates = []  # no strength on the tariff line: never guess which strength it prices
        if len(candidates) == 1:
            target = candidates[0]
            if target.price == 0 and price:
                target.price, target.price_min, target.price_max, target.status = price, lo, hi, status
                target.source = f"{target.source}; price: {TARIFF_SOURCE}"
                target.source_ref = f"{target.source_ref}; tariff {row['tariff_code']}"
                priced += 1
            else:
                kept += 1
            report.append(f"tariff matched: {row['tariff_code']} {name} -> {target.prefix} {target.name} {target.strength}".rstrip())
            continue
        item = Item(
            prefix=prefix, category=row["department"], subcategory="", name=name, unit=clean(row["unit"]),
            price=price, price_min=lo, price_max=hi, status=status,
            source=TARIFF_SOURCE, source_ref=f"tariff {row['tariff_code']}",
        )
        item.key = (prefix, norm(name), "tariff")
        added.append(item)
    report.append(f"tariff: {len(added)} new items, {priced} existing items priced, {kept} matches kept their existing price")
    return items + added


def assign_codes(items: list[Item]) -> None:
    counters: dict[str, int] = {}
    for item in items:
        counters[item.prefix] = counters.get(item.prefix, 0) + 1
        item.code = f"{item.prefix}-{counters[item.prefix]:04d}"


def attach_nda(items: list[Item], nda_path: Path, report: list[str]) -> list[dict]:
    data = json.loads(nda_path.read_text(encoding="utf-8"))
    by_generic: dict[str, list[Item]] = {}
    for item in items:
        if item.prefix == "PHM":
            by_generic.setdefault(norm(item.name), []).append(item)
    brands, unmatched = [], 0
    for p in data.get("products", []):
        generic = norm(p.get("generic_name") or "")
        matches = by_generic.get(generic, [])
        strength = norm(p.get("strength") or "")
        target = next((m for m in matches if strength and norm(m.strength) == strength), matches[0] if matches else None)
        if target is None:
            unmatched += 1
            continue
        nda = p.get("nda") or {}
        brands.append({
            "item_code": target.code, "brand_name": clean(p.get("brand_name")),
            "manufacturer": clean(p.get("manufacturer")), "nda_reg_no": clean(nda.get("registration_number")),
            "nda_status": clean(nda.get("status")) or "Listed on NDA register",
        })
    seen, unique = set(), []
    for b in brands:
        k = (b["item_code"], b["brand_name"].lower())
        if b["brand_name"] and k not in seen:
            seen.add(k)
            unique.append(b)
    report.append(f"NDA: {len(unique)} brand records attached, {unmatched} register rows had no EMHSLU generic match")
    return unique


CSV_FIELDS = ["item_code", "item_type", "department", "category", "subcategory", "name", "dosage_form",
              "strength", "unit", "min_level", "ven", "unit_price", "price_min", "price_max", "status",
              "needs_pricing", "source", "source_ref"]


def write_csv(items: list[Item], path: Path) -> None:
    dept = {p: n for p, n, _ in DEPARTMENTS}
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=CSV_FIELDS, lineterminator="\n")
        w.writeheader()
        for i in items:
            w.writerow({
                "item_code": i.code, "item_type": ITEM_TYPE[i.prefix], "department": dept[i.prefix],
                "category": i.category, "subcategory": i.subcategory, "name": i.name,
                "dosage_form": i.dosage_form, "strength": i.strength, "unit": i.unit,
                "min_level": LEVEL_LABEL.get(i.min_level, ""), "ven": i.ven, "unit_price": i.price,
                "price_min": "" if i.price_min is None else i.price_min,
                "price_max": "" if i.price_max is None else i.price_max,
                "status": i.status, "needs_pricing": "true" if i.price == 0 else "false",
                "source": i.source, "source_ref": i.source_ref,
            })


HEADERS = ["Item Code", "Item / Service Description", "Dispensing Unit / Pack Size", "Unit Price (UGX)",
           "Order / Dispense Qty", "Line Total (UGX)", "Stock / Tariff Status", "Level of Care", "VEN", "Source"]
TITLE_FONT = Font(bold=True, size=14)
HEADER_FONT = Font(bold=True, color="FFFFFF")
HEADER_FILL = PatternFill("solid", fgColor="1F4E79")
VERIFY_FILL = PatternFill("solid", fgColor="FFF2CC")


def describe(i: Item) -> str:
    parts = [i.name]
    if i.prefix == "PHM":
        parts += [p for p in (i.dosage_form, i.strength) if p]
    elif i.strength and i.prefix != "SRV":
        parts.append(i.strength)
    return " ".join(parts)


def write_item_sheet(ws, title: str, subtitle: str, items: list[Item]) -> None:
    ws.append([title]); ws["A1"].font = TITLE_FONT
    ws.append([subtitle]); ws.append([])
    ws.append(HEADERS)
    for c in ws[4]:
        c.font, c.fill, c.alignment = HEADER_FONT, HEADER_FILL, Alignment(wrap_text=True, vertical="center")
    for n, i in enumerate(items, 5):
        ws.append([i.code, describe(i), i.unit or "Per unit", i.price, 0, f"=D{n}*E{n}", i.status,
                   LEVEL_LABEL.get(i.min_level, ""), i.ven, i.source])
        ws[f"D{n}"].number_format = "#,##0"; ws[f"F{n}"].number_format = "#,##0"
        if i.status != "Active":
            ws[f"G{n}"].fill = VERIFY_FILL
    for col, width in zip("ABCDEFGHIJ", (11, 60, 26, 16, 12, 16, 16, 18, 6, 26)):
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "A5"


def write_xlsx(items: list[Item], path: Path, factor: float) -> None:
    wb = openpyxl.Workbook()
    summary = wb.active
    summary.title = "Executive Summary"
    summary.append(["MEDVERIS — GLOBAL DEFAULT MASTER PRICE LIST"]); summary["A1"].font = TITLE_FONT
    summary.append(["Indicative global defaults for every facility (Currency: UGX). A facility's own price overrides these for that facility only."])
    summary.append([])
    summary.append(["DEPARTMENT CATALOG BREAKDOWN"]); summary["A4"].font = Font(bold=True)
    summary.append(["Department / Tab", "Code Prefix", "Catalog Items", "Priced Items", "Lowest Unit Price (UGX)",
                    "Highest Unit Price (UGX)", "Average Fixed Price (UGX)", "Source"])
    for c in summary[5]:
        c.font, c.fill = HEADER_FONT, HEADER_FILL
    for prefix, name, source in DEPARTMENTS:
        group = [i for i in items if i.prefix == prefix]
        priced = [i.price for i in group if i.price]
        summary.append([name, prefix, len(group), len(priced), min(priced) if priced else None,
                        max(priced) if priced else None, round(sum(priced) / len(priced)) if priced else None, source])
    summary.append([])
    summary.append(["Total unique items", "", len(items), sum(1 for i in items if i.price)])
    summary.append([])
    summary.append(["Notes"]); summary[summary.max_row][0].font = Font(bold=True)
    for note in (
        f"Procedure prices are the midpoint of the 2017 UMA/UDA guideline range x {factor:.2f}, rounded to 500 UGX.",
        "Tariff items carry a current facility tariff price (ranges become their midpoint, rounded to 500 UGX).",
        "Medicines and supplies with no tariff price are listed at 0 with status 'Verify Price' until a facility sets its price.",
        "Items are de-duplicated on name, dosage form and strength/specification. No NDA registration data is inferred.",
    ):
        summary.append([note])
    for col, width in zip("ABCDEFGH", (28, 12, 14, 13, 22, 23, 24, 60)):
        summary.column_dimensions[col].width = width

    for prefix, name, source in DEPARTMENTS:
        write_item_sheet(wb.create_sheet(name), f"MEDVERIS — {name.upper()}", source, [i for i in items if i.prefix == prefix])
    write_item_sheet(wb.create_sheet("Master Price List"), "MEDVERIS — MASTER PRICE LIST",
                     f"Consolidated {len(items)}-item global default schedule across all departments (UGX)", items)
    wb.save(path)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--eml", type=Path, default=EML_PDF)
    ap.add_argument("--procedures", type=Path, default=PROCEDURES_XLSX)
    ap.add_argument("--tariff", type=Path, default=TARIFF_CSV, help="facility tariff CSV; pass an empty value to skip")
    ap.add_argument("--nda-json", type=Path)
    ap.add_argument("--adjustment-factor", type=float, default=1.0)
    ap.add_argument("--out", type=Path, default=SEED)
    a = ap.parse_args()
    report: list[str] = []
    items = dedupe(eml_items(a.eml, report) + procedure_items(a.procedures, a.adjustment_factor), report)
    if a.tariff and str(a.tariff) and a.tariff.is_file():
        items = dedupe(merge_tariff(items, a.tariff, report), report)
    assign_codes(items)
    a.out.mkdir(parents=True, exist_ok=True)
    write_csv(items, a.out / "medveris_global_price_list.csv")
    write_xlsx(items, a.out / "Medveris_Global_Master_Price_List.xlsx", a.adjustment_factor)
    if a.nda_json:
        brands = attach_nda(items, a.nda_json, report)
        with (a.out / "medveris_global_brands.csv").open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=["item_code", "brand_name", "manufacturer", "nda_reg_no", "nda_status"], lineterminator="\n")
            w.writeheader(); w.writerows(brands)
    (a.out / "build_report.txt").write_text("\n".join(report) + "\n", encoding="utf-8")
    counts = {p: sum(1 for i in items if i.prefix == p) for p, _, _ in DEPARTMENTS}
    print(f"{len(items)} unique items {counts}; {sum(1 for r in report if r.startswith('duplicate'))} duplicates dropped; report: {a.out / 'build_report.txt'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
