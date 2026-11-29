#!/usr/bin/env python3
"""
Load the Medveris Uganda default price list into the GLOBAL catalog (idempotent).

Usage:
  pip install psycopg2-binary openpyxl
  export DATABASE_URL=postgresql://user:pass@host:5432/medveris     # owner/migration role
  python load_global_catalog.py --dir . --xlsx Medveris_Uganda_Default_Pricelist.xlsx \
         --version MVR-UG-2026.11.0 [--dry-run]

Expects medicines_seed.csv, services_seed.csv, supplies_seed.csv (same folder) and the Lists sheet of the xlsx.
Re-running updates GLOBAL rows by item_code and never touches FACILITY rows.
"""
import argparse, csv, os, sys
import psycopg2
from openpyxl import load_workbook

def rows(path):
    with open(path, newline="", encoding="utf-8-sig") as f:
        r = csv.reader(f); next(r)
        return [x for x in r if x]

def num(v):
    return None if v in ("", None) else int(float(v))

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default="."); ap.add_argument("--xlsx", required=True)
    ap.add_argument("--version", required=True); ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    meds = rows(os.path.join(a.dir, "medicines_seed.csv"))
    svcs = rows(os.path.join(a.dir, "services_seed.csv"))
    sups = rows(os.path.join(a.dir, "supplies_seed.csv"))
    wb = load_workbook(a.xlsx, data_only=True); ls = wb["Lists"]

    conn = psycopg2.connect(os.environ["DATABASE_URL"]); cur = conn.cursor()
    try:
        # version
        cur.execute("update catalog_version set is_current=false where is_current")
        cur.execute("""insert into catalog_version(version, notes, is_current) values (%s,%s,true)
                       on conflict (version) do update set is_current=true returning id""",
                    (a.version, "Indicative Uganda default price list; NDA brands unverified"))
        vid = cur.fetchone()[0]

        # dropdown lists
        n_list = 0
        for col in range(1, ls.max_column + 1):
            name = ls.cell(1, col).value
            if not name: continue
            for i, r in enumerate(range(2, ls.max_row + 1)):
                v = ls.cell(r, col).value
                if v is None or str(v).strip() == "": continue
                cur.execute("""insert into catalog_list(list_name,value,sort_order) values (%s,%s,%s)
                               on conflict (list_name,value) do update set sort_order=excluded.sort_order, is_active=true""",
                            (name, str(v), i)); n_list += 1

        UPSERT = """
        insert into catalog_item (scope, item_type, item_code, name, category, dosage_form, strength, route, dispensing_unit,
            pack_presentation, min_level, ven, legal_status, controlled, storage, dispensing_info, pricing_basis,
            unit_cost, markup_pct, selling_price, nda_status, needs_pricing, is_active, catalog_version_id)
        values ('GLOBAL', %(type)s, %(code)s, %(name)s, %(cat)s, %(form)s, %(strength)s, %(route)s, %(unit)s,
            %(pack)s, %(level)s, %(ven)s, %(legal)s, %(ctrl)s, %(storage)s, %(info)s, %(basis)s,
            %(cost)s, %(markup)s, %(price)s, %(nda)s, %(needs)s, %(active)s, %(vid)s)
        on conflict (item_code) where scope='GLOBAL' do update set
            name=excluded.name, category=excluded.category, dosage_form=excluded.dosage_form, strength=excluded.strength,
            route=excluded.route, dispensing_unit=excluded.dispensing_unit, pack_presentation=excluded.pack_presentation,
            min_level=excluded.min_level, ven=excluded.ven, legal_status=excluded.legal_status, controlled=excluded.controlled,
            storage=excluded.storage, dispensing_info=excluded.dispensing_info, pricing_basis=excluded.pricing_basis,
            unit_cost=excluded.unit_cost, markup_pct=excluded.markup_pct, selling_price=excluded.selling_price,
            nda_status=excluded.nda_status, is_active=excluded.is_active, catalog_version_id=excluded.catalog_version_id,
            updated_at=now()
        returning id"""
        base = dict(cat=None, form=None, strength=None, route=None, unit=None, pack=None, level=None, ven=None, legal=None,
                    ctrl=False, storage=None, info=None, basis="Market", cost=None, markup=None, price=0,
                    nda="Unverified - match to NDA register", needs=False, active=True, vid=vid)

        for r in meds:
            d = dict(base, type="MEDICINE", code=r[0], name=r[1], cat=r[2], form=r[4], strength=r[5], route=r[6], unit=r[7],
                     pack=r[8], level=r[9], ven=r[10] or None, legal=r[11], ctrl=(r[12] == "Y"), storage=r[13], info=r[14],
                     basis=r[15], cost=num(r[16]), markup=float(r[17]), price=num(r[18]), nda=r[19], active=(r[20] == "Y"))
            cur.execute(UPSERT, d); item_id = cur.fetchone()[0]
            for b in [x.strip() for x in r[3].split(",") if x.strip()]:
                cur.execute("""insert into catalog_brand(catalog_item_id, brand_name) values (%s,%s)
                               on conflict (catalog_item_id, brand_name) do nothing""", (item_id, b))

        for r in svcs:   # code, dept, category, service, unit, level, price, notes, active
            d = dict(base, type="SERVICE", code=r[0], name=r[3], cat=f"{r[1]} / {r[2]}", unit=r[4], level=r[5],
                     price=num(r[6]), info=r[7], active=(r[8] == "Y"), nda="n/a")
            cur.execute(UPSERT, d)

        for r in sups:   # code, category, item, spec, unit, pack, basis, cost, markup, price, active
            d = dict(base, type="SUPPLY", code=r[0], name=r[2], cat=r[1], strength=r[3], unit=r[4], pack=r[5], basis=r[6],
                     cost=num(r[7]), markup=float(r[8]), price=num(r[9]), active=(r[10] == "Y"), nda="n/a")
            cur.execute(UPSERT, d)

        if a.dry_run:
            conn.rollback()
            cur.execute("select item_type, count(*) from catalog_item where scope='GLOBAL' group by 1 order by 1")
            print("dry-run GLOBAL rows would be:", cur.fetchall(), "| list values:", n_list)
            print("dry-run: rolled back")
        else:
            conn.commit()
            cur.execute("select item_type, count(*) from catalog_item where scope='GLOBAL' group by 1 order by 1")
            print("GLOBAL rows:", cur.fetchall(), "| list values:", n_list)
            print("committed version", a.version)
    except Exception:
        conn.rollback(); raise
    finally:
        conn.close()

if __name__ == "__main__":
    sys.exit(main())
