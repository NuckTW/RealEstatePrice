"""
預售屋備查建案下載腳本
下載台南市全部備查建案，寫入 presale_projects，並整理出建設公司（起造人）關聯：
  presale_projects   建案（含建照日期、第1次登記日期、地號等）；起造人只存法人名稱
  companies          公司主檔（正規化法人名稱）
  project_companies  建案 ↔ 公司（role='builder'，source='moi_buildcase'）
  project_permits    建案 ↔ 建造執照號
  project_name_map   交易表建案名寫法 → 備查建案名

資料來源：
  https://plvr.land.moi.gov.tw/Download?fileName=d_lvr_buildcase.csv&PayType=saleremark
  （備查制度 2021-07 起；平台只給目前清單，舊建案不在 CSV 時保留 DB 既有資料、不刪除）

前置：supabase/migrations/20261207_builder_companies.sql
執行方式：python3 scripts/fetch_buildcase.py（月度排程由 fetch_latest.py 第 4 步呼叫）
"""

from __future__ import annotations

import csv
import io
import os
import sys
from datetime import date

from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(__file__))
from gov_http import gov_session  # noqa: E402  政府網站憑證缺 SKI，Python 3.13 需放寬 strict 驗證
from builder_utils import (  # noqa: E402
    HEADER, company_key, norm_project_name, parse_builder, parse_buildcase_row, parse_permits, roc_to_date,
)

load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env.local'))
SUPABASE_URL = os.environ['NEXT_PUBLIC_SUPABASE_URL']
SUPABASE_KEY = os.environ['SUPABASE_SERVICE_ROLE_KEY']
supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

BUILDCASE_URL = (
    'https://plvr.land.moi.gov.tw/Download'
    '?fileName=d_lvr_buildcase.csv&PayType=saleremark'
)
BATCH_SIZE = 200


def download_buildcase() -> list[dict] | None:
    """下載備查 CSV → 每列 dict（欄位內逗號錯位、欄位內換行都在這裡修正）"""
    session = gov_session('Mozilla/5.0', Referer='https://plvr.land.moi.gov.tw/DownloadOpenData')
    session.get('https://plvr.land.moi.gov.tw/DownloadOpenData', timeout=10)
    try:
        resp = session.get(BUILDCASE_URL, timeout=60)
    except Exception as e:
        print(f'  下載例外：{e}')
        return None
    if resp.status_code != 200 or len(resp.content) < 500:
        print(f'  下載失敗：HTTP {resp.status_code}')
        return None

    raw = resp.content.decode('utf-8-sig', errors='replace')
    rows = list(csv.reader(io.StringIO(raw)))
    rows = [r for r in rows[1:] if r and r[0] != 'TOWN']   # 去掉中文表頭與英文說明列

    # 欄位內含換行會把一列拆成兩列（各不足 15 欄）→ 接回去
    merged: list[list[str]] = []
    pending: list[str] | None = None
    for r in rows:
        if pending is not None:
            r = pending[:-1] + [pending[-1] + r[0]] + r[1:]
            pending = None
        if len(r) < len(HEADER):
            pending = r
            continue
        merged.append(r)

    out = [x for x in (parse_buildcase_row(r) for r in merged) if x and x['建案名稱']]
    print(f'  CSV {len(rows)} 列 → 解析 {len(out)} 案')
    return out


def iso(d: date | None) -> str | None:
    return d.isoformat() if d else None


def fetch_all(table: str, columns: str) -> list[dict]:
    """PostgREST 單次最多 1000 筆 → 分頁讀完"""
    out, start = [], 0
    while True:
        rows = supabase.table(table).select(columns).range(start, start + 999).execute().data or []
        out += rows
        if len(rows) < 1000:
            return out
        start += 1000


def chunks(items: list, n: int = BATCH_SIZE):
    for i in range(0, len(items), n):
        yield items[i:i + n]


def upsert_projects(cases: list[dict]) -> list[dict]:
    """寫入 presale_projects；回傳每案 {project_name, companies, permits}，供後續建關聯"""
    records, links = [], []
    for c in cases:
        name = c['建案名稱']
        companies, individual = parse_builder(c['起造人'])
        permit_date = roc_to_date(c['建照核發日期'])
        units = c['層棟戶數']
        records.append({
            'project_name':       name,
            'district':           c['鄉鎮市區'] or None,
            'total_units':        int(units) if units.isdigit() else None,
            'builder':            '、'.join(companies)[:200] or None,   # 只存法人名稱，不存代表人／自然人姓名
            'builder_individual': individual,
            'address':            c['坐落街道'][:200] or None,
            'declare_date':       c['申報備查日期'] or None,
            'use_zoning':         c['使用分區'][:100] or None,
            'main_use':           c['主要用途'][:200] or None,
            'main_material':      c['主要建材'][:100] or None,
            'selling_period':     c['銷售期間'][:500] or None,
            'land_lots':          c['坐落基地'][:300] or None,
            'permit_date':        iso(permit_date),
            'first_reg_date':     iso(roc_to_date(c['第1次登記日期'])),
            'source_no':          c['編號'][:40] or None,
        })
        links.append({
            'project_name': name,
            'companies':    companies,
            'permits':      [(p, c['建造執照'][:200]) for p in parse_permits(c['建造執照'], permit_date)],
        })

    # 同名建案只留最後一筆（主鍵是建案名）
    records = list({r['project_name']: r for r in records}.values())
    links = list({lk['project_name']: lk for lk in links}.values())
    for batch in chunks(records):
        supabase.table('presale_projects').upsert(batch, on_conflict='project_name').execute()
    print(f'  presale_projects：寫入 {len(records)} 案')
    return links


