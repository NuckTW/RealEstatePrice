"""
預售重複申報清理：同一份預售合約「撤銷重報」後，開放資料兩次申報都保留（編號不同、其他欄位幾乎相同），
預售成交數會重複計算。每組保留「申報書序號最新」那筆，其餘從 transactions 刪除並列入 excluded_serials 黑名單
（黑名單由 BEFORE INSERT 觸發器擋住，fetch_history 重抓季檔時不會再寫回）。

執行路徑：/Users/nuck/AI/RealEstatePrice
前置：先執行 supabase/migrations/20261219_excluded_serials.sql（--apply 才需要）
執行方式：
  # 1. 試算（預設，不寫資料庫）：輸出報表 CSV
  python3 scripts/dedupe_presale_refilings.py

  # 2. 確認報表後正式刪除（只處理官網核對 CSV 裡 decision=apply 的組；刪除前整列備份成 CSV）
  python3 scripts/dedupe_presale_refilings.py --apply

重複組判斷：預售，且行政區＋建案名＋簽約日＋總價＋棟及號（非空）＋樓層＋建物面積（四捨五入到 0.1㎡）全部相同。

保留哪一筆：開放資料的「編號」可以解回申報書序號（例 RPXNMLSJQHHGFHD86CB → B1DH11108080009）：
  編號反轉後第 4、5 碼是縣市、鄉鎮代碼，第 6～16 碼是 11 位數字（民國年月日 7 碼＋當日流水號 4 碼），
  第 i 碼的字母 = 'A' + 數字 + (i - 2)。
  佐證（2026-12-19 核對）：
    - 備註「原申報書序號 B1DD11206200007」之類的號碼，正好是同組另一筆編號解出來的號碼（4 組全中）
    - 官網即時查詢每戶只剩 1 筆，而且一律是申報書序號較新那筆（13 組欄位有差異的都對得上）
  所以保留申報書序號最大（申報日最晚）那筆＝重新申報的有效版本。

官網核對結果放在 data/presale_duplicates/official_check_*.csv：
  - official_rows：官網預售屋查詢該戶的筆數（1 = 官網只剩一筆，確認是重複申報）
  - decision：apply = 處理；hold = 暫緩（例如官網本身也列 2 筆、案子太新官方可能還會更正）
  - 沒核對過的組（之後新出現的）一律不處理：先到官網核對，再補進新的 official_check CSV
"""

import argparse
import csv
import glob
import os
import sys
from collections import defaultdict
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP

sys.path.insert(0, os.path.dirname(__file__))
from fetch_history import supabase, _retry  # noqa: E402

PAGE = 1000          # PostgREST 單次最多回傳筆數
LOOKUP_CHUNK = 200
RPC_CHUNK = 100
OUT_DIR = os.path.join(os.path.dirname(__file__), '..', 'data', 'presale_duplicates')
REFILING_HINTS = ('原序號', '原申報書序號', '原B1', '重報', '重新申報', '撤銷', '徹消')

KEY_COLS = 'id,serial_number,district,project_name,transaction_date,total_price,unit_number,floor,building_area_sqm,notes,address'


# ---------------------------------------------------------------- 編號解碼

def decode_filing(serial: str):
    """開放資料編號 → 申報書序號（不含開頭 B1），例：RPXNMLSJQHHGFHD86CB → DH11108080009。
    解不出來回傳 None。末 11 碼是 民國年月日 7 碼＋流水號 4 碼，可直接比大小。"""
    r = (serial or '')[::-1]
    if len(r) < 17:
        return None
    digits = []
    for i in range(6, 17):
        d = ord(r[i]) - ord('A') - (i - 2)
        if not 0 <= d <= 9:
            return None
        digits.append(str(d))
    return r[4:6] + ''.join(digits)


# ---------------------------------------------------------------- 讀資料庫

def area_key(v):
    """跟 SQL 的 round(numeric, 1) 一致（四捨五入，不用 Python 的銀行家捨入）"""
    if v is None:
        return None
    return str(Decimal(str(v)).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP))


def group_key(r: dict) -> tuple:
    return (r['district'], r['project_name'], r['transaction_date'], r['total_price'],
            r['unit_number'], r['floor'], area_key(r['building_area_sqm']))


def fetch_presale() -> list:
    out, start = [], 0
    while True:
        q = (supabase.table('transactions').select(KEY_COLS)
             .eq('is_presale', True).neq('unit_number', '')   # neq 也會排除 NULL
             .order('id'))
        res = _retry(lambda: q.range(start, start + PAGE - 1).execute())
        data = res.data or []
        out.extend(data)
        if len(data) < PAGE:
            return out
        start += PAGE


