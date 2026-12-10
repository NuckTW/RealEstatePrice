"""
土地交易匯入（交易標的＝土地）→ land_transactions ＋ land_parcels

執行路徑：/Users/nuck/AI/RealEstatePrice
執行方式：
  python3 scripts/land_import.py                  # LAND_START_SEASON 起全部季別（回填）
  python3 scripts/land_import.py --from 110S1     # 指定起始季
  python3 scripts/land_import.py --recent 4       # 只重抓最近 4 季＋當季
  python3 scripts/land_import.py --dry-run        # 只下載、解析、印筆數，不寫資料庫

資料來源（內政部實價登錄，台南 = d 開頭）：
  - d_lvr_land_a.csv       ：買賣主檔，取「交易標的＝土地」的列
  - d_lvr_land_a_land.csv  ：土地子表，每筆交易的各筆地號（面積、分區、持分），用「編號」對回主檔

排程（fetch_latest.py）在季檔、前期批次、本期三個步驟都會呼叫這支。寫入規則：
  - 季檔：同編號直接覆寫。官方會回溯更正舊季檔，這兩張表又沒有人工回填的欄位，覆寫最省事
  - 批次／本期：只新增資料庫沒有的編號（季檔才是權威版本，避免季別被改來改去）
  - 子表：跟著主表「先刪後寫」，確保各筆地號跟官方一致
  - 子表下載失敗時整批跳過，不寫主表（否則持分型態會被蓋成空值、地號被清掉）
"""

import argparse
import os
import re
import sys
import time

import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
from fetch_history import (  # noqa: E402
    supabase, make_session, download_csv, get_seasons, roc_date_to_iso,
    safe_float, safe_int, get_season_from_iso, _retry, _chunks, DELAY_SEC,
)

LAND_TABLE = 'land_transactions'
PARCEL_TABLE = 'land_parcels'
LAND_START_SEASON = '108S3'   # 回填起點：跟 transactions 現有資料同一季開始
WRITE_CHUNK = 200             # 刪除子表用 in_() 篩選，編號放在網址裡，一次不要太多

# 本次執行的累計統計（fetch_latest 寫摘要用）
LAND_STATS = {'written': 0, 'parcels': 0, 'skipped': 0, 'errors': 0}


# ── 解析 ──────────────────────────────────────────────────────────

def _norm_cols(df: pd.DataFrame) -> pd.DataFrame:
    """欄名去空白、去括號：舊季檔是「土地移轉面積(平方公尺)」，新的是「土地移轉面積平方公尺」。"""
    return df.rename(columns=lambda c: str(c).strip().replace('(', '').replace(')', ''))


def _s(v) -> str:
    if v is None:
        return ''
    v = str(v).strip()
    return '' if v in ('nan', 'NaN', 'None') else v


def _section(location: str):
    """'埤子頭段五汴頭小段694地號' → '埤子頭段五汴頭小段'：取第一個數字前的文字。"""
    m = re.match(r'^(\D+?)\d', location)
    return m.group(1) if m else None


def _parcel_count(pen: str):
    """'土地3建物0車位0' → 3"""
    m = re.search(r'土地(\d+)', pen)
    return min(int(m.group(1)), 32767) if m else None


def parse_land_row(r: dict, season: str) -> dict:
    loc = _s(r.get('土地位置建物門牌'))
    return {
        'serial_number':      _s(r.get('編號')),
        'source_season':      season,
        'district':           _s(r.get('鄉鎮市區')) or None,
        'location':           loc or None,
        'section':            _section(loc) if loc else None,
        'transaction_date':   roc_date_to_iso(_s(r.get('交易年月日'))),
        'parcel_count':       _parcel_count(_s(r.get('交易筆棟數'))),
        'land_area_sqm':      safe_float(r.get('土地移轉總面積平方公尺')),
        'urban_zone':         _s(r.get('都市土地使用分區')) or None,
        'non_urban_zone':     _s(r.get('非都市土地使用分區')) or None,
        'non_urban_category': _s(r.get('非都市土地使用編定')) or None,
        'total_price':        safe_int(r.get('總價元')),
        'unit_price_sqm':     safe_float(r.get('單價元平方公尺')),
        'notes':              _s(r.get('備註')) or None,
        'share_type':         None,
    }


