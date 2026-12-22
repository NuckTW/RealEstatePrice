"""
歷史資料初始化腳本
抓取台南市民國110年Q1至今的實價登錄買賣資料（成屋+預售屋），寫入 Supabase。

執行路徑：/Users/nuck/AI/RealEstatePrice
執行方式：
  python3 scripts/fetch_history.py              # 110S1 起全部季別
  python3 scripts/fetch_history.py --recent 4   # 只重抓最近 4 季＋當季

官方季檔會回溯更新（之後才發生的解約、補申報都會補進舊季檔），所以要定期重抓：
  - 已存在的編號一律跳過（不分季別、不覆寫，保留回填過的欄位）
  - 官方標了解約的預售件，從 transactions 搬到 presale_cancellations（同一編號只會在其中一張表）
"""

import argparse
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
from gov_http import gov_session  # noqa: E402  政府網站憑證缺 SKI，Python 3.13 需放寬 strict 驗證

load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env.local'))
SUPABASE_URL = os.environ['NEXT_PUBLIC_SUPABASE_URL']
SUPABASE_KEY = os.environ['SUPABASE_SERVICE_ROLE_KEY']
supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

# 台南市買賣 CSV 下載 URL（季別格式：115S1）
# a = 成屋買賣，b = 預售屋買賣
BASE_URL = 'https://plvr.land.moi.gov.tw/DownloadSeason?season={season}&fileName={fname}'
BATCH_SIZE = 500
# 官網即時查詢補寫的解約件（開放資料沒有）用這個開頭的暫代編號，見 scripts/import_live_cancellations.py
LIVE_PREFIX = 'LIVE'
START_YEAR = 110
DELAY_SEC  = 1.5


def make_session() -> requests.Session:
    s = gov_session('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
                    Referer='https://plvr.land.moi.gov.tw/DownloadOpenData')
    s.get('https://plvr.land.moi.gov.tw/DownloadOpenData', timeout=10)
    return s


def get_seasons(start_year: int) -> list:
    today = date.today()
    roc_year = today.year - 1911
    current_q = (today.month - 1) // 3 + 1
    seasons = []
    for y in range(start_year, roc_year + 1):
        max_q = current_q if y == roc_year else 4
        for q in range(1, max_q + 1):
            seasons.append(f'{y}S{q}')
    return seasons