def clean_legacy_builders(csv_names: set[str]) -> list[dict]:
    """
    不在這次 CSV 的舊建案：builder 欄可能還是舊版的原始字串（含代表人姓名）→ 一併正規化
    回傳這些建案的關聯，讓公司頁也看得到
    """
    links = []
    for p in fetch_all('presale_projects', 'project_name,builder,builder_individual'):
        if p['project_name'] in csv_names or not p['builder']:
            continue
        companies, individual = parse_builder(p['builder'])
        cleaned = '、'.join(companies)[:200] or None
        if cleaned != p['builder'] or individual != p['builder_individual']:
            supabase.table('presale_projects').update(
                {'builder': cleaned, 'builder_individual': individual or p['builder_individual']}
            ).eq('project_name', p['project_name']).execute()
        links.append({'project_name': p['project_name'], 'companies': companies, 'permits': None})
    print(f'  舊建案（不在 CSV）：{len(links)} 案')
    return links


def sync_companies(links: list[dict]) -> None:
    """companies 主檔 + project_companies（只動 source='moi_buildcase' 的起造人關聯，人工補登的不碰）"""
    names = sorted({c for lk in links for c in lk['companies']})
    for batch in chunks([{'name': n, 'name_key': company_key(n)} for n in names]):
        supabase.table('companies').upsert(batch, on_conflict='name').execute()
    ids = {c['name']: c['id'] for c in fetch_all('companies', 'id,name')}

    projects = [lk['project_name'] for lk in links]
    for batch in chunks(projects, 100):
        (supabase.table('project_companies').delete()
            .in_('project_name', batch).eq('role', 'builder').eq('source', 'moi_buildcase').execute())
    rows = [{'project_name': lk['project_name'], 'company_id': ids[c], 'role': 'builder', 'source': 'moi_buildcase'}
            for lk in links for c in lk['companies']]
    for batch in chunks(rows):
        supabase.table('project_companies').insert(batch).execute()
    print(f'  companies：{len(names)} 家；起造人關聯 {len(rows)} 筆')


def sync_permits(links: list[dict]) -> None:
    with_permits = [lk for lk in links if lk['permits'] is not None]   # 舊建案沒有 CSV 原始欄位 → 不動
    for batch in chunks([lk['project_name'] for lk in with_permits], 100):
        supabase.table('project_permits').delete().in_('project_name', batch).execute()
    rows = [{'project_name': lk['project_name'], 'permit_no': p, 'permit_raw': raw}
            for lk in with_permits for p, raw in lk['permits']]
    for batch in chunks(rows):
        supabase.table('project_permits').insert(batch).execute()
    print(f'  project_permits：{len(rows)} 張建照')


def sync_name_map() -> None:
    """
    交易表的預售建案名 → 備查建案名
    1. 名稱完全相同（不限行政區，與既有 JOIN 口徑一致）
    2. 正規化後相同、且同行政區、且只有一個候選（有歧義就不配）
    """
    projects = fetch_all('presale_projects', 'project_name,district')
    exact = {p['project_name'] for p in projects}
    by_key: dict[tuple[str, str], list[str]] = {}
    for p in projects:
        by_key.setdefault((p['district'] or '', norm_project_name(p['project_name'])), []).append(p['project_name'])

    tx = supabase.rpc('execute_query', {'query_text': (
        "SELECT district, project_name FROM transactions "
        "WHERE is_presale = true AND project_name IS NOT NULL AND project_name <> '' "
        "GROUP BY district, project_name"
    )}).execute().data or []

    rows, seen = [], set()
    for t in tx:
        d, n = t['district'] or '', t['project_name']
        if (d, n) in seen:
            continue
        seen.add((d, n))
        if n in exact:
            rows.append({'district': d, 'tx_name': n, 'project_name': n, 'method': 'exact'})
            continue
        cands = by_key.get((d, norm_project_name(n)), [])
        if len(cands) == 1:
            rows.append({'district': d, 'tx_name': n, 'project_name': cands[0], 'method': 'normalized'})

    for batch in chunks(rows):
        supabase.table('project_name_map').upsert(batch, on_conflict='district,tx_name').execute()
    # 刪掉已不成立的對照（例：交易表建案名被 fix_project_names.py 統一後）
    keep = {(r['district'], r['tx_name']) for r in rows}
    stale = [r for r in fetch_all('project_name_map', 'district,tx_name') if (r['district'], r['tx_name']) not in keep]
    for r in stale:
        supabase.table('project_name_map').delete().eq('district', r['district']).eq('tx_name', r['tx_name']).execute()
    n_norm = sum(1 for r in rows if r['method'] == 'normalized')
    print(f'  project_name_map：交易建案 {len(seen)} 個，配到 {len(rows)} 個（其中名稱正規化 {n_norm} 個），刪除過期 {len(stale)} 筆')


def main():
    print('下載台南市預售屋備查建案…')
    cases = download_buildcase()
    if not cases:
        print('❌ 下載失敗，請稍後再試。')
        sys.exit(1)

    links = upsert_projects(cases)
    n_projects = len(links)
    # 公司／建照／名稱對照是衍生資料：出錯只警告，不讓 fetch_latest.py 的月度更新中斷
    try:
        links += clean_legacy_builders({lk['project_name'] for lk in links})
        sync_companies(links)
        sync_permits(links)
        sync_name_map()
    except Exception as e:  # noqa: BLE001
        print(f'  ⚠️ 建設公司關聯更新失敗（備查建案已寫入）：{e}')
    print('✅ 完成')
    return n_projects  # fetch_latest.py 的執行報告用


if __name__ == '__main__':
    main()
