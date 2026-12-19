"""
官網解約清單匯入：把實價登錄官網（lvr.land.moi.gov.tw）匯出的預售解約件，
對到資料庫裡的成交件，再搬到 presale_cancellations。

為什麼需要：開放資料的舊季檔不會補上後來才發生的解約（實測臺南 114/1～115/11 簽約的解約件，
官網 144 筆、開放資料只有 33 筆），漏掉的解約件會一直留在 transactions 被當正常成交。
官網即時查詢才是真實狀態，所以定期從官網匯出（scripts/lvr_export_cancellations.js）再匯入。

執行路徑：/Users/nuck/AI/RealEstatePrice
執行方式：
  # 1. 試算（預設，不寫資料庫）：輸出配對報表 CSV
  python3 scripts/import_live_cancellations.py data/lvr_live_cancellations/*.json

  # 2. 確認報表後正式搬移「唯一命中」的件（ambiguous 的可在報表 chosen_serial 欄填編號後用 --resolve 帶入）
  python3 scripts/import_live_cancellations.py data/lvr_live_cancellations/*.json --apply
  python3 scripts/import_live_cancellations.py data/lvr_live_cancellations/*.json --apply --resolve 報表.csv

配對規則（官網沒有開放資料的編號，只能用欄位比）：
  行政區＋簽約日＋總價（元，官網是精確值）先撈候選；棟號或樓層和官網明確不同的是別戶，直接排除
  （庫裡棟號空白不算衝突），剩下的再用棟號、樓層、面積消歧。
  一筆官網資料最多對一筆成交，一筆成交也只能被一筆官網資料認領；解約表的認領依分數高低，和清單順序無關。
  - already  ：解約表已有（重複匯入不會重複搬）
  - unique   ：成交表裡唯一命中（--apply 會搬）
  - ambiguous：多筆候選分不出來（透天同價、重複申報常見），要人工指定
  - missing  ：庫裡找不到（多半是揭露前就解約、開放資料根本沒有），先不處理；
               備註「同日同價只有不同戶」= 同一天同價還有別戶成交，那戶在官網是有效成交，不能搬
  - partial  ：「部分解約」合約仍有效，不搬

搬移走資料庫函式 move_presale_cancellations()：同一個交易內寫入解約表、刪掉成交表那筆，
保留成交表那筆的所有欄位（含人工回填的總樓層、建案名修正、棟號）。
官網來源的解約件 cancel_source_season 留空（季檔來源才填季別），搬移紀錄另存 CSV 供稽核。
"""

import argparse
import csv
import json
import os
import re
import sys
from collections import defaultdict
from datetime import date, datetime

sys.path.insert(0, os.path.dirname(__file__))
from fetch_history import supabase, _retry  # noqa: E402

PAGE = 1000          # PostgREST 單次最多回傳筆數
RPC_CHUNK = 100      # 每次呼叫搬移函式的筆數
AREA_TOL_PING = 0.06 # 面積比對容差（坪）
LOG_DIR = os.path.join(os.path.dirname(__file__), '..', 'data', 'lvr_live_cancellations')

