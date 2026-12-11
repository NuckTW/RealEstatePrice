"""
公司主檔補資料：用財政部「全國營業(稅籍)登記資料集」補統一編號、資本額、設立日期、行業別

資料來源：https://data.gov.tw/dataset/9400 （財政部財政資訊中心，每日更新，zip 約 66 MB）
  欄位：營業地址, 統一編號, 總機構統一編號, 營業人名稱, 資本額, 設立日期(民國), 組織別名稱, 使用統一發票,
        行業代號, 名稱, 行業代號1, 名稱1, …
比對方式：營業人名稱（NFKC 正規化）與 companies.name 完全相同（公司名稱全國唯一）
營業地址：存 tax_address，並統計全國稅籍在同一地址登記的營業人家數（tax_address_density），
          build_brands.py 用來做品牌歸併、擋掉商務中心／記帳士事務所這類共用地址
注意：查無資料不代表公司已解散（可能名稱寫法不同，或為分公司／機關），不據此推論

前置：supabase/migrations/20261207_builder_companies.sql、先跑過 fetch_buildcase.py
執行方式：python3 scripts/enrich_companies_tax.py
"""

from __future__ import annotations

import csv
import io
import os
import sys
import tempfile
import unicodedata
import re
import zipfile
from collections import Counter
from datetime import date

import requests
from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(__file__))
from builder_utils import roc_to_date  # noqa: E402

load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env.local'))
supabase = create_client(os.environ['NEXT_PUBLIC_SUPABASE_URL'], os.environ['SUPABASE_SERVICE_ROLE_KEY'])

FIA_URL = 'https://eip.fia.gov.tw/data/BGMOPEN1.zip'


def norm(s: str) -> str:
    return unicodedata.normalize('NFKC', s or '').strip().replace(' ', '')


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


def fetch_companies() -> list[dict]:
    out, start = [], 0
    while True:
        rows = supabase.table('companies').select('id,name,name_key').range(start, start + 999).execute().data or []
        out += rows
        if len(rows) < 1000:
            return out
        start += 1000


def main():
    companies = fetch_companies()
    wanted = {norm(c['name']): c['id'] for c in companies}
    print(f'公司主檔 {len(companies)} 家，下載稅籍登記資料…')

    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'BGMOPEN1.zip')
        with requests.get(FIA_URL, timeout=300, stream=True, headers={'User-Agent': 'Mozilla/5.0'}) as r:
            r.raise_for_status()
            with open(path, 'wb') as f:
                for chunk in r.iter_content(1 << 20):
                    f.write(chunk)

        found: dict[int, dict] = {}
        density: Counter = Counter()        # 全國同一營業地址的營業人家數
        with zipfile.ZipFile(path) as z, z.open(z.namelist()[0]) as fh:
            reader = csv.DictReader(io.TextIOWrapper(fh, encoding='utf-8-sig', errors='replace'))
            for row in reader:
                addr = norm_address(row.get('營業地址', ''))
                if addr:
                    density[addr] += 1
                cid = wanted.get(norm(row.get('營業人名稱', '')))
                if cid is None or row.get('總機構統一編號'):   # 分公司（有總機構統編）不採用
                    continue
                d = roc_to_date((row.get('設立日期') or '').zfill(7))
                cap = (row.get('資本額') or '').strip()
                found[cid] = {
                    'id':             cid,
                    'tax_id':         (row.get('統一編號') or '').strip() or None,
                    'capital':        int(cap) if cap.isdigit() else None,
                    'established_on': d.isoformat() if d else None,
                    'industry':       (row.get('名稱') or '').strip()[:60] or None,
                    'tax_matched_at': date.today().isoformat(),
                    'tax_address':    addr or None,
                }

    for rec in found.values():
        rec['tax_address_density'] = density.get(rec['tax_address'], 0) if rec['tax_address'] else None

    # 批次 upsert（name / name_key 為 NOT NULL，一併帶上）；第二階段 migration 還沒跑時退回不含地址欄位
    by_id = {c['id']: c for c in companies}
    payload = [{**rec, 'name': by_id[cid]['name'], 'name_key': by_id[cid]['name_key']} for cid, rec in found.items()]
    try:
        for i in range(0, len(payload), 500):
            supabase.table('companies').upsert(payload[i:i + 500], on_conflict='id').execute()
    except Exception as e:  # noqa: BLE001
        if 'tax_address' not in str(e):
            raise
        print('  ⚠️ companies 尚無 tax_address 欄位（20261208 migration 未執行），本次不寫營業地址')
        slim = [{k: v for k, v in r.items() if k not in ('tax_address', 'tax_address_density')} for r in payload]
        for i in range(0, len(slim), 500):
            supabase.table('companies').upsert(slim[i:i + 500], on_conflict='id').execute()
    print(f'✅ 比對到 {len(found)} / {len(companies)} 家，已更新統編、資本額、設立日期、行業別、營業地址')


if __name__ == '__main__':
    main()