def parse_parcels(df_land: pd.DataFrame, serials: set) -> dict:
    """子表 → {編號: [各筆地號 dict]}；只留 serials 裡的（子表也含房地交易的土地，要濾掉）。"""
    out = {}
    for r in _norm_cols(df_land).to_dict('records'):
        sn = _s(r.get('編號'))
        if sn not in serials:
            continue
        lst = out.setdefault(sn, [])
        lst.append({
            'serial_number': sn,
            'seq':           len(lst) + 1,
            'section':       _s(r.get('土地位置')) or None,
            'parcel_no':     _s(r.get('地號')) or None,   # 讀檔時 dtype=str，前導 0 會保留
            'area_sqm':      safe_float(r.get('土地移轉面積平方公尺')),
            'zoning':        _s(r.get('使用分區或編定')) or None,
            'share_num':     safe_int(r.get('權利人持分分子')),
            'share_den':     safe_int(r.get('權利人持分分母')),
            'transfer':      _s(r.get('移轉情形')).replace('移轉', '') or None,  # 全筆移轉 → 全筆
        })
    return out


def share_type(parcels: list):
    kinds = {p['transfer'] for p in parcels if p['transfer']}
    if not kinds:
        return None
    if kinds == {'全筆'}:
        return '全筆'
    if kinds == {'持分'}:
        return '持分'
    return '混合'


def build_land(df_a: pd.DataFrame, df_land: pd.DataFrame, season=None):
    """主檔＋子表 → (land 紀錄 list, {編號: 子表 list})。
    season=None 時依交易日推算季別（批次／本期檔用）。"""
    df = _norm_cols(df_a)
    if '交易標的' not in df.columns:
        return [], {}
    df = df[df['交易標的'].fillna('').str.strip() == '土地']

    records = {}
    for r in df.to_dict('records'):
        rec = parse_land_row(r, season or '_tmp')
        if not rec['serial_number'] or not rec['district'] or not rec['transaction_date']:
            continue
        if season is None:
            s = get_season_from_iso(rec['transaction_date'])
            if not s:
                continue
            rec['source_season'] = s
        records[rec['serial_number']] = rec   # 同檔重複編號留最後一筆

    parcels = parse_parcels(df_land, set(records))
    for sn, rec in records.items():
        plist = parcels.get(sn, [])
        rec['share_type'] = share_type(plist)
        # 罕用字在主檔會變成代碼（'9ab7豬厝段' = 刣豬厝段），子表才是正確的字 → 改用子表的地段
        if plist and (not rec['section'] or re.search(r'[0-9A-Za-z]', rec['section'])):
            rec['section'] = plist[0]['section']
    return list(records.values()), parcels


# ── 寫入 ──────────────────────────────────────────────────────────

def existing_land_serials(serials: list) -> set:
    found = set()
    for chunk in _chunks(serials):
        res = _retry(lambda: supabase.table(LAND_TABLE)
                     .select('serial_number').in_('serial_number', chunk).execute())
        found.update(r['serial_number'] for r in res.data or [])
    return found


def write_land(records: list, parcels: dict, overwrite: bool):
    """寫主表＋子表，回傳 (寫入筆數, 子表筆數, 跳過筆數)。
    overwrite=False：資料庫已有的編號跳過（批次／本期）。"""
    skipped = 0
    if not overwrite:
        seen = existing_land_serials([r['serial_number'] for r in records])
        skipped = sum(1 for r in records if r['serial_number'] in seen)
        records = [r for r in records if r['serial_number'] not in seen]

    written = n_parcels = 0
    for i in range(0, len(records), WRITE_CHUNK):
        chunk = records[i:i + WRITE_CHUNK]
        sns = [r['serial_number'] for r in chunk]
        # 主表 upsert（同編號整列覆寫）→ 子表先刪後寫；子表有外鍵，順序不能反
        _retry(lambda: supabase.table(LAND_TABLE)
               .upsert(chunk, on_conflict='serial_number').execute())
        _retry(lambda: supabase.table(PARCEL_TABLE)
               .delete().in_('serial_number', sns).execute())
        rows = [p for sn in sns for p in parcels.get(sn, [])]
        for j in range(0, len(rows), 500):
            _retry(lambda: supabase.table(PARCEL_TABLE).insert(rows[j:j + 500]).execute())
        written += len(chunk)
        n_parcels += len(rows)

    LAND_STATS['written'] += written
    LAND_STATS['parcels'] += n_parcels
    LAND_STATS['skipped'] += skipped
    return written, n_parcels, skipped


