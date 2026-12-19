"""
月度更新腳本（每月 1日、11日、21日 由 GitHub Actions 觸發）

更新策略（依序執行）：
  1. 季批次   — DownloadSeason?season=…，滾動重抓最近 ROLLING_SEASONS 季＋當季
                （官方會回溯更新舊季檔：之後才發生的解約、補申報都會補進去；當季未發布時跳過）
  2. 前期批次  — DownloadHistory?type=history&fileName=YYYYMMDD（每10天一批，自動補缺）
  3. 本期     — Download?fileName=d_lvr_land_a/b.csv（最新10天）

三個步驟都會順便匯入土地交易（交易標的＝土地 → land_transactions，見 land_import.py）。
土地出錯只記在摘要，不影響房地資料的更新。
"""

import io
import os
import re
import sys
import time
import zipfile
from datetime import date

import pandas as pd
import requests
from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(__file__))
from fetch_history import (
    make_session, process_season, process_df_auto_season, log_scrape,
    recent_seasons, SYNC_STATS,
)
from fetch_buildcase import main as update_buildcase
from land_import import process_land_season, process_land_frames, LAND_STATS

load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env.local'))
SUPABASE_URL = os.environ['NEXT_PUBLIC_SUPABASE_URL']
SUPABASE_KEY = os.environ['SUPABASE_SERVICE_ROLE_KEY']
supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

HISTORY_LIST_URL  = 'https://plvr.land.moi.gov.tw/DownloadHistory_ajax_list'
HISTORY_DL_URL    = 'https://plvr.land.moi.gov.tw/DownloadHistory?type=history&fileName={date_str}'
CURRENT_DL_URL    = 'https://plvr.land.moi.gov.tw/Download?fileName={fname}'
DELAY_SEC         = 2.0
ROLLING_SEASONS   = 4     # 每次重抓最近幾季的季檔（實測解約最晚約在簽約後半年才補登）


# ── 工具 ──────────────────────────────────────────────────────────

def get_latest_season() -> str:
    today = date.today()
    roc_year = today.year - 1911
    q = (today.month - 1) // 3 + 1
    return f'{roc_year}S{q}'


def get_last_db_date() -> str:
    """查詢 DB 最新 transaction_date，做為補缺起點。"""
    try:
        result = supabase.rpc('execute_query', {
            'query_text': "SELECT MAX(transaction_date)::text AS d FROM transactions"
        }).execute()
        rows = result.data or []
        if rows and rows[0].get('d'):
            return rows[0]['d']          # e.g. '2026-03-04'
    except Exception as e:
        print(f'  [警告] 查詢最新日期失敗：{e}')
    return '2021-01-01'


def get_available_batches(session: requests.Session) -> list:
    """從頁面解析可用的前期批次日期列表（YYYYMMDD），依日期排序。"""
    try:
        resp = session.get(HISTORY_LIST_URL, timeout=15)
        dates = re.findall(r"downloadLast\('(\d{8})'\)", resp.text)
        return sorted(set(dates))
    except Exception as e:
        print(f'  [警告] 取得批次清單失敗：{e}')
        return []


def read_tainan_csv(raw_bytes: bytes, is_presale: bool):
    """解析 CSV bytes → DataFrame（跳過英文說明行）。"""
    raw = raw_bytes.decode('utf-8-sig', errors='replace')
    lines = raw.splitlines()
    if len(lines) < 3:
        return None
    # 第2行為英文說明，跳過
    if len(lines) > 1 and not lines[1][:2].strip().isdigit() and lines[1].startswith(('The ', 'Build')):
        raw = '\n'.join([lines[0]] + lines[2:])
    try:
        df = pd.read_csv(io.StringIO(raw), dtype=str, low_memory=False)
        return df if not df.empty else None
    except Exception:
        return None


# ── 下載函數 ──────────────────────────────────────────────────────

