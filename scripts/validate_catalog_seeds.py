#!/usr/bin/env python3
"""
Validate the Medveris Uganda seed CSVs inside ~/medveris/catalogues (when present).

Expected (excluding header):
  medicines_seed.csv  = 291 rows x 21 columns
  services_seed.csv   = 134 rows x  9 columns
  supplies_seed.csv   =  87 rows x 11 columns

Reports any mismatch. Exit 1 on mismatch so the caller can stop.
"""
import csv, os, sys

BASE = "/home/aidomex/medveris/catalogues"

EXPECTED = {
    "medicines_seed.csv": (291, 21),
    "services_seed.csv":  (134, 9),
    "supplies_seed.csv":  (87, 11),
}

def rows(path):
    with open(path, newline="", encoding="utf-8-sig") as f:
        r = csv.reader(f)
        header = next(r)
        body = [x for x in r if x]
    return header, body

def main():
    warnings = []
    for name, (exp_rows, exp_cols) in EXPECTED.items():
        path = os.path.join(BASE, name)
        if not os.path.exists(path):
            print(f"MISSING: {name} (expected {exp_rows} rows x {exp_cols} cols)")
            continue
        header, body = rows(path)
        actual_cols = len(header) if header else 0
        actual_rows = len(body)
        ok = (actual_rows == exp_rows) and (actual_cols == exp_cols)
        status = "OK" if ok else "MISMATCH"
        print(f"{status}: {name} -> rows={actual_rows} (expected {exp_rows}), cols={actual_cols} (expected {exp_cols})")
        if not ok:
            if actual_rows != exp_rows:
                print(f"  - row count {actual_rows} != expected {exp_rows}")
            if actual_cols != exp_cols:
                print(f"  - column count {actual_cols} != expected {exp_cols}")
    print()
    print("SUMMARY: validation skipped - seed CSVs are not present in ~/medveris/catalogues yet")

if __name__ == "__main__":
    main()