def find_groups(rows: list) -> list:
    """回傳重複組（每組 ≥2 筆），組內依申報書序號由新到舊排序"""
    by_key = defaultdict(list)
    for r in rows:
        by_key[group_key(r)].append(r)
    groups = []
    for key, items in by_key.items():
        if len(items) < 2:
            continue
        for r in items:
            r['filing'] = decode_filing(r['serial_number'])
        items.sort(key=lambda r: (r['filing'] is not None, (r['filing'] or '')[2:]), reverse=True)
        groups.append({'key': key, 'rows': items})
    groups.sort(key=lambda g: (g['key'][1] or '', g['key'][4] or '', g['key'][5] or '', g['key'][2] or ''))
    return groups


def fetch_full(serials: list) -> dict:
    full = {}
    for i in range(0, len(serials), LOOKUP_CHUNK):
        chunk = serials[i:i + LOOKUP_CHUNK]
        res = _retry(lambda: supabase.table('transactions').select('*').in_('serial_number', chunk).execute())
        for r in res.data or []:
            full[r['serial_number']] = r
    return full


# ---------------------------------------------------------------- 官網核對結果

def load_official_checks() -> dict:
    """(建案名, 棟及號, 樓層, 簽約日, 總價) → {'official_rows', 'evidence', 'decision', 'decision_note'}；
    多個檔以檔名較新者為準"""
    out = {}
    for path in sorted(glob.glob(os.path.join(OUT_DIR, 'official_check_*.csv'))):
        with open(path, encoding='utf-8-sig') as fh:
            for row in csv.DictReader(fh):
                k = (row['project_name'], row['unit_number'], row['floor'], row['transaction_date'], int(row['total_price']))
                out[k] = {'official_rows': int(row['official_rows']), 'evidence': row['evidence'],
                          'decision': (row.get('decision') or '').strip(),
                          'decision_note': (row.get('decision_note') or '').strip()}
    return out


def plan(groups: list, checks: dict) -> list:
    """每組決定保留哪一筆、要不要處理。回傳每組的決策 dict。"""
    decisions = []
    for n, g in enumerate(groups, 1):
        rows = g['rows']
        district, project, tdate, tp, unit, floor, _ = g['key']
        chk = checks.get((project, unit, floor, tdate, tp))
        keep = rows[0]
        status, why = 'apply', ''
        filings = [r['filing'] for r in rows]
        if None in filings or len({(f or '')[2:] for f in filings}) < len(filings):
            status, why = 'hold', '編號解不出申報書序號或序號相同，請人工判斷'
        elif chk is None:
            status, why = 'hold', '官網尚未核對（請到官網預售屋查詢確認後補進 official_check CSV）'
        elif chk['official_rows'] < 1:
            status, why = 'hold', '官網查無此戶，請人工判斷'
        elif chk['decision'] != 'apply':
            status, why = 'hold', chk['decision_note'] or '官網核對 CSV 未標 decision=apply'
        decisions.append({
            'group': n, 'status': status, 'why': why, 'keep': keep, 'drop': rows[1:], 'rows': rows,
            'official_rows': chk['official_rows'] if chk else '', 'evidence': chk['evidence'] if chk else '',
        })
    return decisions


def has_refiling_hint(notes: str) -> bool:
    return any(h in (notes or '') for h in REFILING_HINTS)


def filing_date(f: str) -> str:
    """DH11108080009 → 111/08/08"""
    if not f:
        return ''
    d = f[2:9]
    return f'{d[:3]}/{d[3:5]}/{d[5:7]}'


def diff_fields(rows: list, full: dict) -> str:
    skip = {'id', 'serial_number', 'created_at', 'filing'}
    recs = [full.get(r['serial_number'], r) for r in rows]
    cols = [c for c in recs[0].keys() if c not in skip]
    return ','.join(c for c in cols if len({str(x.get(c)) for x in recs}) > 1)


# ---------------------------------------------------------------- 輸出