def fetch_current_period(session: requests.Session):
    """下載本期台南 CSV，回傳 ([(DataFrame, is_presale), ...], 土地子表 DataFrame 或 None)。"""
    results = []
    for fname, is_presale in [('d_lvr_land_a.csv', False), ('d_lvr_land_b.csv', True)]:
        url = CURRENT_DL_URL.format(fname=fname)
        try:
            resp = session.get(url, timeout=30)
            if resp.status_code != 200 or len(resp.content) < 500:
                continue
            df = read_tainan_csv(resp.content, is_presale)
            if df is not None:
                results.append((df, is_presale))
        except Exception as e:
            print(f'  [警告] 本期 {fname} 下載失敗：{e}')

    df_land = None
    try:
        resp = session.get(CURRENT_DL_URL.format(fname='d_lvr_land_a_land.csv'), timeout=30)
        if resp.status_code == 200 and len(resp.content) >= 500:
            df_land = read_tainan_csv(resp.content, False)
    except Exception as e:
        print(f'  [警告] 本期土地子表下載失敗：{e}')
    return results, df_land


def fetch_history_batch(session: requests.Session, date_str: str):
    """下載前期 ZIP，取出台南 a/b 主檔與土地子表，
    回傳 ([(DataFrame, is_presale), ...], 土地子表 DataFrame 或 None)。

    ZIP 裡同一份資料有 csv/txt/xml/xls 四種格式，另有 _build/_land/_park 子表，
    所以檔名要精確比對（用「包含 d_lvr_land_a」會把子表和其他格式也當主檔讀）。"""
    url = HISTORY_DL_URL.format(date_str=date_str)
    try:
        resp = session.get(url, timeout=60)
        if resp.status_code != 200 or len(resp.content) < 500:
            return [], None
        zf = zipfile.ZipFile(io.BytesIO(resp.content))
        results, df_land = [], None
        for name in zf.namelist():
            base = os.path.basename(name).lower()
            if base == 'd_lvr_land_a_land.csv':
                df_land = read_tainan_csv(zf.read(name), False)
                continue
            if base == 'd_lvr_land_a.csv':
                is_presale = False
            elif base == 'd_lvr_land_b.csv':
                is_presale = True
            else:
                continue
            df = read_tainan_csv(zf.read(name), is_presale)
            if df is not None:
                results.append((df, is_presale))
        return results, df_land
    except Exception as e:
        print(f'  [警告] 批次 {date_str} 下載失敗：{e}')
        return [], None


def run_land(fn, label: str) -> int:
    """跑土地匯入；出錯只記錄，不中斷房地更新。"""
    try:
        return fn() or 0
    except Exception as e:
        LAND_STATS['errors'] += 1
        print(f'  [土地錯誤] {label}：{e}')
        return 0


def land_from_dfs(dfs: list, df_land, label: str) -> int:
    """從已下載的 (DataFrame, is_presale) 裡挑出成屋主檔，搭配土地子表匯入土地。"""
    df_a = next((df for df, is_presale in dfs if not is_presale), None)
    return run_land(lambda: process_land_frames(df_a, df_land, label), label)


def process_dfs(dfs: list, label: str):
    """處理多個 (DataFrame, is_presale)，回傳 (inserted, skipped)。"""
    total_ins = total_skip = 0
    for df, is_presale in dfs:
        i, s = process_df_auto_season(df, is_presale)
        total_ins += i
        total_skip += s
    return total_ins, total_skip


# ── 主流程 ────────────────────────────────────────────────────────

