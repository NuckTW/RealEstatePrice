"""
build_project_address_map.py
成屋門牌 → 建案名稱 對照表

原理：
  預售屋交屋過戶時，地政士會再申報一次成屋交易，
  notes 帶「預售屋、或土地及建物分件登記案件」，交易日期沿用當年預售簽約日。
  把這筆成屋跟預售交易（有 project_name）配起來，成屋地址截到「號」，
  就得到 門牌號 → 建案名稱。

四層配對（依序，前一層已對到的門牌不再往下）：
  1 精確配對   行政區 + 交易日 + 總價 + 樓層 完全相同
  2 放寬配對   行政區 + 樓層 + 土地持分面積相同，且（同日、或總價 ±1%、或 90 天內且總價 ±10%）
               以第 1 層為標準答案驗證：誤配到別的建案約 0.1%
  3 同路段擴散 同路段巷弄 + 同完工日（≈ 同一張使照）+ 同總樓層，且已知門牌全指向同一建案
               留一法驗證準確率 99.8%
  4 同區擴散   同行政區 + 同完工日 + 同總樓層，同上（準確率 99.6%，信心最多給「中」）

產出（皆為 UTF-8 BOM，Excel 可直接開）：
  data/project_address_map.csv  每個門牌號一列
  data/project_summary.csv      每個建案一列（含門牌清單）
加 --write 時，另外整表同步到 Supabase 的 project_address_map（網站成屋標記用）：
  以「去樓層原始地址 + 行政區」為鍵 upsert，本次沒產出的舊列會刪掉。
  資料表要先用 supabase/migrations/20261207_project_address_map.sql 建好。

執行方式：
  python3 scripts/build_project_address_map.py           # 只產 CSV
  python3 scripts/build_project_address_map.py --write   # 產 CSV ＋ 寫入資料表
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict

from dotenv import load_dotenv
from supabase import create_client

sys.stdout.reconfigure(line_buffering=True)
ROOT = os.path.join(os.path.dirname(__file__), '..')
load_dotenv(os.path.join(ROOT, '.env.local'))
sb = create_client(os.environ['NEXT_PUBLIC_SUPABASE_URL'], os.environ['SUPABASE_SERVICE_ROLE_KEY'])

PRESALE_NOTE = '預售屋、或土地及建物分件'
OUT_MAP = os.path.join(ROOT, 'data', 'project_address_map.csv')
OUT_SUMMARY = os.path.join(ROOT, 'data', 'project_summary.csv')
FIELDS = ('district, address, transaction_date, total_price, floor, total_floors, '
          'land_area_sqm, rooms, building_type, completion_date')
TIER_LABEL = {1: '精確配對', 2: '放寬配對', 3: '同路段擴散', 4: '同區擴散'}
# 跟網站成屋標記（src/lib/queries/map.ts）完全相同的「去樓層」規則，location_key 才 JOIN 得起來
SITE_LOC_RE = re.compile(r'[0-9零一二三四五六七八九十百千]+樓.*$')
TABLE = 'project_address_map'


def rpc_keyset(select: str, where: str, page: int = 10000) -> list[dict]:
    """execute_query 只收 SELECT；大表用 keyset 分頁（id > 上一頁最後一筆），OFFSET 越翻越慢會觸發 statement timeout"""
    rows: list[dict] = []
    last = None
    while True:
        cond = where + (f" AND id > '{last}'" if last else '')
        sql = f'SELECT id, {select} FROM transactions WHERE {cond} ORDER BY id LIMIT {page}'
        data = sb.rpc('execute_query', {'query_text': sql}).execute().data or []
        rows.extend(data)
        if len(data) < page:
            return rows
        last = data[-1]['id']


# ------------------------------------------------------------
# 地址正規化
# ------------------------------------------------------------
RE_DISTRICT_HEAD = re.compile(r'^[一-鿿]{1,3}區')
# 里名／鄰：只在後面接著路、街、大道時才拿掉，避免鄉間「XX里5號」這種純里門牌被併在一起
RE_LI_LIN = re.compile(r'^(臺南市[一-鿿]{1,3}區)[一-鿿]{1,3}里(?:\d+鄰)?(?=[^號]*?(?:路|街|大道))')
RE_DOOR = re.compile(r'^(.*?\d+(?:之\d+)?號)')
RE_BASE = re.compile(r'^(.*?)\d+(?:之\d+)?號$')  # 門牌號去掉號碼 = 路段巷弄


def door_key(address: str | None, district: str | None) -> str | None:
    """完整門牌（含樓層）→ 正規化後的「號」級鍵；無法解析回傳 None"""
    if not address:
        return None
    a = unicodedata.normalize('NFKC', address).strip()  # 全形數字、英文 → 半形
    a = re.sub(r'\s+', '', a).replace('台南市', '臺南市')
    # 補前綴：裸路名補「臺南市+行政區」，只有行政區開頭補「臺南市」
    if not a.startswith('臺南市'):
        if RE_DISTRICT_HEAD.match(a):
            a = '臺南市' + a
        elif district:
            a = '臺南市' + district + a
    a = RE_LI_LIN.sub(r'\1', a)
    m = RE_DOOR.match(a)
    return m.group(1) if m else None


# ------------------------------------------------------------
# 建案名稱正規化（大小寫、空白、標點、台/臺、二期/2期 視為同案）
# ------------------------------------------------------------
CN_NUM = {'一': '1', '二': '2', '三': '3', '四': '4', '五': '5', '六': '6', '七': '7', '八': '8', '九': '9', '十': '10'}


def name_norm(s: str) -> str:
    s = unicodedata.normalize('NFKC', s.strip())
    s = re.sub(r'\s+', '', s).replace('台', '臺')
    for ch in '．。·‧・':
        s = s.replace(ch, '.')
    s = s.replace('，', ',').replace('、', ',')
    s = re.sub(r'[-－—–_]', '', s)  # 「華屋-有樂事8」=「華屋有樂事8」
    s = re.sub(r'([一二三四五六七八九十])期', lambda m: CN_NUM[m.group(1)] + '期', s)  # 二期 = 2期
    return s.casefold()


def is_garbled(s: str) -> bool:
    """原始資料偶有罕用字轉碼失敗變成 ? 或 U+FFFD，顯示名稱避開這種寫法"""
    return '?' in s or '�' in s


# ------------------------------------------------------------
# 小工具
# ------------------------------------------------------------
def to_f(x) -> float | None:
    return float(x) if x not in (None, '') else None


def to_d(s: str | None) -> dt.date | None:
    return dt.date.fromisoformat(s) if s else None


def roc_ym(v: str | None) -> str:
    """民國 yyyMMdd → 'yyy/MM'"""
    if not v or not re.fullmatch(r'\d{6,7}', v):
        return ''
    return f'{v[:-4]}/{v[-4:-2]}'


def mode(values):
    vals = [v for v in values if v not in (None, '')]
    return Counter(vals).most_common(1)[0][0] if vals else ''


def relaxed_ok(h: dict, p: dict) -> bool:
    """第 2 層放寬規則（呼叫前已確認 行政區、樓層、土地持分面積 相同）"""
    if h['total_floors'] and p['total_floors'] and h['total_floors'] != p['total_floors']:
        return False
    if h['rooms'] is not None and p['rooms'] is not None and h['rooms'] != p['rooms']:
        return False
    hd, pd_ = to_d(h['transaction_date']), to_d(p['transaction_date'])
    if not hd or not pd_ or not h['total_price'] or not p['total_price']:
        return False
    days = abs((hd - pd_).days)
    price_diff = abs(h['total_price'] / p['total_price'] - 1)
    # 同日但總價不同：多為車位另計或坪數找補；總價相同但日期不同：多為換約、轉讓
    return days == 0 or price_diff <= 0.01 or (days <= 90 and price_diff <= 0.10)


def main(write: bool = False) -> None:
    print('撈取預售與成屋…')
    pre = rpc_keyset(FIELDS + ', project_name', 'is_presale AND project_name IS NOT NULL')
    homes = rpc_keyset(
        FIELDS + f", (COALESCE(notes,'') LIKE '%{PRESALE_NOTE}%') pre",
        "NOT is_presale AND transaction_target LIKE '%建物%'",
    )
    print(f'  預售 {len(pre):,} 筆、成屋 {len(homes):,} 筆')

    # ---------- 建案名稱：合併同案異寫，挑顯示名稱 ----------
    variant_cnt: dict[str, Counter] = defaultdict(Counter)
    for p in pre:
        variant_cnt[name_norm(p['project_name'])][p['project_name']] += 1
    display = {k: max(c, key=lambda v: (not is_garbled(v), c[v], -len(v))) for k, c in variant_cnt.items()}
    # 亂碼寫法另外對到乾淨寫法：「良勳森?」與「良勳森悅」正規化後不同，用 ? 當萬用字元找唯一對應
    clean_keys = [k for k in display if not is_garbled(k)]
    alias: dict[str, str] = {}
    for k in display:
        if is_garbled(k):
            pat = re.compile('^' + re.escape(k).replace(r'\?', '.').replace('�', '.') + '$')
            hits = [ck for ck in clean_keys if pat.match(ck)]
            if len(hits) == 1:
                alias[k] = hits[0]

    def canon(pn: str) -> str:
        k = name_norm(pn)
        return alias.get(k, k)

    proj_addr: dict[str, Counter] = defaultdict(Counter)  # 建案 → 預售登記地址
    for p in pre:
        p['pj'] = canon(p['project_name'])
        if p['address']:
            proj_addr[p['pj']][p['address']] += 1

    # ---------- 每個門牌的屬性（完工日、樓層、型態、交易筆數）----------
    attr: dict[str, dict] = defaultdict(lambda: {'d': None, 'cd': Counter(), 'tf': Counter(), 'bt': Counter(),
                                                 'n': 0, 'resale': 0, 'last': ''})
    for h in homes:
        h['k'] = door_key(h['address'], h['district'])
        if not h['k']:
            continue
        a = attr[h['k']]
        a['d'] = h['district']
        a['n'] += 1
        a['resale'] += 0 if h['pre'] else 1
        a['last'] = max(a['last'], h['transaction_date'] or '')
        if h['completion_date']:
            a['cd'][h['completion_date']] += 1
        if h['total_floors']:
            a['tf'][h['total_floors']] += 1
        a['bt'][(h['building_type'] or '').split('(')[0]] += 1

    def top(c: Counter):
        return c.most_common(1)[0][0] if c else None

    # assign：門牌 → {'tier', 'votes': Counter(建案→票), 'support': 佐證數}
    assign: dict[str, dict] = {}
    note_homes = [h for h in homes if h['pre'] and h['k']]

    # ---------- 第 1 層：精確配對 ----------
    exact = defaultdict(list)
    for p in pre:
        key4 = (p['district'], p['transaction_date'], p['total_price'], p['floor'])
        if None not in key4:
            exact[key4].append(p)
    t1_hids = set()
    for h in note_homes:
        key4 = (h['district'], h['transaction_date'], h['total_price'], h['floor'])
        ps = exact.get(key4) if None not in key4 else None
        if not ps:
            continue
        t1_hids.add(h['id'])
        projects = {p['pj'] for p in ps}
        a = assign.setdefault(h['k'], {'tier': 1, 'votes': Counter(), 'support': 0})
        for pj in projects:  # 跨多個建案時票數平均分，避免同日同價碰撞灌票
            a['votes'][pj] += 1 / len(projects)
        a['support'] += 1
    print(f'  第 1 層 精確配對：成屋 {len(t1_hids):,} 筆 → 門牌 {len(assign):,} 個')

    # ---------- 第 2 層：放寬配對（只補第 1 層沒有的門牌）----------
    by_land = defaultdict(list)
    for p in pre:
        la = to_f(p['land_area_sqm'])
        if la:
            by_land[(p['district'], p['floor'], round(la, 2))].append(p)
    t2 = 0
    for h in note_homes:
        if h['id'] in t1_hids or (h['k'] in assign and assign[h['k']]['tier'] == 1):
            continue
        la = to_f(h['land_area_sqm'])
        if not la:
            continue
        projects = {p['pj'] for p in by_land.get((h['district'], h['floor'], round(la, 2)), []) if relaxed_ok(h, p)}
        if len(projects) != 1:  # 沒候選或候選跨建案都不採用
            continue
        a = assign.setdefault(h['k'], {'tier': 2, 'votes': Counter(), 'support': 0})
        a['votes'][projects.pop()] += 1
        a['support'] += 1
        t2 += 1
    print(f'  第 2 層 放寬配對：成屋 {t2:,} 筆 → 新門牌 {sum(1 for a in assign.values() if a["tier"] == 2):,} 個')

    # ---------- 第 3、4 層：同使照擴散 ----------
    # 種子只用第 1、2 層主建案占比 ≥90% 的門牌，擴散出來的門牌不再當種子（避免連鎖誤傳）
    seeds = {}
    for k, a in assign.items():
        pj, v = a['votes'].most_common(1)[0]
        if v / sum(a['votes'].values()) >= 0.9:
            seeds[k] = pj

    def spread(tier: int, group_of) -> int:
        groups = defaultdict(list)
        for k in attr:
            g = group_of(k)
            if g:
                groups[g].append(k)
        added = 0
        for ks in groups.values():
            seed_pj = Counter(seeds[k] for k in ks if k in seeds)
            if len(seed_pj) != 1:  # 沒有種子或種子指向不同建案（分期案常同日領使照）→ 不擴散
                continue
            pj, n_seed = seed_pj.most_common(1)[0]
            for k in ks:
                if k not in assign:
                    assign[k] = {'tier': tier, 'votes': Counter({pj: 1}), 'support': n_seed}
                    added += 1
        return added

    def g_road(k):
        a = attr[k]
        cd, tf, m = top(a['cd']), top(a['tf']), RE_BASE.match(k)
        return (a['d'], m.group(1), cd, tf) if cd and tf and m else None

    def g_district(k):
        a = attr[k]
        cd, tf = top(a['cd']), top(a['tf'])
        return (a['d'], cd, tf) if cd and tf else None

    print(f'  第 3 層 同路段擴散：新門牌 {spread(3, g_road):,} 個')
    print(f'  第 4 層 同區擴散：新門牌 {spread(4, g_district):,} 個')

    # ---------- 輸出門牌對照 ----------
    map_rows = []
    for k, a in assign.items():
        ranked = a['votes'].most_common()
        pj, v = ranked[0]
        share = v / sum(a['votes'].values())
        at = attr[k]
        btype = top(at['bt']) or ''
        n, tier = a['support'], a['tier']
        # 信心：
        #   第 1、2 層：主建案占比 ≥90% 且（佐證 ≥2 筆或為透天，透天一戶一號本來就只會配到 1 筆）→ 高；
        #              占比 ≥75%（或大樓只配到 1 筆）→ 中；占比 <75% → 低
        #   第 3 層：同使照的已知門牌 ≥2 個 → 高，否則 中
        #   第 4 層：一律 中
        if tier in (1, 2):
            conf = '高' if share >= 0.9 and (n >= 2 or btype == '透天厝') else ('中' if share >= 0.75 else '低')
        elif tier == 3:
            conf = '高' if n >= 2 else '中'
        else:
            conf = '中'
        map_rows.append({
            '行政區': at['d'] or '',
            '門牌號': k,
            '建案名稱': display[pj],
            '信心': conf,
            '配對方式': TIER_LABEL[tier],
            '佐證數': n,  # 第 1、2 層：配到的成屋筆數；第 3、4 層：同使照的已知門牌數
            '主建案占比': f'{share:.0%}',
            '其他候選建案': '、'.join(display[p] for p, _ in ranked[1:]),
            '完工年月': roc_ym(top(at['cd'])),
            '總樓層': top(at['tf']) or '',
            '建物型態': btype,
            '成屋交易筆數': at['n'],
            '非預售交屋筆數': at['resale'],  # 建商完工後賣的餘屋＋轉售
            '最近成交日': at['last'],
            '預售登記地址': top(proj_addr[pj]) or '',
        })
    map_rows.sort(key=lambda r: (r['行政區'], r['建案名稱'], r['門牌號']))
    write_csv(OUT_MAP, map_rows)

    # ---------- 輸出建案彙總（只採用 信心=高/中 的門牌，低信心門牌另列）----------
    proj: dict[str, dict] = defaultdict(lambda: {'d': Counter(), 'keys': [], 'conflict': [], 'tier': Counter(),
                                                 'n': 0, 'resale': 0, 'cd': [], 'tf': []})
    for r in map_rows:
        p = proj[r['建案名稱']]
        if r['信心'] == '低':
            p['conflict'].append(r['門牌號'])
            continue
        p['d'][r['行政區']] += 1
        p['keys'].append(r['門牌號'])
        p['tier'][r['配對方式']] += 1
        p['n'] += r['成屋交易筆數']
        p['resale'] += r['非預售交屋筆數']
        p['cd'].append(r['完工年月'])
        p['tf'].append(r['總樓層'])
    sum_rows = []
    for name, p in proj.items():
        if not p['keys']:
            continue
        district = p['d'].most_common(1)[0][0]
        prefix = '臺南市' + district
        sum_rows.append({
            '行政區': district,
            '建案名稱': name,
            '門牌數': len(p['keys']),
            '精確配對門牌': p['tier']['精確配對'],
            '放寬配對門牌': p['tier']['放寬配對'],
            '擴散門牌': p['tier']['同路段擴散'] + p['tier']['同區擴散'],
            '完工年月': mode(p['cd']),
            '總樓層': mode(p['tf']),
            '成屋交易筆數': p['n'],
            '非預售交屋筆數': p['resale'],
            # 門牌清單省略「臺南市X區」前綴，方便閱讀
            '門牌清單': '、'.join(sorted(k.replace(prefix, '') for k in p['keys'])),
            '低信心門牌': '、'.join(p['conflict']),
        })
    sum_rows.sort(key=lambda r: (r['行政區'], r['建案名稱']))
    write_csv(OUT_SUMMARY, sum_rows)

    # ---------- 摘要 ----------
    conf_cnt = Counter(r['信心'] for r in map_rows)
    tier_cnt = Counter(r['配對方式'] for r in map_rows)
    print(f'\n門牌 {len(map_rows):,} 個（高 {conf_cnt["高"]:,}／中 {conf_cnt["中"]:,}／低 {conf_cnt["低"]:,}），建案 {len(sum_rows):,} 個')
    print('  依配對方式：' + '、'.join(f'{t} {tier_cnt[t]:,}' for t in TIER_LABEL.values()))
    usable = {r['門牌號'] for r in map_rows if r['信心'] != '低'}
    cov = defaultdict(lambda: [0, 0])
    for h in homes:
        bt = (h['building_type'] or '').split('(')[0]
        if bt in ('住宅大樓', '華廈', '透天厝', '公寓'):
            cov[bt][0] += 1
            cov[bt][1] += h['k'] in usable
    print('  成屋交易覆蓋率（高＋中）：' + '、'.join(f'{bt} {c[1] / c[0]:.0%}' for bt, c in cov.items()))
    print(f'→ {os.path.relpath(OUT_MAP, ROOT)}\n→ {os.path.relpath(OUT_SUMMARY, ROOT)}')

    if write:
        sync_table(homes, map_rows)


def sync_table(homes: list[dict], map_rows: list[dict]) -> None:
    """整表同步到 project_address_map：一個門牌號可能有多種原始寫法（全形、帶里名、裸路名），逐一展開"""
    by_door = {r['門牌號']: r for r in map_rows}
    rows: dict[tuple[str, str], dict] = {}
    run_at = dt.datetime.now(dt.timezone.utc).isoformat()
    for h in homes:
        r = by_door.get(h['k'])
        if not r or not h['district'] or not h['address']:
            continue
        loc = SITE_LOC_RE.sub('', h['address'], count=1)
        rows.setdefault((loc, h['district']), {
            'location_key': loc,
            'district': h['district'],
            'door_key': r['門牌號'],
            'project_name': r['建案名稱'],
            'confidence': r['信心'],
            'method': r['配對方式'],
            'evidence': r['佐證數'],
            'alt_projects': r['其他候選建案'] or None,
            'updated_at': run_at,
        })
    batch = list(rows.values())
    print(f'\n寫入 {TABLE}：{len(batch):,} 列（門牌 {len(by_door):,} 個展開成原始地址寫法）')
    for i in range(0, len(batch), 500):
        sb.table(TABLE).upsert(batch[i:i + 500], on_conflict='location_key,district').execute()
    # upsert 全部成功後才刪舊列（本次沒產出的地址，例如資料修正後不再成立的配對）
    stale = sb.table(TABLE).delete(count='exact').lt('updated_at', run_at).execute()
    print(f'  完成，刪除過期列 {stale.count or 0:,} 筆')


def write_csv(path: str, rows: list[dict]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description='成屋門牌 → 建案名稱 對照表')
    ap.add_argument('--write', action='store_true', help='同步寫入 Supabase 的 project_address_map 資料表')
    main(write=ap.parse_args().write)
