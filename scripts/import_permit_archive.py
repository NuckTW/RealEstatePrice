"""
匯入台南建照舊檔（data/tainan_permit_archive.csv，由 build_permit_archive.py 產生）

寫入：
  companies                  起造法人、承造人（名稱以 company_key 對到既有公司就沿用，避免「臺／台」拆成兩家）
  permit_archive             每張建照一列（含 batch_key：同起造人＋承造人＋行政區、發照日相隔 30 天內視為同一批）
  permit_archive_companies   建照 ↔ 公司 ↔ 角色（整批重建）
  project_companies          預售建案的承造人（role=contractor, source=tainan_permit_archive；以 project_permits 建照號對上）

前置：supabase/migrations/20261208_contractors_brands.sql
執行方式：
  python3 scripts/import_permit_archive.py            # 寫入資料庫
  python3 scripts/import_permit_archive.py --dry-run  # 只算統計、不寫入
舊檔是一次性的歷史資料，不需要排程；備查爬蟲新增建案後想補對承造人，再跑一次即可（可重複執行）。
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
from collections import defaultdict
from datetime import date

from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(__file__))
from builder_utils import company_key  # noqa: E402

load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env.local'))
supabase = create_client(os.environ['NEXT_PUBLIC_SUPABASE_URL'], os.environ['SUPABASE_SERVICE_ROLE_KEY'])

CSV_PATH = os.path.join(os.path.dirname(__file__), '..', 'data', 'tainan_permit_archive.csv')
ARCHIVE_CAPTURED = '2025-02-28'   # 網頁時光機最後收錄日（project_companies.verified_on）
BATCH_GAP_DAYS = 30


def chunks(xs: list, n: int = 1000):
    for i in range(0, len(xs), n):
        yield xs[i:i + n]


def fetch_all(table: str, cols: str) -> list[dict]:
    out, start = [], 0
    while True:
        rows = supabase.table(table).select(cols).range(start, start + 999).execute().data or []
        out += rows
        if len(rows) < 1000:
            return out
        start += 1000


def load_csv() -> list[dict]:
    rows = []
    with open(CSV_PATH, encoding='utf-8') as f:
        for r in csv.DictReader(f):
            r['builders'] = [x for x in r['builders'].split('|') if x]
            r['contractors'] = [x for x in r['contractors'].split('|') if x]
            r['builder_individual'] = r['builder_individual'] == '1'
            r['contractor_self'] = r['contractor_self'] == '1'
            rows.append(r)
    return rows


def assign_batches(rows: list[dict]) -> None:
    """
    透天常「一戶一照」：同一批發照的 30 張建照其實是 1 個案子。
    同（起造法人、承造人、行政區）依發照日排序，與前一張相隔 ≤ 30 天就併入同一批；
    batch_key ＝ 該批第一張建照號。沒有起造法人（自然人自建）的建照各自一批。
    """
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for r in rows:
        if r['builders'] and r['issued_on']:
            groups[(tuple(sorted(r['builders'])), tuple(sorted(r['contractors'])), r['district'])].append(r)
        else:
            r['batch_key'] = r['permit_no']
    for members in groups.values():
        members.sort(key=lambda r: (r['issued_on'], r['permit_no']))
        key, prev = None, None
        for r in members:
            d = date.fromisoformat(r['issued_on'])
            if prev is None or (d - prev).days > BATCH_GAP_DAYS:
                key = r['permit_no']
            r['batch_key'] = key
            prev = d


def resolve_names(rows: list[dict]) -> dict[str, str]:
    """CSV 名稱 → 資料庫公司名稱（company_key 相同就用既有名稱）"""
    existing = {}
    for c in fetch_all('companies', 'name,name_key'):
        existing.setdefault(c['name_key'], c['name'])
    names = sorted({n for r in rows for n in r['builders'] + r['contractors']})
    out = {}
    for n in names:
        k = company_key(n)
        out[n] = existing.setdefault(k, n)   # 新公司：第一個出現的寫法當正式名稱
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true', help='只算統計、不寫入資料庫')
    args = ap.parse_args()

    rows = load_csv()
    assign_batches(rows)
    canon = resolve_names(rows)
    for r in rows:
        r['builders'] = list(dict.fromkeys(canon[n] for n in r['builders']))
        r['contractors'] = list(dict.fromkeys(canon[n] for n in r['contractors']))
    by_permit = {r['permit_no']: r for r in rows}
    n_batches = len({r['batch_key'] for r in rows})
    print(f'舊檔 {len(rows)} 張建照，{n_batches} 批；公司 {len(set(canon.values()))} 家')

    # 預售建案 ↔ 承造人（建照號對上）
    pp = fetch_all('project_permits', 'project_name,permit_no')
    contractor_links: dict[tuple[str, str], list[str]] = defaultdict(list)
    for p in pp:
        r = by_permit.get(p['permit_no']) or by_permit.get(p['permit_no'][:9])   # '110-01030-01' 退回主號
        if not r:
            continue
        for c in r['contractors']:
            contractor_links[(p['project_name'], c)].append(p['permit_no'])
    n_proj = len({k[0] for k in contractor_links})
    print(f'預售建案承造人：{n_proj} 案、{len(contractor_links)} 筆關聯')

    if args.dry_run:
        print('（--dry-run：不寫入）')
        return

    # 1. 公司主檔
    new_names = sorted(set(canon.values()))
    for batch in chunks([{'name': n, 'name_key': company_key(n)} for n in new_names]):
        supabase.table('companies').upsert(batch, on_conflict='name', ignore_duplicates=True).execute()
    ids = {c['name']: c['id'] for c in fetch_all('companies', 'id,name')}

    # 2. 建照
    records = [{
        'permit_no':          r['permit_no'],
        'district':           r['district'] or None,
        'issued_on':          r['issued_on'] or None,
        'started_on':         r['started_on'] or None,
        'builder_individual': r['builder_individual'],
        'contractor_self':    r['contractor_self'],
        'batch_key':          r['batch_key'],
    } for r in rows]
    for batch in chunks(records):
        supabase.table('permit_archive').upsert(batch, on_conflict='permit_no').execute()
    print(f'  permit_archive：{len(records)} 張')

    # 3. 建照 ↔ 公司（整批重建）
    supabase.table('permit_archive_companies').delete().neq('permit_no', '').execute()
    links = {(r['permit_no'], ids[c], role)
             for r in rows
             for role, names in (('builder', r['builders']), ('contractor', r['contractors']))
             for c in names}
    for batch in chunks([{'permit_no': p, 'company_id': cid, 'role': role} for p, cid, role in sorted(links)]):
        supabase.table('permit_archive_companies').insert(batch).execute()
    print(f'  permit_archive_companies：{len(links)} 筆')

    # 4. 預售建案承造人（只動本來源的關聯；其他來源若已有同一家承造人就不重複）
    supabase.table('project_companies').delete().eq('source', 'tainan_permit_archive').execute()
    others = {(x['project_name'], x['company_id']) for x in fetch_all('project_companies', 'project_name,company_id,role')
              if x['role'] == 'contractor'}
    pc_rows = []
    for (project, c), permits in sorted(contractor_links.items()):
        if (project, ids[c]) in others:
            continue
        shown = '、'.join(sorted(set(permits))[:3]) + (f' 等 {len(set(permits))} 張' if len(set(permits)) > 3 else '')
        pc_rows.append({
            'project_name': project, 'company_id': ids[c], 'role': 'contractor', 'source': 'tainan_permit_archive',
            'source_note': f'臺南市工務局施工建案明細表（網頁時光機保存）建照 {shown}'[:300],
            'verified_on': ARCHIVE_CAPTURED,
        })
    for batch in chunks(pc_rows):
        supabase.table('project_companies').insert(batch).execute()
    print(f'  project_companies（承造人）：{len(pc_rows)} 筆')
    print('✅ 完成（接著跑 enrich_companies_tax.py、build_brands.py）')


if __name__ == '__main__':
    main()