CN_DIGIT = {'零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}


def norm_unit(s) -> str:
    """棟及號正規化：去空白（含全形）、轉大寫"""
    return re.sub(r'[\s\u3000]', '', str(s or '')).upper()


def cn_floor_to_int(s: str):
    """「十一層」→ 11；「全」「全部」→ '全'；解析不了回傳 None"""
    s = (s or '').strip()
    if not s:
        return None
    if s.startswith('全'):
        return '全'
    s = s.replace('層', '')
    if s.isdigit():
        return int(s)
    total, num = 0, 0
    for ch in s:
        if ch in CN_DIGIT:
            num = CN_DIGIT[ch]
        elif ch == '十':
            total += (num or 1) * 10
            num = 0
        elif ch == '百':
            total += (num or 1) * 100
            num = 0
        else:
            return None
    return total + num or None


def roc_date_to_iso(roc_str: str):
    s = str(roc_str).strip()
    if len(s) != 7 or not s.isdigit():
        return None
    try:
        return date(int(s[:3]) + 1911, int(s[3:5]), int(s[5:7])).isoformat()
    except ValueError:
        return None


def safe_int(val, default=None):
    try:
        v = str(val).strip()
        return int(float(v)) if v not in ('', 'nan', 'NaN') else default
    except (ValueError, TypeError):
        return default


def safe_float(val, default=None):
    try:
        v = str(val).strip()
        return float(v) if v not in ('', 'nan', 'NaN') else default
    except (ValueError, TypeError):
        return default


def safe_bool(val):
    s = str(val).strip()
    if s in ('有', 'Y', 'y', '1', '是'):
        return True
    if s in ('無', 'N', 'n', '0', '否'):
        return False
    return None


def download_csv(session: requests.Session, season: str, fname: str):
    url = BASE_URL.format(season=season, fname=fname)
    try:
        resp = session.get(url, timeout=30)
        if resp.status_code != 200 or len(resp.content) < 1000:
            return None
        raw = resp.content.decode('utf-8-sig', errors='replace')
        lines = raw.splitlines()
        # 跳過第2行英文說明
        if len(lines) > 1 and not lines[1][:1].encode('utf-8').isdigit():
            raw = '\n'.join([lines[0]] + lines[2:])
        df = pd.read_csv(io.StringIO(raw), dtype=str, low_memory=False)
        return df if not df.empty else None
    except Exception as e:
        print(f'  [錯誤] {season}/{fname} 下載失敗：{e}')
        return None


def district_from_address(addr: str) -> str:
    """開放資料偶爾「鄉鎮市區」空白、地址卻寫了（例：清景麟夢公園、艾美新時代的「臺南市東區平實路」），
    從地址補回行政區；臺南市的行政區都是「XX區」。補不出來回傳空字串。"""
    m = re.match(r'\s*(?:臺南市|台南市)?\s*([^\s\d]{1,3}?區)', addr or '')
    return m.group(1) if m else ''


def parse_row(row: pd.Series, season: str, is_presale: bool = False) -> dict:
    idx = {c.strip(): c for c in row.index}

    def get(col):
        c = idx.get(col)
        if c is None:
            return ''
        v = str(row[c]).strip()
        return '' if v in ('nan', 'NaN') else v

    return {
        'serial_number':           get('編號') or get('移轉編號'),
        'source_season':           season,
        'is_presale':              is_presale,
        'district':                get('鄉鎮市區') or district_from_address(get('土地位置建物門牌')),
        'address':                 get('土地位置建物門牌'),
        'transaction_date':        roc_date_to_iso(get('交易年月日')),
        'transaction_target':      get('交易標的'),
        'transaction_pen_count':   get('交易筆棟數'),
        'land_area_sqm':           safe_float(get('土地移轉總面積平方公尺')),
        'urban_land_use':          get('都市土地使用分區'),
        'non_urban_land_use':      get('非都市土地使用分區'),
        'building_type':           get('建物型態'),
        'main_use':                get('主要用途'),
        'main_material':           get('主要建材'),
        'completion_date':         get('建築完成年月'),
        'building_area_sqm':       safe_float(get('建物移轉總面積平方公尺')),
        'main_building_area_sqm':  safe_float(get('主建物面積')),
        'auxiliary_building_area': safe_float(get('附屬建物面積')),
        'balcony_area_sqm':        safe_float(get('陽台面積')),
        'floor':                   get('移轉層次'),
        'total_floors':            min(safe_int(get('總樓層數')) or 0, 200) or None,
        'has_elevator':            safe_bool(get('電梯')),
        'rooms':                   min(safe_int(get('建物現況格局-房')) or 0, 99) or None,
        'living_rooms':            min(safe_int(get('建物現況格局-廳')) or 0, 99) or None,
        'bathrooms':               min(safe_int(get('建物現況格局-衛')) or 0, 99) or None,
        'has_management':          safe_bool(get('有無管理組織')),
        'parking_type':            get('車位類別'),
        'parking_area_sqm':        safe_float(get('車位移轉總面積平方公尺')),
        'parking_price':           safe_int(get('車位總價元')),
        'total_price':             safe_int(get('總價元')),
        'unit_price_sqm':          safe_float(get('單價元平方公尺')),
        'notes':                   get('備註'),
        'project_name':            get('建案名稱') if is_presale else None,
        'unit_number':             get('棟及號') if is_presale else None,
    }


def upsert_batch(records: list, season: str):
    try:
        supabase.table('transactions').upsert(
            records,
            on_conflict='source_season,serial_number',
            ignore_duplicates=True
        ).execute()
        return len(records), 0
    except Exception as e:
        print(f'  [寫入錯誤] {e}')
        return 0, len(records)


# ── 去重與解約處理 ───────────────────────────────────────────────
# 同一筆交易可能被標成不同季別：季檔用「發布季」、批次檔用「交易日期推算的季」。
# 唯一鍵 (source_season, serial_number) 擋不住這種跨季別重複，所以寫入前一律用「編號」查一次。
LOOKUP_CHUNK = 200

# 本次執行的累計統計（fetch_latest 寫摘要用）
#   cancel_moved：從 transactions 搬到解約表；cancel_inserted：庫裡沒有、直接寫進解約表
SYNC_STATS = {'cancel_moved': 0, 'cancel_inserted': 0}


def _retry(fn, tries: int = 3):
    """網路偶發錯誤時重試；三次都失敗就丟出例外（寧可中斷，也不要在查不到的情況下重複寫入）。"""
    for n in range(tries):
        try:
            return fn()
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(2 * (n + 1))


def _chunks(items: list):
    uniq = list(dict.fromkeys(s for s in items if s))
    for i in range(0, len(uniq), LOOKUP_CHUNK):
        yield uniq[i:i + LOOKUP_CHUNK]


def existing_serials(serials: list) -> set:
    """回傳資料庫裡已經有的編號（不分季別）：transactions 與解約表都算，避免解約件被寫回成交表；
    排除黑名單（excluded_serials，例如預售撤銷重報的舊申報）也算，資料庫觸發器另有一道防線。"""
    found = set()
    for chunk in _chunks(serials):
        for table in ('transactions', 'presale_cancellations', 'excluded_serials'):
            res = _retry(lambda: supabase.table(table)
                         .select('serial_number').in_('serial_number', chunk).execute())
            found.update(r['serial_number'] for r in res.data or [])
    return found


def move_cancelled(df_cancel: pd.DataFrame, season: str = None) -> dict:
    """官方已標解約的預售件：搬到 presale_cancellations（資料庫函式在同一交易內寫入解約表、刪掉成交表那筆）。
    season=None 表示批次檔，季別由交易日期推算。回傳 {'moved', 'inserted', 'deleted'}。"""
    out = {'moved': 0, 'inserted': 0, 'deleted': 0}
    records = []
    for _, row in df_cancel.iterrows():
        rec = parse_row(row, season or '_tmp', is_presale=True)
        if not rec['serial_number'] or not rec['transaction_date']:
            continue
        if season is None:
            rec['source_season'] = get_season_from_iso(rec['transaction_date'])
            if not rec['source_season']:
                continue
        note = str(row.get('解約情形', '')).strip()
        rec['cancel_note'] = note
        rec['cancel_date'] = roc_date_to_iso(note[:7])   # 「1140722全部解約」→ 2025-07-22
        rec['cancel_source_season'] = rec['source_season']
        records.append(rec)

    for i in range(0, len(records), LOOKUP_CHUNK):
        chunk = records[i:i + LOOKUP_CHUNK]
        res = _retry(lambda: supabase.rpc('move_presale_cancellations', {'records': chunk}).execute())
        for k in out:
            out[k] += int((res.data or {}).get(k, 0))
    SYNC_STATS['cancel_moved'] += out['moved']
    SYNC_STATS['cancel_inserted'] += out['inserted']
    out['live_replaced'] = drop_live_placeholders(records)
    return out


def drop_live_placeholders(records: list) -> int:
    """正式解約紀錄寫入後，刪掉同一戶的官網補寫暫代件（編號 LIVE 開頭），避免一份合約算兩次。
    同一戶＝行政區、簽約日、總價相同，棟號相同（任一邊空白不算衝突），樓層相同。"""
    dates = sorted({r['transaction_date'] for r in records if r.get('transaction_date')})
    if not dates:
        return 0
    live = []
    for chunk in _chunks(dates):
        res = _retry(lambda: supabase.table('presale_cancellations')
                     .select('serial_number,district,transaction_date,total_price,unit_number,floor')
                     .like('serial_number', f'{LIVE_PREFIX}%').in_('transaction_date', chunk).execute())
        live.extend(res.data or [])
    if not live:
        return 0

    def same_unit(a, b):
        ua, ub = norm_unit(a.get('unit_number')), norm_unit(b.get('unit_number'))
        return (not ua or not ub or ua == ub) and cn_floor_to_int(a.get('floor')) == cn_floor_to_int(b.get('floor'))

    drop = {lv['serial_number'] for lv in live for r in records
            if not str(r.get('serial_number', '')).startswith(LIVE_PREFIX)
            and lv['district'] == r.get('district') and lv['transaction_date'] == r.get('transaction_date')
            and lv['total_price'] == r.get('total_price') and same_unit(lv, r)}
    if drop:
        _retry(lambda: supabase.table('presale_cancellations').delete().in_('serial_number', sorted(drop)).execute())
        print(f'（刪掉被正式紀錄取代的官網暫代件 {len(drop)} 筆）', end=' ', flush=True)
    return len(drop)


def split_df(df: pd.DataFrame, is_presale: bool):
    """只留含建物的交易；預售另外拆出已解約的列。回傳 (要寫入的 df, 解約列 df)。
    112S3 以前的預售季檔沒有「解約情形」欄，這種檔案拆不出解約件。

    「部分解約」（例如一約多車位只退其中一個）合約本身仍有效，留在成交表、不搬；
    只有「全部解約」才搬到解約表。兩邊都只收含建物的交易，口徑一致。"""
    df = df.rename(columns=lambda c: str(c).strip())
    if '交易標的' in df.columns:
        df = df[df['交易標的'].str.contains('建物', na=False)]
    cancelled = df.iloc[0:0]
    if is_presale and '解約情形' in df.columns:
        note = df['解約情形'].fillna('').astype(str).str.strip()
        partial = note.str.contains('部分解約')
        if partial.any():
            print(f'（部分解約 {int(partial.sum())} 筆留在成交表）', end=' ', flush=True)
        flag = (note != '') & ~partial
        cancelled = df[flag]
        df = df[~flag]
    return df, cancelled


def write_records(records: list):
    """排除資料庫已有的編號後才寫入。回傳 (新增筆數, 已存在或寫入失敗筆數)。"""
    if not records:
        return 0, 0
    seen = existing_serials([r['serial_number'] for r in records])
    new = []
    for r in records:
        sn = r['serial_number']
        if sn and sn not in seen:   # 同一批內重複出現的編號也只留第一筆
            seen.add(sn)
            new.append(r)
    ins = fail = 0
    for i in range(0, len(new), BATCH_SIZE):
        a, b = upsert_batch(new[i:i + BATCH_SIZE], new[i]['source_season'])
        ins += a
        fail += b
    return ins, len(records) - len(new) + fail


def log_scrape(season, status, inserted, skipped, error=None):
    try:
        supabase.table('scrape_logs').insert({
            'season': season, 'status': status,
            'records_added': inserted,
            'error_message': error,
        }).execute()
    except Exception as e:
        print(f'  [log 錯誤] {e}')


def process_df(df, season: str, is_presale: bool):
    """處理季檔 DataFrame（source_season = 發布季）：解約件搬到解約表、只新增資料庫沒有的編號。"""
    df, cancelled = split_df(df, is_presale)
    if not cancelled.empty:
        move_cancelled(cancelled, season)

    records = []
    for _, row in df.iterrows():
        rec = parse_row(row, season, is_presale=is_presale)
        if not rec['district'] or not rec['transaction_date']:
            continue
        records.append(rec)
    return write_records(records)


def process_season(session: requests.Session, season: str):
    print(f'▶ {season}', end='  ', flush=True)
    total_ins = total_skip = 0
    moved_before = SYNC_STATS['cancel_moved'] + SYNC_STATS['cancel_inserted']

    # 成屋買賣（a 檔）
    df_a = download_csv(session, season, 'd_lvr_land_a.csv')
    if df_a is not None:
        i, s = process_df(df_a, season, is_presale=False)
        total_ins += i; total_skip += s

    # 預售屋（b 檔；110S1 就有，含 2019～2020 年的舊制預售件）
    df_b = download_csv(session, season, 'd_lvr_land_b.csv')
    if df_b is not None:
        i, s = process_df(df_b, season, is_presale=True)
        total_ins += i; total_skip += s

    if df_a is None and df_b is None:
        log_scrape(season, 'failed', 0, 0, '無資料或下載失敗')
        print('無資料')
        return 0, 0

    moved = SYNC_STATS['cancel_moved'] + SYNC_STATS['cancel_inserted'] - moved_before
    log_scrape(season, 'success', total_ins, total_skip)
    print(f'新增 {total_ins} 筆，已存在 {total_skip} 筆，解約件進解約表 {moved} 筆')
    return total_ins, total_skip


def get_season_from_iso(iso_date: str):
    """'2026-04-15' → '115S2'"""
    if not iso_date or len(iso_date) < 7:
        return None
    y, m = int(iso_date[:4]), int(iso_date[5:7])
    q = (m - 1) // 3 + 1
    return f'{y - 1911}S{q}'


def process_df_auto_season(df: pd.DataFrame, is_presale: bool):
    """同 process_df，但 source_season 由每筆 transaction_date 自動推算（用於批次下載）。"""
    df, cancelled = split_df(df, is_presale)
    if not cancelled.empty:
        move_cancelled(cancelled, None)

    records = []
    for _, row in df.iterrows():
        rec = parse_row(row, '_tmp', is_presale=is_presale)
        if not rec['district'] or not rec['transaction_date']:
            continue
        season = get_season_from_iso(rec['transaction_date'])
        if not season:
            continue
        rec['source_season'] = season
        records.append(rec)
    return write_records(records)


def recent_seasons(n: int) -> list:
    """最近 n 個季別＋當季（當季多半還沒發布，下載不到會自動略過）。"""
    return get_seasons(START_YEAR)[-(n + 1):]


def main():
    parser = argparse.ArgumentParser(description='台南市實價登錄季檔匯入（成屋 + 預售屋）')
    parser.add_argument('--recent', type=int, default=0,
                        help='只重抓最近 N 季＋當季（不給 = 110S1 起全部）')
    args = parser.parse_args()

    seasons = recent_seasons(args.recent) if args.recent > 0 else get_seasons(START_YEAR)
    print(f'台南市實價登錄季檔匯入（成屋 + 預售屋）')
    print(f'共 {len(seasons)} 個季別：{seasons[0]} ～ {seasons[-1]}')
    print('=' * 50)

    session = make_session()
    total_ins = 0
    for i, season in enumerate(seasons):
        ins, _ = process_season(session, season)
        total_ins += ins
        if i < len(seasons) - 1:
            time.sleep(DELAY_SEC)

    print(f'\n✅ 完成：新增 {total_ins} 筆，解約件從成交表搬走 {SYNC_STATS["cancel_moved"]} 筆、'
          f'直接寫進解約表 {SYNC_STATS["cancel_inserted"]} 筆')


if __name__ == '__main__':
    main()
