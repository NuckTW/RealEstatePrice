"""
品牌歸併：同一建商常以多家公司名義起造（例：鄉景建設、鄉樺建設），依官方稅籍資料自動歸成一個品牌

規則（只處理「起造人」角色的公司，排除銀行、信託、建經、政府、學校等起造單位）：
  0. 名稱要像建商（建設、開發、建築、營造、地產、投資、實業…），工廠起造人不歸併
  1. 稅籍「營業地址」同一門牌（不分樓層），且全國在該門牌登記的營業人 ≤ MAX_DENSITY 家
     （商務中心、記帳士事務所、借址登記的地址常有幾十家，一律不參與歸併）
  2. 且公司名稱首字相同（第二訊號；只有同地址沒有第二訊號的，網頁只顯示「同址登記」弱連結）
  符合的兩兩相連，連通的一群＝一個品牌；品牌名稱取旗下案量最多那家公司去掉「(股份)有限公司」。
  company_brands.status：auto（本腳本產生）／confirmed（人工確認）／rejected（人工排除）。
  人工處理過（confirmed、rejected、method=manual）的公司本腳本不動。

前置：20261208_contractors_brands.sql、import_permit_archive.py、enrich_companies_tax.py（要有 tax_address）
執行方式：
  python3 scripts/build_brands.py             # 寫入
  python3 scripts/build_brands.py --dry-run   # 只列出歸併結果
  python3 scripts/build_brands.py --dry-run --fia BGMOPEN1.zip  # 資料庫還沒有營業地址時，用本機稅籍檔試算
"""

from __future__ import annotations

import argparse
import csv
import io
import os
import re
import sys
import unicodedata
import zipfile
from collections import Counter, defaultdict

from dotenv import load_dotenv
from supabase import create_client

load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env.local'))
supabase = create_client(os.environ['NEXT_PUBLIC_SUPABASE_URL'], os.environ['SUPABASE_SERVICE_ROLE_KEY'])

MAX_DENSITY = 6
NOT_DEVELOPER = re.compile(r'銀行|信託|建築經理|政府|公所|學校|大學|農會|漁會|寺|宮|廟|教會|醫院|基金會|協會|合作社')
# 只歸併「名稱像建商」的公司：工廠起造人（化工、食品、能源…）雖然也同集團，但不是建案品牌
DEVELOPER = re.compile(r'建設|開發|建築|營造|地產|建業|不動產|置業|投資|實業|興業|建經')
SUFFIX = re.compile(r'(?:股份)?有限公司$|公司$')
CSV_PATH = os.path.join(os.path.dirname(__file__), '..', 'data', 'tainan_permit_archive.csv')


def q(sql: str) -> list[dict]:
    return supabase.rpc('execute_query', {'query_text': ' '.join(sql.split())}).execute().data or []


def fetch_all(table: str, cols: str) -> list[dict]:
    out, start = [], 0
    while True:
        rows = supabase.table(table).select(cols).range(start, start + 999).execute().data or []
        out += rows
        if len(rows) < 1000:
            return out
        start += 1000


def norm_address(s: str) -> str:
    """
    營業地址 → 門牌層級比對鍵（enrich_companies_tax.py 與 build_brands.py 共用同一規則）
    NFKC、去空白、台→臺、去郵遞區號、去「○○里」「○鄰」、截到「號」（同一棟不同樓層視為同址）
    """
    a = re.sub(r'\s+', '', unicodedata.normalize('NFKC', s or '')).replace('台', '臺')
    a = re.sub(r'^\d{3,6}', '', a)
    a = re.sub(r'(?<=[區鄉鎮市])[^區鄉鎮市路街道巷弄號\d]{1,4}里', '', a)
    a = re.sub(r'\d+鄰', '', a)
    m = re.match(r'^(.*?\d+(?:之\d+)?號)', a)
    return m.group(1) if m else a


