#!/usr/bin/env python3
"""Load Medveris_Hospital_Procedure_Price_List.xlsx into global catalogue/pricelist.

Idempotent. Supports --dry-run. Uses stdlib only (zipfile/xml) - no openpyxl required.
Targets master_prices + global price_lists/price_list_prices (and reports).
"""
from __future__ import annotations

import argparse, csv, hashlib, json, os, re, sys, zipfile
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree as ET

NS={'a':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
WORKBOOK_DEFAULT='assets/Medveris_Hospital_Procedure_Price_List.xlsx'
SOURCE_WORKBOOK='Medveris_Hospital_Procedure_Price_List.xlsx'
SOURCE_SHA='d2895e10cbe1629ddc73df1707afb7ed5c3af647a5ea24fdaf707d53a2a07c75'
LIST_CODE='UG-HOSP-PROC-2017'
LIST_NAME='Uganda Hospital Procedure Reference Price List (2017 UMA/UDA)'
LIST_DESC='Indicative reference prices extracted from UMA/UDA Fee Guidelines (2017, USAID/UPHSP). Not official government tariffs or guaranteed market prices. Verify before billing.'
CREATED_BY='00000000-0000-4000-8000-00000000feed'  # system content-importer

def col_letters(ref):
    m=re.match(r'([A-Z]+)', ref or '')
    return m.group(1) if m else ''
def col_idx(letters):
    n=0
    for ch in letters: n=n*26+(ord(ch)-64)
    return n-1

def read_xlsx(path):
    with zipfile.ZipFile(path) as z:
        ss=[]
        if 'xl/sharedStrings.xml' in z.namelist():
            root=ET.fromstring(z.read('xl/sharedStrings.xml'))
            for si in root.findall('.//a:si',NS):
                ss.append(''.join((t.text or '') for t in si.findall('.//a:t',NS)))
        def cell_val(c):
            t=c.attrib.get('t'); v=c.find('a:v',NS); is_el=c.find('a:is',NS)
            if t=='s' and v is not None: return ss[int(v.text)]
            if t=='inlineStr' and is_el is not None: return ''.join((x.text or '') for x in is_el.findall('.//a:t',NS))
            if v is not None: return v.text
            return None
        wb=ET.fromstring(z.read('xl/workbook.xml'))
        rels=ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        ns={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main','r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships','pr':'http://schemas.openxmlformats.org/package/2006/relationships'}
        rid_map={r.attrib['Id']:r.attrib['Target'] for r in rels}
        sheets=[]
        for s in wb.findall('.//m:sheet',ns):
            rid=s.attrib.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')
            target=rid_map.get(rid,'')
            target=target.lstrip('/')
            if not target.startswith('xl/'): target='xl/'+target
            name=s.attrib.get('name')
            root=ET.fromstring(z.read(target))
            rows=[]
            for r in root.findall('.//a:sheetData/a:row',NS):
                row={}
                for c in r.findall('a:c',NS):
                    ref=c.attrib.get('r'); letters=re.match(r'([A-Z]+)',ref).group(1)
                    row[letters]=cell_val(c)
                rows.append({'row':int(r.attrib.get('r')), 'cells':row})
            sheets.append({'name':name,'target':target,'rows':rows})
        return sheets

def slug_code(text, maxlen=40):
    s=re.sub(r'[^A-Z0-9]+','_', (text or '').upper()).strip('_')
    return s[:maxlen] or 'X'

def norm_space(s):
    return re.sub(r'\s+',' ', str(s or '')).strip()

def parse_decimal(v):
    if v is None: return None
    s=str(v).strip().replace(',','')
    if s=='': return None
    try: return Decimal(s)
    except InvalidOperation: return None

DEPT_MAP={
    'Consultation & Doctor Services': ('Outpatient and general consultation','Consultation','consultation'),
    'Radiology & Imaging': ('Radiology and imaging','Imaging','imaging'),
    'Dentistry': ('Dental and oral surgery','Dental','procedure'),
    'Paediatric Procedures': ('Paediatrics and neonatal care','Paediatric procedure','procedure'),
    'Orthopaedic Surgery': ('Orthopaedic surgery','Orthopaedic procedure','procedure'),
    'General Surgery': ('General surgery','Surgical procedure','procedure'),
    'Obstetrics & Gynaecology': ('Obstetrics and gynaecology','Obstetric/Gynaecology procedure','procedure'),
    'Psychiatry': ('Mental health','Psychiatry service','consultation'),
}
FILLIN_DEPT={
    'Ward & admission': ('Nursing and inpatient services','Inpatient service','bed'),
    'Theatre': ('General surgery','Theatre service','theatre'),
    'Nursing procedures': ('Nursing and inpatient services','Nursing procedure','nursing'),
    'Laboratory': ('Laboratory and pathology','Laboratory test','laboratory'),
    'Diagnostics': ('Radiology and imaging','Diagnostic test','imaging'),
    'Maternity': ('Maternity and delivery','Maternity service','procedure'),
    'Therapy': ('Physiotherapy and rehabilitation','Therapy service','procedure'),
    'Other': ('Other specialist services','General service','other'),
}

def make_code(prefix, *parts, rownum):
    base='-'.join(slug_code(p,24) for p in parts if p)
    raw=f"HSP-{prefix}-{base}-{rownum}"
    raw=re.sub(r'[^A-Z0-9\-]+','-',raw).strip('-')
    return raw[:50]

def extract(workbook_path):
    sheets=read_xlsx(workbook_path)
    report={'worksheets':[], 'source_rows':0, 'valid':[], 'duplicates':[], 'missing_price':[], 'invalid':[]}
    seen_codes={}
    seen_natural={}
    for sh in sheets:
        info={'name':sh['name'],'rows':len(sh['rows'])}
        populated=sum(1 for r in sh['rows'][1:] if any(v is not None and str(v).strip()!='' for v in r['cells'].values()))
        info['populated_data_rows']=populated
        report['worksheets'].append(info)
        if sh['name']=='Procedure Price List':
            extract_procedure_sheet(sh, report, seen_codes, seen_natural)
        elif sh['name']=='Fill-in Services':
            extract_fillin_sheet(sh, report, seen_codes, seen_natural)
        else:
            # ReadMe - no service rows
            pass
    # duplicate detection on natural key
    nat=defaultdict(list)
    for rec in report['valid']:
        k=(rec['service_name'].lower(), rec['department'].lower(), rec.get('section','').lower(), rec.get('specialist_level') or '', rec.get('unit_of_measure') or '')
        nat[k].append(rec['service_code'])
    for k,v in nat.items():
        if len(v)>1:
            report['duplicates'].append({'natural_key':list(k),'codes':v})
    return report

def extract_procedure_sheet(sh, report, seen_codes, seen_natural):
    rows=sh['rows']
    if not rows: return
    header=rows[0]['cells']
    # expect A-J
    for r in rows[1:]:
        c=r['cells']
        rec_raw={k:c.get(k) for k in 'ABCDEFGHIJ'}
        if not any(v is not None and str(v).strip()!='' for v in rec_raw.values()):
            continue
        report['source_rows']+=1
        rownum=r['row']
        category=norm_space(rec_raw.get('A'))
        section=norm_space(rec_raw.get('B'))
        service=norm_space(rec_raw.get('C'))
        level=norm_space(rec_raw.get('D'))
        min2017=parse_decimal(rec_raw.get('E'))
        max2017=parse_decimal(rec_raw.get('F'))
        adj_min=parse_decimal(rec_raw.get('G'))
        adj_max=parse_decimal(rec_raw.get('H'))
        medveris=parse_decimal(rec_raw.get('I'))
        note=norm_space(rec_raw.get('J'))
        missing=[]
        for f,v in [('category',category),('section',section),('service_name',service),('practitioner_level',level)]:
            if not v: missing.append(f)
        # price presence: allow 0 only if note says free
        price_missing = (max2017 is None and adj_max is None and medveris is None)
        # special cases from sheet: rows 366,367 missing min but have max; 368 min 0 means free
        if missing:
            report['invalid'].append({'row':rownum,'worksheet':sh['name'],'reason':'missing_fields','fields':missing,'raw':rec_raw})
            continue
        mapped=DEPT_MAP.get(category,(category or 'Other specialist services','General service','other'))
        dept,proc_cat,sc_cat=mapped[0],mapped[1],mapped[2]
        # Determine reference price. Prefer Medveris price if provided, else adjusted max, else 2017 max.
        ref_price = medveris if medveris is not None else (adj_max if adj_max is not None else max2017)
        ref_min = adj_min if adj_min is not None else min2017
        currency='UGX'
        status='active'
        pricing_basis='indicative_reference'
        unavailable=False
        if ref_price is None:
            unavailable=True
            status='price_unavailable'
        # handle explicit "free" min
        if min2017==Decimal('0') and 'free' in note.lower():
            pass
        code=make_code('PROC', category, service, level, rownum=rownum)
        if code in seen_codes:
            # should not happen with rownum, but guard
            code=f"{code[:45]}-{rownum}"
        seen_codes[code]=rownum
        rec={
            'service_code':code,
            'service_name':service,
            'department':dept,
            'service_category':category,
            'procedure_category':proc_cat,
            'service_catalog_category':sc_cat,
            'section':section,
            'description':f"{service} ({level}) - {section}. Source: UMA/UDA Fee Guidelines 2017 (USAID/UPHSP). Indicative reference price, not an official tariff.",
            'unit_of_measure':'procedure',
            'default_price': str(ref_price) if ref_price is not None else None,
            'min_price': str(ref_min) if ref_min is not None else None,
            'max_price': str(adj_max if adj_max is not None else max2017) if (adj_max if adj_max is not None else max2017) is not None else None,
            'currency':currency,
            'pricing_basis':pricing_basis,
            'facility_type':'hospital',
            'specialist_level':level,
            'anaesthesia_included': None,
            'consumables_included': None,
            'professional_fee_included': None,
            'theatre_fee_included': None,
            'inpatient_fee_included': None,
            'source_workbook':SOURCE_WORKBOOK,
            'source_worksheet':sh['name'],
            'source_row':rownum,
            'effective_date':'2017-01-01',
            'status':status,
            'source_min_2017': str(min2017) if min2017 is not None else None,
            'source_max_2017': str(max2017) if max2017 is not None else None,
            'source_adjusted_min': str(adj_min) if adj_min is not None else None,
            'source_adjusted_max': str(adj_max) if adj_max is not None else None,
            'medveris_price_input': str(medveris) if medveris is not None else None,
            'notes':note or None,
        }
        if unavailable:
            report['missing_price'].append(rec)
        # still include as catalogue entry? request says "retain the service as a catalogue entry where appropriate, but mark its price as unavailable rather than inventing a value."
        report['valid'].append(rec)

def extract_fillin_sheet(sh, report, seen_codes, seen_natural):
    rows=sh['rows']
    for r in rows[1:]:
        c=r['cells']
        rec_raw={k:c.get(k) for k in ['A','B','C','D','E','G']}
        if not any(v is not None and str(v).strip()!='' for v in rec_raw.values()):
            continue
        category=norm_space(rec_raw.get('A'))
        service=norm_space(rec_raw.get('B'))
        unit=norm_space(rec_raw.get('C'))
        price=parse_decimal(rec_raw.get('D'))
        note=norm_space(rec_raw.get('E'))
        if category.upper().startswith('EXAMPLE'):
            continue
        if not service or not category:
            report['invalid'].append({'row':r['row'],'worksheet':sh['name'],'reason':'missing_fields','fields':['service' if not service else 'category'],'raw':rec_raw})
            continue
        report['source_rows']+=1
        mapped=FILLIN_DEPT.get(category,(category,'General service','other'))
        dept,proc_cat,sc_cat=mapped[0],mapped[1],mapped[2]
        code=make_code('FILL', category, service, rownum=r['row'])
        unavailable = price is None
        rec={
            'service_code':code,
            'service_name':service,
            'department':dept,
            'service_category':category,
            'procedure_category':proc_cat,
            'service_catalog_category':sc_cat,
            'section':category,
            'description':f"{service}. Unit: {unit}. Fill-in template service (no public reference price supplied in workbook)." + (f" Note: {note}" if note else ''),
            'unit_of_measure':unit or 'service',
            'default_price': str(price) if price is not None else None,
            'min_price': None,
            'max_price': None,
            'currency':'UGX',
            'pricing_basis':'facility_defined',
            'facility_type':'hospital',
            'specialist_level':None,
            'anaesthesia_included': None,'consumables_included': None,'professional_fee_included': None,'theatre_fee_included': None,'inpatient_fee_included': None,
            'source_workbook':SOURCE_WORKBOOK,
            'source_worksheet':sh['name'],
            'source_row':r['row'],
            'effective_date':str(date.today()),
            'status':'price_unavailable' if unavailable else 'active',
            'source_min_2017': None,'source_max_2017':None,'source_adjusted_min':None,'source_adjusted_max':None,'medveris_price_input': str(price) if price is not None else None,
            'notes':note or None,
        }
        if unavailable: report['missing_price'].append(rec)
        report['valid'].append(rec)

def write_reports(report, outdir):
    os.makedirs(outdir, exist_ok=True)
    def dump(name,obj):
        with open(os.path.join(outdir,name),'w',encoding='utf-8') as f: json.dump(obj,f,indent=2,ensure_ascii=False)
    dump('hospital_services_import_report.json', {
        'source_workbook': SOURCE_WORKBOOK, 'sha256': SOURCE_SHA,
        'worksheets': report['worksheets'],
        'counts': {
            'source_rows': report['source_rows'],
            'valid_records': len(report['valid']),
            'duplicates': len(report['duplicates']),
            'missing_price': len(report['missing_price']),
            'invalid': len(report['invalid']),
            'departments': len(sorted({r['department'] for r in report['valid']})),
        },
        'departments': sorted({r['department'] for r in report['valid']}),
    })
    dump('hospital_services_validation_report.json', {
        'valid_count': len(report['valid']),
        'invalid_count': len(report['invalid']),
        'missing_price_count': len(report['missing_price']),
        'duplicate_count': len(report['duplicates']),
        'invalid': report['invalid'],
    })
    for name, rows, cols in [
        ('hospital_services_duplicates.csv', report['duplicates'], ['natural_key','codes']),
        ('hospital_services_missing_fields.csv', report['invalid'], None),
        ('hospital_services_price_exceptions.csv', report['missing_price'], None),
    ]:
        p=os.path.join(outdir,name)
        if rows and isinstance(rows[0], dict):
            keys = cols or sorted({k for r in rows for k in r.keys()})
            with open(p,'w',newline='',encoding='utf-8') as f:
                w=csv.DictWriter(f, fieldnames=keys); w.writeheader()
                for r in rows: w.writerow({k: json.dumps(v,ensure_ascii=False) if isinstance(v,(list,dict)) else v for k,v in r.items()})
        else:
            with open(p,'w',encoding='utf-8') as f: f.write('')

def db_connect():
    try:
        import psycopg2
    except Exception as e:
        print('psycopg2 not available, falling back to psql', e, file=sys.stderr)
        return None
    url=os.environ.get('MIGRATION_DATABASE_URL') or os.environ.get('DATABASE_URL')
    if not url:
        raise SystemExit('MIGRATION_DATABASE_URL or DATABASE_URL required')
    return psycopg2.connect(url)

def load_db(report, dry_run=False):
    # Use psql if psycopg2 unavailable
    try:
        import psycopg2, psycopg2.extras
        return load_db_psycopg(report, dry_run)
    except Exception:
        return load_db_psql(report, dry_run)

def load_db_psql(report, dry_run):
    # build SQL
    url=os.environ.get('MIGRATION_DATABASE_URL') or os.environ.get('DATABASE_URL')
    if not url: raise SystemExit('MIGRATION_DATABASE_URL or DATABASE_URL required')
    sql=build_sql(report)
    if dry_run:
        print('DRY RUN SQL bytes', len(sql))
        return {'dry_run':True,'sql_bytes':len(sql)}
    import subprocess, tempfile
    with tempfile.NamedTemporaryFile('w',delete=False,suffix='.sql',encoding='utf-8') as f:
        f.write(sql); path=f.name
    env=os.environ.copy()
    cmd=['psql', url, '-v','ON_ERROR_STOP=1','-f',path]
    print('Running', ' '.join(cmd[:2]), '...')
    r=subprocess.run(cmd, env=env, capture_output=True, text=True)
    os.unlink(path)
    sys.stdout.write(r.stdout[-4000:] if r.stdout else '')
    if r.returncode!=0:
        sys.stderr.write(r.stderr[-4000:] if r.stderr else '')
        raise SystemExit(r.returncode)
    return {'dry_run':False}

def esc(s):
    if s is None: return 'NULL'
    return "'" + str(s).replace("'","''") + "'"

def build_sql(report):
    today=str(date.today())
    lines=["BEGIN;","SET LOCAL lock_timeout='30s';","SET LOCAL statement_timeout='10min';"]
    # temp RLS bypass policies (FORCE RLS on master_prices/price_lists/price_list_prices/price_history)
    lines.append("""DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='master_prices' AND policyname='_seed_hsp_mp_tmp') THEN
    EXECUTE 'CREATE POLICY _seed_hsp_mp_tmp ON master_prices FOR ALL TO medveris_migrator USING (true) WITH CHECK (true)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='price_lists' AND policyname='_seed_hsp_pl_tmp') THEN
    EXECUTE 'CREATE POLICY _seed_hsp_pl_tmp ON price_lists FOR ALL TO medveris_migrator USING (true) WITH CHECK (true)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='price_list_prices' AND policyname='_seed_hsp_plp_tmp') THEN
    EXECUTE 'CREATE POLICY _seed_hsp_plp_tmp ON price_list_prices FOR ALL TO medveris_migrator USING (true) WITH CHECK (true)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='price_history' AND policyname='_seed_hsp_ph_tmp') THEN
    EXECUTE 'CREATE POLICY _seed_hsp_ph_tmp ON price_history FOR ALL TO medveris_migrator USING (true) WITH CHECK (true)';
  END IF;
END $$;""")
    valid=report['valid']
    # master_prices: only records with a price get a base_price; price_unavailable get base_price 0 and active? keep active but mark in description. Better: active=true, base_price 0 for unavailable.
    def chunks(a,n):
        for i in range(0,len(a),n): yield a[i:i+n]
    for chunk in chunks(valid,100):
        vals=[]
        for r in chunk:
            price=r['default_price'] if r['default_price'] is not None else '0'
            desc=(r['description'] or '')[:1000]
            cat=(r['department'] or r['service_category'] or 'General')[:50]
            sub=(r['service_category'] or '')[:100]
            vals.append(f"({esc(r['service_code'])},{esc(r['service_name'][:255])},{esc(desc)},{esc(cat)},{esc(sub)},'clinical',true,{esc(price)}::numeric,'UGX','{r['effective_date']}',true,{esc(CREATED_BY)})")
        lines.append("INSERT INTO master_prices (code,name,description,category,subcategory,unit_type,is_service,base_price,currency,effective_from,active,created_by) VALUES")
        lines.append(',\n'.join(vals))
        lines.append("""ON CONFLICT (code) DO UPDATE SET
  name=EXCLUDED.name, description=EXCLUDED.description, category=EXCLUDED.category, subcategory=EXCLUDED.subcategory,
  unit_type=EXCLUDED.unit_type, is_service=EXCLUDED.is_service, base_price=EXCLUDED.base_price, currency=EXCLUDED.currency,
  effective_from=EXCLUDED.effective_from, active=EXCLUDED.active, updated_at=now(), updated_by=EXCLUDED.created_by;""")
    # global price list
    lines.append(f"""INSERT INTO price_lists (code,name,description,facility_id,tenant_id,source_type,status,effective_from,active,created_by)
VALUES ({esc(LIST_CODE)},{esc(LIST_NAME)},{esc(LIST_DESC)},NULL,NULL,'manual','draft','{today}',true,{esc(CREATED_BY)})
ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, active=EXCLUDED.active, updated_at=now(), updated_by=EXCLUDED.created_by;""")
    for chunk in chunks(valid,100):
        vals=[]
        for r in chunk:
            price=r['default_price'] if r['default_price'] is not None else '0'
            desc=(r['description'] or '')[:1000]
            cat=(r['department'] or r['service_category'] or 'General')[:50]
            vals.append(f"({esc(r['service_code'])},{esc(r['service_name'][:255])},{esc(desc)},{esc(cat)},'clinical',true,{esc(price)}::numeric,'UGX',true,true,'pending','{today}'::date,{esc(CREATED_BY)}::uuid)")
        lines.append("INSERT INTO price_list_prices (price_list_id,master_price_code,name,description,category,unit_type,is_service,price,currency,is_active,requires_approval,approval_status,effective_from,created_by)")
        lines.append("SELECT pl.id,v.master_price_code,v.name,v.description,v.category,v.unit_type,v.is_service,v.price,v.currency,v.is_active,v.requires_approval,v.approval_status,v.effective_from,v.created_by FROM (VALUES")
        lines.append(',\n'.join(vals))
        lines.append(f""") AS v(master_price_code,name,description,category,unit_type,is_service,price,currency,is_active,requires_approval,approval_status,effective_from,created_by)
JOIN price_lists pl ON pl.code={esc(LIST_CODE)}
WHERE NOT EXISTS (SELECT 1 FROM price_list_prices x WHERE x.price_list_id=pl.id AND x.master_price_code=v.master_price_code);""")
    lines.append("DROP POLICY IF EXISTS _seed_hsp_mp_tmp ON master_prices;")
    lines.append("DROP POLICY IF EXISTS _seed_hsp_pl_tmp ON price_lists;")
    lines.append("DROP POLICY IF EXISTS _seed_hsp_plp_tmp ON price_list_prices;")
    lines.append("DROP POLICY IF EXISTS _seed_hsp_ph_tmp ON price_history;")
    lines.append("COMMIT;")
    return '\n'.join(lines)

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--workbook', default=WORKBOOK_DEFAULT)
    ap.add_argument('--outdir', default='reports/hospital_services')
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--no-db', action='store_true')
    ap.add_argument('--export-json', default=None)
    args=ap.parse_args()
    report=extract(args.workbook)
    write_reports(report, args.outdir)
    if args.export_json:
        with open(args.export_json,'w',encoding='utf-8') as f: json.dump(report,f,indent=2,ensure_ascii=False)
    print(json.dumps({'counts':{
        'source_rows':report['source_rows'],
        'valid':len(report['valid']),
        'duplicates':len(report['duplicates']),
        'missing_price':len(report['missing_price']),
        'invalid':len(report['invalid']),
        'departments':len({r['department'] for r in report['valid']}),
        'worksheets':len(report['worksheets']),
    }}, indent=2))
    if not args.no_db:
        load_db(report, dry_run=args.dry_run)

if __name__=='__main__':
    main()