def write_github_summary(lines: list):
    """把更新摘要寫進 GitHub Actions 的 Step Summary（本機執行時 env 不存在，直接跳過）。"""
    path = os.environ.get('GITHUB_STEP_SUMMARY')
    if not path:
        return
    with open(path, 'a', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')


def main():
    today = date.today()
    season = get_latest_season()
    print(f'月度更新 — 執行日期：{today}，當前季別：{season}')
    print('=' * 55)

    session = make_session()

    # ── 1. 季批次：滾動重抓最近幾季（補解約、補申報）──────────────
    seasons = recent_seasons(ROLLING_SEASONS)
    print(f'\n[1/3] 季批次 {seasons[0]}～{seasons[-1]}（滾動重抓）')
    season_ins = season_skip = 0
    land_season = 0
    for s in seasons:
        ins, skip = process_season(session, s)
        season_ins += ins; season_skip += skip
        time.sleep(DELAY_SEC)
        land_season += run_land(lambda: process_land_season(session, s), s)
        time.sleep(DELAY_SEC)

    # ── 2. 前期批次（補缺）──────────────────────────────────────
    print('\n[2/3] 前期批次補缺')
    last_date = get_last_db_date()
    print(f'  DB 最新日期：{last_date}')

    all_batches = get_available_batches(session)
    print(f'  可用批次：{all_batches}')

    # 批次日期 YYYYMMDD → ISO：20260401 → 2026-04-01
    def batch_to_iso(d: str) -> str:
        return f'{d[:4]}-{d[4:6]}-{d[6:]}'

    missing = [b for b in all_batches if batch_to_iso(b) > last_date]
    print(f'  需補缺批次：{missing}')

    missing_ins = missing_skip = 0
    land_new = 0
    for batch_date in missing:
        print(f'  ▶ 批次 {batch_date}', end='  ', flush=True)
        dfs, df_land = fetch_history_batch(session, batch_date)
        if not dfs:
            print('無資料')
        else:
            ins, skip = process_dfs(dfs, batch_date)
            missing_ins += ins; missing_skip += skip
            print(f'寫入 {ins} 筆，跳過 {skip} 筆')
            land_new += land_from_dfs(dfs, df_land, f'批次 {batch_date}')
        time.sleep(DELAY_SEC)

    # ── 3. 本期（最新10天）──────────────────────────────────────
    print('\n[3/3] 本期下載（最新10天）')
    current_ins = current_skip = 0
    dfs, df_land = fetch_current_period(session)
    if not dfs:
        print('  本期無資料或下載失敗')
    else:
        current_ins, current_skip = process_dfs(dfs, 'current')
        print(f'  寫入 {current_ins} 筆，跳過 {current_skip} 筆')
        land_new += land_from_dfs(dfs, df_land, '本期')

    # ── 4. 更新備查建案核准戶數 ────────────────────────────────
    print('\n[4/4] 備查建案（核准總戶數）')
    buildcase_ins = update_buildcase() or 0

    print('\n✅ 月度更新完成！')

    # ── 5. 彙總摘要（寫入 GitHub Actions Step Summary）───────────
    total_ins = season_ins + missing_ins + current_ins
    final_date = get_last_db_date()
    write_github_summary([
        f'## 📅 台南實價登錄更新 — {today}',
        '',
        '| 項目 | 筆數 |',
        '|---|---|',
        f'| 季批次 {seasons[0]}～{seasons[-1]}（滾動重抓） | {season_ins} 筆（已存在 {season_skip}）|',
        f'| 前期補缺（{len(missing)} 批） | {missing_ins} 筆（跳過 {missing_skip}）|',
        f'| 本期（最新10天） | {current_ins} 筆（跳過 {current_skip}）|',
        f'| 備查建案 | {buildcase_ins} 筆 |',
        f'| 預售解約件進解約表（從成交表搬走／直接寫入） | {SYNC_STATS["cancel_moved"]} 筆／{SYNC_STATS["cancel_inserted"]} 筆 |',
        f'| 土地交易（季檔覆寫／批次與本期新增） | {land_season} 筆／{land_new} 筆'
        f'（地號 {LAND_STATS["parcels"]} 筆{"，⚠️ 失敗 " + str(LAND_STATS["errors"]) + " 次" if LAND_STATS["errors"] else ""}）|',
        f'| **本次新增合計** | **{total_ins} 筆** |',
        f'| 資料庫最新交易日期 | {final_date} |',
    ])


if __name__ == '__main__':
    main()