def load_companies(fia: str | None) -> list[dict]:
    """companies + 案量（預售建案數＋舊檔批數）+ 是否當過起造人"""
    try:
        comps = fetch_all('companies', 'id,name,tax_address,tax_address_density')
    except Exception:  # noqa: BLE001  migration 未執行：沒有地址欄位
        comps = fetch_all('companies', 'id,name')
    by_id = {c['id']: c for c in comps}
    weight: Counter = Counter()
    builders: set[int] = set()
    for r in q("SELECT company_id, count(DISTINCT project_name) n FROM project_companies WHERE role = 'builder' GROUP BY company_id"):
        weight[r['company_id']] += r['n']
        builders.add(r['company_id'])
    try:
        rows = q("""SELECT pac.company_id, count(DISTINCT pa.batch_key) n FROM permit_archive_companies pac
                    JOIN permit_archive pa ON pa.permit_no = pac.permit_no WHERE pac.role = 'builder' GROUP BY pac.company_id""")
        for r in rows:
            weight[r['company_id']] += r['n']
            builders.add(r['company_id'])
    except Exception:  # noqa: BLE001  舊檔還沒匯入：直接讀 CSV
        name_id = {c['name']: c['id'] for c in comps}
        with open(CSV_PATH, encoding='utf-8') as f:
            for r in csv.DictReader(f):
                for n in filter(None, r['builders'].split('|')):
                    if n in name_id:
                        weight[name_id[n]] += 1
                        builders.add(name_id[n])
    if fia:   # 試算：本機稅籍檔補地址與同址家數
        want = {unicodedata.normalize('NFKC', c['name']).replace(' ', ''): c['id'] for c in comps}
        density: Counter = Counter()
        addr_of: dict[int, str] = {}
        with zipfile.ZipFile(fia) as z, z.open(z.namelist()[0]) as fh:
            for row in csv.DictReader(io.TextIOWrapper(fh, encoding='utf-8-sig', errors='replace')):
                a = norm_address(row.get('營業地址', ''))
                if a:
                    density[a] += 1
                cid = want.get(unicodedata.normalize('NFKC', row.get('營業人名稱', '')).replace(' ', ''))
                if cid and not row.get('總機構統一編號') and a:
                    addr_of[cid] = a
        for cid, a in addr_of.items():
            by_id[cid]['tax_address'] = a
            by_id[cid]['tax_address_density'] = density[a]
    for c in comps:
        c['weight'] = weight.get(c['id'], 0)
        c['is_builder'] = c['id'] in builders
    return comps


def build_groups(comps: list[dict], locked: set[int]) -> list[list[dict]]:
    """回傳歸併後的品牌（每群 ≥ 2 家）"""
    by_addr: dict[str, list[dict]] = defaultdict(list)
    for c in comps:
        a, d = c.get('tax_address'), c.get('tax_address_density')
        if (c['is_builder'] and a and d and 2 <= d <= MAX_DENSITY
                and c['id'] not in locked and DEVELOPER.search(c['name']) and not NOT_DEVELOPER.search(c['name'])):
            by_addr[a].append(c)

    parent: dict[int, int] = {}

    def find(x: int) -> int:
        while parent.setdefault(x, x) != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for members in by_addr.values():
        for i, a in enumerate(members):
            for b in members[i + 1:]:
                if a['name'][:1] == b['name'][:1]:      # 第二訊號：名稱首字相同
                    parent[find(a['id'])] = find(b['id'])
    groups: dict[int, list[dict]] = defaultdict(list)
    by_id = {c['id']: c for c in comps}
    for cid in list(parent):
        groups[find(cid)].append(by_id[cid])
    return [sorted(g, key=lambda c: (-c['weight'], c['name'])) for g in groups.values() if len(g) >= 2]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--fia', help='本機稅籍檔（資料庫還沒有營業地址時試算用）')
    args = ap.parse_args()

    comps = load_companies(args.fia)
    try:
        existing = fetch_all('company_brands', 'company_id,method,status')
    except Exception:  # noqa: BLE001
        existing = []
        if not args.dry_run:
            sys.exit('❌ 沒有 company_brands 表：請先執行 20261208_contractors_brands.sql')
    locked = {r['company_id'] for r in existing if r['status'] != 'auto' or r['method'] == 'manual'}
    groups = build_groups(comps, locked)

    used: set[str] = set()
    plan = []
    for g in groups:
        name = SUFFIX.sub('', g[0]['name']) or g[0]['name']
        while name in used:
            name += '＊'
        used.add(name)
        plan.append((name, g))
    n_comp = sum(len(g) for _, g in plan)
    print(f'起造人公司 {sum(c["is_builder"] for c in comps)} 家；歸併出 {len(plan)} 個品牌、涵蓋 {n_comp} 家')
    for name, g in sorted(plan, key=lambda x: -sum(c['weight'] for c in x[1]))[:40]:
        print(f'  {name}：' + '、'.join(f"{c['name']}({c['weight']})" for c in g))

    if args.dry_run:
        print('（--dry-run：不寫入）')
        return

    supabase.table('company_brands').delete().eq('status', 'auto').eq('method', 'address_name').execute()
    if plan:
        supabase.table('brands').upsert([{'name': n} for n, _ in plan], on_conflict='name', ignore_duplicates=True).execute()
    brand_id = {b['name']: b['id'] for b in fetch_all('brands', 'id,name')}
    rows = [{
        'company_id': c['id'], 'brand_id': brand_id[name], 'method': 'address_name', 'status': 'auto',
        'evidence': f"稅籍同營業地址（該址 {c['tax_address_density']} 家營業人）且名稱首字相同",
    } for name, g in plan for c in g]
    for i in range(0, len(rows), 500):
        supabase.table('company_brands').insert(rows[i:i + 500]).execute()
    # 沒有成員的品牌刪掉
    alive = {r['brand_id'] for r in fetch_all('company_brands', 'brand_id')}
    stale = [b for n, b in brand_id.items() if b not in alive]
    for b in stale:
        supabase.table('brands').delete().eq('id', b).execute()
    print(f'✅ 寫入 {len(rows)} 筆品牌歸屬，刪除空品牌 {len(stale)} 個')


if __name__ == '__main__':
    main()