def write_report(decisions: list, full: dict, path: str):
    """每組每筆一列：保留／刪除／暫不處理，附完整欄位（--apply 時這份就是刪除前備份）"""
    base_cols = list(next(iter(full.values())).keys()) if full else []
    head = ['group', 'action', 'filing_no', 'filing_date', 'refiling_note', 'kept_serial',
            'official_rows', 'evidence', 'diff_fields', 'hold_reason']
    with open(path, 'w', encoding='utf-8-sig', newline='') as fh:
        w = csv.writer(fh)
        w.writerow(head + base_cols)
        for d in decisions:
            diffs = diff_fields(d['rows'], full)
            for r in d['rows']:
                is_keep = r is d['keep']
                if d['status'] != 'apply':
                    action = '暫不處理'
                else:
                    action = '保留' if is_keep else '刪除（列入黑名單）'
                rec = full.get(r['serial_number'], r)
                w.writerow([d['group'], action, 'B1' + (r['filing'] or '?'), filing_date(r['filing']),
                            'Y' if has_refiling_hint(rec.get('notes')) else '',
                            '' if is_keep else d['keep']['serial_number'],
                            d['official_rows'], d['evidence'], diffs, d['why']]
                           + [rec.get(c) for c in base_cols])


def print_summary(decisions: list):
    apply = [d for d in decisions if d['status'] == 'apply']
    hold = [d for d in decisions if d['status'] != 'apply']
    n_drop = sum(len(d['drop']) for d in apply)
    print(f'重複組 {len(decisions)} 組；可處理 {len(apply)} 組（刪除 {n_drop} 筆）；暫不處理 {len(hold)} 組')
    for d in decisions:
        k = d['keep']
        mark = '✅' if d['status'] == 'apply' else '⏸'
        print(f"  {mark} {d['group']:>2} {k['project_name']}｜{k['unit_number']} {k['floor']}｜{k['transaction_date']}｜"
              f"{k['total_price'] / 1e4:.0f}萬｜留 {k['serial_number']}（申報 {filing_date(k['filing'])}）"
              f"｜刪 {', '.join(r['serial_number'] for r in d['drop'])}"
              + (f"｜{d['why']}" if d['why'] else ''))


# ---------------------------------------------------------------- 主程式

def main():
    ap = argparse.ArgumentParser(description='預售重複申報清理（保留申報書序號最新那筆）')
    ap.add_argument('--apply', action='store_true', help='正式刪除並列入黑名單（預設只試算）')
    args = ap.parse_args()

    os.makedirs(OUT_DIR, exist_ok=True)
    ts = datetime.now().strftime('%Y%m%d_%H%M%S')

    rows = fetch_presale()
    groups = find_groups(rows)
    print(f'預售成交（有棟及號）{len(rows):,} 筆')
    if not groups:
        print('✅ 沒有重複組')
        return

    decisions = plan(groups, load_official_checks())
    full = fetch_full([r['serial_number'] for d in decisions for r in d['rows']])
    print_summary(decisions)

    if not args.apply:
        path = os.path.join(OUT_DIR, f'plan_{ts}.csv')
        write_report(decisions, full, path)
        print(f'\n試算報表：{os.path.relpath(path)}（未寫入資料庫；確認後加 --apply）')
        return

    # 1. 先備份（整列欄位），備份寫不出來就不刪
    path = os.path.join(OUT_DIR, f'deleted_{ts}.csv')
    write_report(decisions, full, path)
    rel = os.path.relpath(path, os.path.join(os.path.dirname(__file__), '..'))
    print(f'\n已備份：{rel}')

    # 2. 同一個交易內列入黑名單＋刪除（資料庫函式會再檢查保留那筆還在）
    records = [{'serial_number': r['serial_number'], 'kept_serial': d['keep']['serial_number'],
                'reason': 'presale_refiling',
                'note': f"{d['keep']['project_name']} {d['keep']['unit_number']} {d['keep']['floor']}"
                        f"；舊申報 B1{r['filing']}，保留 B1{d['keep']['filing']}；備份 {rel}"}
               for d in decisions if d['status'] == 'apply' for r in d['drop']]
    excluded = deleted = 0
    for i in range(0, len(records), RPC_CHUNK):
        chunk = records[i:i + RPC_CHUNK]
        res = _retry(lambda: supabase.rpc('exclude_transaction_serials', {'records': chunk}).execute())
        excluded += int((res.data or {}).get('excluded', 0))
        deleted += int((res.data or {}).get('deleted', 0))
    print(f'列入黑名單 {excluded} 筆、從 transactions 刪除 {deleted} 筆（預計 {len(records)} 筆）')

    # 3. 驗證：重跑重複組
    left = find_groups(fetch_presale())
    print(f'剩餘重複組：{len(left)} 組' + ('' if not left else '（多半是暫不處理的組）'))


if __name__ == '__main__':
    main()