# ── 對外入口 ──────────────────────────────────────────────────────

def process_land_season(session, season: str, dry_run: bool = False) -> int:
    """季檔：下載主檔＋子表，同編號覆寫。回傳寫入（或 dry-run 解析出的）筆數。"""
    print(f'▶ 土地 {season}', end='  ', flush=True)
    df_a = download_csv(session, season, 'd_lvr_land_a.csv')
    if df_a is None:
        print('無資料')
        return 0
    time.sleep(DELAY_SEC)
    df_land = download_csv(session, season, 'd_lvr_land_a_land.csv')
    if df_land is None:
        print('子表下載失敗，整季跳過')
        LAND_STATS['errors'] += 1
        return 0

    records, parcels = build_land(df_a, df_land, season)
    n_parcels = sum(len(v) for v in parcels.values())
    if dry_run:
        print(f'解析 {len(records)} 筆，地號 {n_parcels} 筆（dry-run，未寫入）')
        return len(records)
    written, n_parcels, _ = write_land(records, parcels, overwrite=True)
    print(f'寫入 {written} 筆，地號 {n_parcels} 筆')
    return written


def process_land_frames(df_a, df_land, label: str) -> int:
    """批次／本期：只新增資料庫沒有的編號。回傳新增筆數。"""
    if df_a is None:
        return 0
    if df_land is None:
        print(f'  [警告] {label} 沒有土地子表，土地跳過')
        LAND_STATS['errors'] += 1
        return 0
    records, parcels = build_land(df_a, df_land, season=None)
    written, n_parcels, skipped = write_land(records, parcels, overwrite=False)
    print(f'  土地 {label}：新增 {written} 筆（地號 {n_parcels}），已存在 {skipped} 筆')
    return written


def seasons_from(start: str) -> list:
    """'108S3' → ['108S3', '108S4', '109S1', …, 當季]"""
    y, q = int(start[:3]), int(start[4])
    return [s for s in get_seasons(y) if (int(s[:3]), int(s[4])) >= (y, q)]


def main():
    parser = argparse.ArgumentParser(description='台南市實價登錄土地交易匯入')
    parser.add_argument('--from', dest='start', default=LAND_START_SEASON,
                        help=f'起始季別（預設 {LAND_START_SEASON}）')
    parser.add_argument('--recent', type=int, default=0, help='只重抓最近 N 季＋當季')
    parser.add_argument('--dry-run', action='store_true', help='只解析、不寫資料庫')
    args = parser.parse_args()

    seasons = seasons_from(args.start)
    if args.recent > 0:
        seasons = seasons[-(args.recent + 1):]
    print(f'台南市土地交易匯入：{seasons[0]} ～ {seasons[-1]}（{len(seasons)} 季）'
          f'{"［dry-run］" if args.dry_run else ""}')
    print('=' * 50)

    session = make_session()
    total = 0
    for i, season in enumerate(seasons):
        total += process_land_season(session, season, dry_run=args.dry_run)
        if i < len(seasons) - 1:
            time.sleep(DELAY_SEC)
    print(f'\n✅ 完成：{"解析" if args.dry_run else "寫入"} {total} 筆，'
          f'地號 {LAND_STATS["parcels"]} 筆，失敗季數 {LAND_STATS["errors"]}')


if __name__ == '__main__':
    main()
