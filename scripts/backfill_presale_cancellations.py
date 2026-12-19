"""
一次性回填：把官方預售季檔裡標了解約的件，寫進 presale_cancellations。

背景：PR #27 起排程會把解約件從 transactions 刪掉、沒有保留；改成搬到解約表後，
已經刪掉的那些要從官方季檔重新寫回來。只處理解約件，不新增任何成交資料。

執行路徑：/Users/nuck/AI/RealEstatePrice
執行方式（先跑 supabase/migrations/20261219_presale_cancellations.sql）：
  python3 scripts/backfill_presale_cancellations.py                       # 112S1 起到當季
  python3 scripts/backfill_presale_cancellations.py --seasons 112S3 112S4  # 只跑指定季別
  python3 scripts/backfill_presale_cancellations.py --dry-run             # 只下載、統計，不寫資料庫

可重複執行：解約表以編號為唯一鍵，已在表裡的會略過；成交表裡若還有同編號會一併刪掉。
"""

import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from fetch_history import (  # noqa: E402
    make_session, download_csv, split_df, move_cancelled, get_seasons, DELAY_SEC,
)

# 「解約情形」欄從 112S3 開始有（112S1、112S2 以前的預售季檔拆不出解約件，split_df 會回傳空的）。
# 原本誤寫成 113，112S3、112S4 共 23 筆解約件因此一直沒回填（2026-12-19 補上）
START_YEAR = 112


def main():
    parser = argparse.ArgumentParser(description='回填預售解約件到 presale_cancellations')
    parser.add_argument('--dry-run', action='store_true', help='只下載與統計，不寫資料庫')
    parser.add_argument('--seasons', nargs='+', metavar='季別', help='只跑這些季別，例如 112S3 112S4')
    args = parser.parse_args()

    seasons = args.seasons or get_seasons(START_YEAR)
    print(f'預售解約件回填：{seasons[0]} ～ {seasons[-1]}{"（試跑，不寫資料庫）" if args.dry_run else ""}')
    print('=' * 50)

    session = make_session()
    total = {'found': 0, 'moved': 0, 'inserted': 0, 'deleted': 0}
    for i, season in enumerate(seasons):
        df = download_csv(session, season, 'd_lvr_land_b.csv')
        if df is None:
            print(f'▶ {season}  無資料（多半是當季還沒發布）')
            continue
        _, cancelled = split_df(df, is_presale=True)
        total['found'] += len(cancelled)
        if args.dry_run or cancelled.empty:
            print(f'▶ {season}  解約 {len(cancelled)} 筆')
        else:
            r = move_cancelled(cancelled, season)
            for k in ('moved', 'inserted', 'deleted'):
                total[k] += r[k]
            print(f'▶ {season}  解約 {len(cancelled)} 筆 → 從成交表搬來 {r["moved"]}、'
                  f'直接寫入 {r["inserted"]}、成交表刪除 {r["deleted"]}')
        if i < len(seasons) - 1:
            time.sleep(DELAY_SEC)

    print(f'\n✅ 完成：官方解約 {total["found"]} 筆；從成交表搬來 {total["moved"]}、'
          f'直接寫入 {total["inserted"]}、成交表刪除 {total["deleted"]}')


if __name__ == '__main__':
    main()
