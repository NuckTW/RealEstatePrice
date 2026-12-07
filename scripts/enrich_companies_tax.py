"""
公司主檔補資料：用財政部「全國營業(稅籍)登記資料集」補統一編號、資本額、設立日期、行業別

資料來源：https://data.gov.tw/dataset/9400 （財政部財政資訊中心，每日更新，zip 約 66 MB）
  欄位：營業地址, 統一編號, 總機構統一編號, 營業人名稱, 資本額, 設立日期(民國), 組織別名稱, 使用統一發票,
        行業代號, 名稱, 行業代號1, 名稱1, …
比對方式：營業人名稱（NFKC 正規化）與 companies.name 完全相同（公司名稱全國唯一）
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
import zipfile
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


def fetch_companies() -> list[dict]:
    out, start = [], 0
    while True:
        rows = supabase.table('companies').select('id,name').range(start, start + 999).execute().data or []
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
        with zipfile.ZipFile(path) as z, z.open(z.namelist()[0]) as fh:
            reader = csv.DictReader(io.TextIOWrapper(fh, encoding='utf-8-sig', errors='replace'))
            for row in reader:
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
                }

    for cid, rec in found.items():
        upd = {k: v for k, v in rec.items() if k != 'id'}
        supabase.table('companies').update(upd).eq('id', cid).execute()
    print(f'✅ 比對到 {len(found)} / {len(companies)} 家，已更新統編、資本額、設立日期、行業別')


if __name__ == '__main__':
    main()
