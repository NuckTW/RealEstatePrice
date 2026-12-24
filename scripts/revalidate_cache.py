"""
資料更新後清網站快取：POST {SITE_URL}/api/revalidate，讓 transactions 標籤的快取立即失效。

網站查詢走 unstable_cache（1 小時），爬蟲寫完資料庫若不清快取，新資料最多要 1 小時才會出現。

用法（請在專案根目錄執行）：
    python scripts/revalidate_cache.py                              # 打正式站
    python scripts/revalidate_cache.py --url http://localhost:3000  # 打本機 dev server

何時要跑：
  - GitHub Actions：scraper.yml、tnh-opendata.yml 最後一步會自動跑
  - 本機手動跑任何會寫入 Supabase 的腳本後（fetch_latest.py、fetch_locations_v2.py、
    回填／清理腳本、在 SQL Editor 手動改資料）都要手動跑一次

驗證不需要另設密鑰：用爬蟲本來就有的 SUPABASE_SERVICE_ROLE_KEY 算 HMAC 簽章（金鑰本身不送出），
網站端用 Vercel 上同一把金鑰重算比對，5 分鐘內有效（詳見 src/app/api/revalidate/route.ts）。

環境變數（本機放 .env.local；Actions 放 repo secrets，皆已存在）：
  SUPABASE_SERVICE_ROLE_KEY  必填，要和 Vercel 上的相同（金鑰輪替本來就要三處同步）
  SITE_URL                   選填，預設正式站網址
"""

import argparse
import hashlib
import hmac
import os
import sys
import time

import requests
from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env.local'))

DEFAULT_SITE_URL = 'https://tainan-realestate-ai.vercel.app'
RETRY_WAITS = (5, 15)   # 連線錯誤或 5xx 時重試的等待秒數（共試 3 次）


def gha_annotation(level: str, msg: str):
    """在 GitHub Actions 上輸出 warning/error 標註（本機執行時只印出訊息）。"""
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        print(f'::{level}::{msg}')
    else:
        print(msg)


def signed_headers(key: str) -> dict:
    """時間戳＋HMAC-SHA256 簽章；每次送出前重算，重試時才不會用到過期的時間戳。"""
    ts = str(int(time.time()))
    sig = hmac.new(key.encode(), f'revalidate:{ts}'.encode(), hashlib.sha256).hexdigest()
    return {'X-Revalidate-Timestamp': ts, 'X-Revalidate-Signature': sig}


def revalidate(site_url: str, key: str) -> bool:
    """呼叫 /api/revalidate；成功回 True。401/404/503 這類設定問題不重試。"""
    url = site_url.rstrip('/') + '/api/revalidate'

    for attempt, wait in enumerate((0, *RETRY_WAITS), start=1):
        if wait:
            print(f'  {wait} 秒後重試（第 {attempt} 次）…')
            time.sleep(wait)
        try:
            resp = requests.post(url, headers=signed_headers(key), timeout=30)
        except requests.RequestException as e:
            print(f'  連線失敗：{e}')
            continue

        if resp.ok:
            print(f'✅ 快取已失效：{resp.text}')
            return True
        if resp.status_code == 401:
            gha_annotation('error', '清快取失敗（401）：SUPABASE_SERVICE_ROLE_KEY 與 Vercel 上的不一致'
                                    '（金鑰輪替漏更新？），或本機時間與標準時間差超過 5 分鐘')
            return False
        if resp.status_code == 503:
            gha_annotation('error', '清快取失敗（503）：Vercel 沒有設定 SUPABASE_SERVICE_ROLE_KEY')
            return False
        if resp.status_code == 404:
            gha_annotation('error', f'清快取失敗（404）：{url} 不存在，網站可能還沒部署這支 API')
            return False
        print(f'  HTTP {resp.status_code}：{resp.text[:200]}')

    gha_annotation('error', f'清快取失敗：重試 {len(RETRY_WAITS)} 次仍無法連上 {url}')
    return False


def main():
    parser = argparse.ArgumentParser(description='資料更新後清網站快取')
    parser.add_argument('--url', default=os.environ.get('SITE_URL') or DEFAULT_SITE_URL,
                        help=f'網站網址（預設 {DEFAULT_SITE_URL}）')
    args = parser.parse_args()

    key = os.environ.get('SUPABASE_SERVICE_ROLE_KEY', '').strip()
    if not key:
        gha_annotation('error', '未設定 SUPABASE_SERVICE_ROLE_KEY，無法清快取（本機請檢查 .env.local）')
        sys.exit(1)

    print(f'清快取：{args.url}')
    if not revalidate(args.url, key):
        sys.exit(1)


if __name__ == '__main__':
    main()