CN_DIGIT = {'零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}


# ---------------------------------------------------------------- 欄位正規化

def roc_to_iso(s: str):
    """「115/10/01」或「1151007」→ 2026-10-01"""
    s = (s or '').strip()
    m = re.match(r'^(\d{2,3})/(\d{1,2})/(\d{1,2})$', s) or re.match(r'^(\d{3})(\d{2})(\d{2})', s)
    if not m:
        return None
    try:
        return date(int(m.group(1)) + 1911, int(m.group(2)), int(m.group(3))).isoformat()
    except ValueError:
        return None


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


def official_floor(f: str):
    """官網「9/15」→ 9；「全/4」「全部/1」→ '全'"""
    head = (f or '').split('/')[0].strip()
    if head.startswith('全'):
        return '全'
    return int(head) if head.isdigit() else None


def district_of(addr: str):
    m = re.match(r'^(\S{1,3}?區)', addr or '')
    return m.group(1) if m else None


# ---------------------------------------------------------------- 讀官網匯出檔

def load_official(paths: list) -> list:
    rows, seen = [], set()
    for p in paths:
        with open(p, encoding='utf-8') as fh:
            payload = json.load(fh)
        items = payload['rows'] if isinstance(payload, dict) else payload
        for r in items:
            cinfo = (r.get('cinfo') or '').strip()
            if '解約' not in cinfo:
                sys.exit(f'❌ {os.path.basename(p)} 有不是解約件的資料（cinfo={cinfo!r}），'
                         '請確認官網查詢時有勾「預售屋解約註記」。')
            o = {
                'district':    district_of(r.get('a')),
                'sign':        roc_to_iso(r.get('e')),
                'tp':          int(str(r.get('tp') or '0').replace(',', '') or 0),
                'cancel_date': roc_to_iso(cinfo[:7]),
                'cancel_note': cinfo,
                'partial':     '部分解約' in cinfo,
                'project':     (r.get('bn') or '').strip(),
                'unit':        norm_unit(r.get('bu')),
                'unit_raw':    r.get('bu') or '',
                'floor':       official_floor(r.get('f')),
                'floor_raw':   r.get('f') or '',
                'area':        float(r['s']) if str(r.get('s') or '').replace('.', '', 1).isdigit() else None,
                'address':     r.get('a') or '',
                'file':        os.path.basename(p),
            }
            if not (o['district'] and o['sign'] and o['tp'] and o['cancel_date']):
                print(f'  ⚠️ 略過欄位不全的資料：{r.get("a")} {r.get("e")} {r.get("bn")} {r.get("bu")}')
                continue
            key = (o['district'], o['sign'], o['tp'], o['unit'], o['floor_raw'])
            if key in seen:       # 多個匯出檔期間重疊時去重
                continue
            seen.add(key)
            o['key'] = '|'.join(str(x) for x in key)
            rows.append(o)
    return rows


# ---------------------------------------------------------------- 讀資料庫

COLS = 'serial_number,district,transaction_date,total_price,unit_number,floor,building_area_sqm,project_name,source_season'


def fetch_all(table: str, date_from: str, date_to: str, presale_filter: bool) -> list:
    out, start = [], 0
    while True:
        q = supabase.table(table).select(COLS).gte('transaction_date', date_from).lte('transaction_date', date_to)
        if presale_filter:
            q = q.eq('is_presale', True)
        res = _retry(lambda: q.order('serial_number').range(start, start + PAGE - 1).execute())
        data = res.data or []
        out.extend(data)
        if len(data) < PAGE:
            return out
        start += PAGE


def index_by_key(rows: list) -> dict:
    idx = defaultdict(list)
    for r in rows:
        tp = r.get('total_price')
        if tp is None:
            continue
        idx[(r['district'], r['transaction_date'], int(tp))].append(r)
    return idx


# ---------------------------------------------------------------- 配對

def score(o: dict, c: dict) -> dict:
    """候選與官網資料的吻合程度：棟號、樓層、面積"""
    unit_ok = bool(o['unit']) and norm_unit(c.get('unit_number')) == o['unit']
    cf = cn_floor_to_int(c.get('floor'))
    floor_ok = o['floor'] is not None and cf == o['floor']
    area = c.get('building_area_sqm')
    area_ok = (o['area'] is not None and area is not None
               and abs(float(area) * 0.3025 - o['area']) <= AREA_TOL_PING)
    return {'unit': unit_ok, 'floor': floor_ok, 'area': area_ok,
            'pts': unit_ok * 4 + floor_ok * 2 + area_ok * 1}


def contradicts(o: dict, c: dict) -> bool:
    """棟號或樓層和官網明確不同 = 不同戶，不能當候選。
    棟號只到「A棟3號」這層，同一個號不同樓層是不同戶；庫裡空白或解析不出來的不算衝突（部分批次檔沒帶棟號）。
    實例：陶喜琢悅 112/06/28、達麗平實薈‧厚森 115/09/29 都是同日同價賣了兩戶，
    其中一戶在揭露前就解約（開放資料沒有），庫裡剩下的那戶在官網是有效成交。"""
    cu = norm_unit(c.get('unit_number'))
    if o['unit'] and cu and cu != o['unit']:
        return True
    cf = cn_floor_to_int(c.get('floor'))
    return o['floor'] is not None and cf is not None and cf != o['floor']


def match(official: list, tx_idx: dict, cx_idx: dict) -> list:
    results = [{'o': o, 'status': None, 'serial': '', 'cands': [], 'note': ''} for o in official]
    for res in results:
        if res['o']['partial']:
            res['status'], res['note'] = 'partial', '部分解約，合約仍有效'

    def compatible(o, idx):
        """同區、同簽約日、同總價，且棟號樓層不衝突的候選；另回傳被排除的不同戶"""
        same = idx.get((o['district'], o['sign'], o['tp']), [])
        ok = [c for c in same if not contradicts(o, c)]
        return ok, [c for c in same if contradicts(o, c)]

    # 第一輪：解約表已有的（冪等）。依吻合分數由高到低分配，結果和官網清單順序無關
    pairs = []
    for i, res in enumerate(results):
        if res['status']:
            continue
        for c in compatible(res['o'], cx_idx)[0]:
            pairs.append((score(res['o'], c)['pts'], i, c['serial_number']))
    claimed_cx = set()
    for _, i, serial in sorted(pairs, key=lambda x: -x[0]):
        if results[i]['status'] or serial in claimed_cx:
            continue
        claimed_cx.add(serial)
        results[i]['status'], results[i]['serial'] = 'already', serial

    # 第二輪：成交表候選。先處理候選少的，讓唯一命中先認領，剩下的再消歧
    claimed_tx = set()
    pending = [r for r in results if not r['status']]

    def cands_of(res):
        ok, other = compatible(res['o'], tx_idx)
        return [c for c in ok if c['serial_number'] not in claimed_tx], other

    pending.sort(key=lambda r: len(cands_of(r)[0]))
    for res in pending:
        o = res['o']
        cands, other = cands_of(res)
        res['cands'] = cands
        if not cands:
            res['status'] = 'missing'
            if other:
                res['note'] = '同日同價只有不同戶：' + '、'.join(
                    f'{c.get("unit_number") or ""} {c.get("floor") or ""}'.strip() for c in other)
            continue
        scored = sorted(((score(o, c), c) for c in cands), key=lambda x: -x[0]['pts'])
        top_pts = scored[0][0]['pts']
        tops = [x for x in scored if x[0]['pts'] == top_pts]
        if len(tops) > 1:
            res['status'] = 'ambiguous'
            res['note'] = f'{len(tops)} 筆同分候選'
            continue
        s, c = tops[0]
        res['status'], res['serial'] = 'unique', c['serial_number']
        claimed_tx.add(c['serial_number'])
        notes = []
        if not norm_unit(c.get('unit_number')):
            notes.append('庫裡棟號空白')
        if not s['floor'] or not s['area']:
            notes.append(f'樓層{"✓" if s["floor"] else "?"} 面積{"✓" if s["area"] else "✗"}')
        res['note'] = '；'.join(notes)
    return results


# ---------------------------------------------------------------- 報表、搬移

def write_report(results: list, path: str):
    with open(path, 'w', encoding='utf-8-sig', newline='') as fh:
        w = csv.writer(fh)
        w.writerow(['status', 'district', 'sign', 'total_price_wan', 'project', 'unit', 'floor', 'area_ping',
                    'cancel_date', 'cancel_note', 'serial_number', 'note', 'candidates', 'chosen_serial', 'key'])
        for r in sorted(results, key=lambda x: (x['status'], x['o']['sign'])):
            o = r['o']
            cands = '; '.join(
                f'{c["serial_number"]} {c.get("project_name") or ""} {c.get("unit_number") or ""} '
                f'{c.get("floor") or ""} {round(float(c["building_area_sqm"]) * 0.3025, 2) if c.get("building_area_sqm") else ""}坪'
                for c in r['cands']) if r['status'] == 'ambiguous' else ''
            w.writerow([r['status'], o['district'], o['sign'], round(o['tp'] / 10000), o['project'], o['unit_raw'],
                        o['floor_raw'], o['area'], o['cancel_date'], o['cancel_note'], r['serial'], r['note'],
                        cands, '', o['key']])


def load_resolve(path: str) -> dict:
    """人工指定：報表裡 chosen_serial 有填的列 → {key: serial}"""
    out = {}
    with open(path, encoding='utf-8-sig') as fh:
        for row in csv.DictReader(fh):
            if (row.get('chosen_serial') or '').strip():
                out[row['key']] = row['chosen_serial'].strip()
    return out


def apply_moves(to_move: list) -> dict:
    """to_move：[(官網資料, 成交表編號)]。抓成交表整筆欄位＋解約資訊，交給 move_presale_cancellations。"""
    serials = [s for _, s in to_move]
    full = {}
    for i in range(0, len(serials), 200):
        chunk = serials[i:i + 200]
        res = _retry(lambda: supabase.table('transactions').select('*').in_('serial_number', chunk)
                     .eq('is_presale', True).execute())
        for r in res.data or []:
            full[r['serial_number']] = r

    records = []
    for o, s in to_move:
        if s not in full:
            print(f'  ⚠️ 編號 {s} 已不在成交表，略過（{o["project"]} {o["unit_raw"]}）')
            continue
        rec = dict(full[s])
        rec.update({'cancel_date': o['cancel_date'], 'cancel_note': o['cancel_note'],
                    'cancel_source_season': None})
        records.append(rec)

    total = {'moved': 0, 'inserted': 0, 'deleted': 0}
    for i in range(0, len(records), RPC_CHUNK):
        chunk = json.loads(json.dumps(records[i:i + RPC_CHUNK], default=str))
        res = _retry(lambda: supabase.rpc('move_presale_cancellations', {'records': chunk}).execute())
        for k in total:
            total[k] += int((res.data or {}).get(k, 0))
    return total


def main():
    ap = argparse.ArgumentParser(description='官網解約清單 → presale_cancellations')
    ap.add_argument('files', nargs='+', help='lvr_export_cancellations.js 匯出的 JSON 檔')
    ap.add_argument('--apply', action='store_true', help='正式搬移（預設只試算）')
    ap.add_argument('--resolve', help='人工指定編號的報表 CSV（chosen_serial 欄）')
    ap.add_argument('--report', default='lvr_live_import_report.csv', help='試算報表輸出路徑')
    args = ap.parse_args()

    official = load_official(args.files)
    if not official:
        sys.exit('沒有可用的資料')
    d_from = min(o['sign'] for o in official)
    d_to = max(o['sign'] for o in official)
    print(f'官網解約件 {len(official)} 筆（簽約 {d_from}～{d_to}，{len(args.files)} 個檔）')

    tx = fetch_all('transactions', d_from, d_to, presale_filter=True)
    cx = fetch_all('presale_cancellations', d_from, d_to, presale_filter=False)
    print(f'資料庫同期間：預售成交 {len(tx):,} 筆、解約表 {len(cx):,} 筆')

    results = match(official, index_by_key(tx), index_by_key(cx))
    write_report(results, args.report)

    count = defaultdict(int)
    for r in results:
        count[r['status']] += 1
    label = {'already': '解約表已有', 'unique': '成交表唯一命中（會搬）',
             'ambiguous': '多筆候選待指定', 'missing': '庫裡找不到', 'partial': '部分解約（不搬）'}
    for k in ('already', 'unique', 'ambiguous', 'missing', 'partial'):
        print(f'  {label[k]:<16} {count[k]:>5} 筆')
    print(f'報表：{os.path.abspath(args.report)}')

    if not args.apply:
        print('\n（試算模式，沒有寫入資料庫。確認報表後加 --apply 正式搬移）')
        return

    resolved = load_resolve(args.resolve) if args.resolve else {}
    to_move = [(r['o'], r['serial']) for r in results if r['status'] == 'unique']
    used = {s for _, s in to_move}
    for r in results:
        s = resolved.get(r['o']['key'])
        # 只接受報表裡列出的候選，避免手誤填到別戶
        if s and r['status'] == 'ambiguous' and s in {c['serial_number'] for c in r['cands']} and s not in used:
            to_move.append((r['o'], s))
            used.add(s)
    if not to_move:
        print('沒有要搬的件')
        return

    print(f'\n正式搬移 {len(to_move)} 筆 …')
    total = apply_moves(to_move)
    print(f'✅ 從成交表搬來 {total["moved"]}、直接寫入 {total["inserted"]}、成交表刪除 {total["deleted"]}')

    # 稽核紀錄：哪些編號因為哪一筆官網資料被搬
    os.makedirs(LOG_DIR, exist_ok=True)
    log_path = os.path.join(LOG_DIR, f'applied_{datetime.now():%Y%m%d_%H%M%S}.csv')
    with open(log_path, 'w', encoding='utf-8-sig', newline='') as fh:
        w = csv.writer(fh)
        w.writerow(['serial_number', 'district', 'project', 'unit', 'floor', 'sign', 'total_price',
                    'cancel_date', 'cancel_note', 'source_file'])
        for o, s in to_move:
            w.writerow([s, o['district'], o['project'], o['unit_raw'], o['floor_raw'], o['sign'], o['tp'],
                        o['cancel_date'], o['cancel_note'], o['file']])
    print(f'搬移紀錄：{os.path.abspath(log_path)}')


if __name__ == '__main__':
    main()
