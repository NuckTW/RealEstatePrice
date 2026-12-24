"""
在售建案判斷與定位（第 1 期：預售備查案＋備查案完工後的新成屋）
讀 presale_projects、transactions 等既有表 → 算出每案的銷售狀態、工程狀態與位置 → 寫入 sales_projects

執行方式（在專案根目錄）：
  python3 scripts/build_sales_projects.py            # 試算：只印統計，不寫入
  python3 scripts/build_sales_projects.py --write    # 寫入（只更新有變動的列）
  python3 scripts/build_sales_projects.py --regeo    # 全部重新定位（市府地號檔一年更新一次）
  python3 scripts/build_sales_projects.py --parcel-dir <資料夾>   # 地號檔下載後留在本機重複使用

前置：supabase/migrations/20261224_sales_projects.sql
排程：.github/workflows/scraper.yml 每旬匯入實價登錄後執行

判斷規則（門檻集中在下方常數）：
  未完工（沒有第一次登記日）
    sold_out    預售申報成交 ≥ 95% 戶數
    presale     近 6 個月有成交＝高信心；6–12 個月＝中信心
    new_filing  備查一年內、還沒有成交
    unsure      其餘（超過一年沒有成交）
  已完工
    sold_out    預售＋完工後首售 ≥ 95% 戶數
    new_house   近 6 個月仍有預售申報或完工後首售；或完工不到 6 個月且備查的銷售期還沒結束（低信心）
    unsure      完工 2 年內、沒有近期成交
    closed      完工超過 2 年、沒有近期成交（不顯示）
⚠️ 實價登錄沒有賣方欄位。「完工後首售」＝以成屋成交、該戶之前沒有任何成交紀錄、也不是預售交屋的
   重複申報 → 只能推估是建商賣的，不是官方資料。
⚠️ 人工確認在 sales_project_reviews，這支程式不讀也不寫那張表。
"""

from __future__ import annotations

import argparse
import csv
import io
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone

import requests
from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(__file__))
from builder_utils import roc_to_date  # noqa: E402

load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env.local'))
supabase = create_client(os.environ['NEXT_PUBLIC_SUPABASE_URL'], os.environ['SUPABASE_SERVICE_ROLE_KEY'])

# ── 門檻 ─────────────────────────────────────────────────────
SOLD_OUT_RATIO = 0.95      # 地主戶、保留戶也算在戶數裡，所以不要求 100%
RECENT_DAYS = 183          # 「近 6 個月」
YEAR_DAYS = 365
CLOSED_DAYS = 730          # 完工超過 2 年又沒有近期成交 → 不列入
MAX_UNITS = 3000           # 備查戶數偶有誤植（例：把門牌或面積填進來），超過視為沒填
OVERSOLD_RATIO = 1.1       # 光是預售申報就超過戶數一成以上 → 戶數填錯（例：填 3 戶、賣了 30 戶），視為戶數不明
REG_LAG_DAYS = 150         # 建築完成日 → 第一次登記日：實測中位 43 天、95% 在 88 天內，放寬到 150 天

# 臺南市宗地地號屬性資料（每筆地號的中心點經緯度，政府資料開放授權條款第 1 版），一年一版
PARCEL_DATASET = 'https://data.gov.tw/api/v2/rest/dataset/179440'
UA = {'User-Agent': 'Mozilla/5.0 (tainan-realestate-ai data fetcher)'}
HANDOVER = '預售屋、或土地及建物分件登記'   # 預售交屋過戶的重複申報註記

DISTRICTS = {
    '中西區', '東區', '南區', '北區', '安平區', '安南區', '永康區', '歸仁區', '新化區', '左鎮區', '玉井區', '楠西區',
    '南化區', '仁德區', '關廟區', '龍崎區', '官田區', '麻豆區', '佳里區', '西港區', '七股區', '將軍區', '學甲區',
    '北門區', '新營區', '後壁區', '白河區', '東山區', '六甲區', '下營區', '柳營區', '鹽水區', '善化區', '大內區',
    '山上區', '新市區', '安定區',
}


def query(sql: str) -> list[dict]:
    return supabase.rpc('execute_query', {'query_text': sql.strip()}).execute().data or []


def fetch_all(table: str, columns: str, order: str) -> list[dict]:
    """PostgREST 單次最多 1000 筆 → 分頁讀完；要有固定排序，分頁才不會漏列或重複"""
    out, start = [], 0
    while True:
        rows = supabase.table(table).select(columns).order(order).range(start, start + 999).execute().data or []
        out += rows
        if len(rows) < 1000:
            return out
        start += 1000


def to_date(v) -> date | None:
    return date.fromisoformat(str(v)[:10]) if v else None


# ── 銷售期間 ─────────────────────────────────────────────────

def parse_period(raw: str | None) -> tuple[date | None, date | None, bool]:
    """
    「自售:無;代銷:1130924~1180630;」→ (2024-09-24, 2029-06-30, False)
    「自售:1100710~自完售止;」→ (2021-07-10, None, True)；第三個值＝賣到完為止
    """
    s = unicodedata.normalize('NFKC', raw or '')
    starts, ends, open_ended = [], [], bool(re.search(r'完|售止|無銷售期限', s))
    for a, b in re.findall(r'(\d{7})\s*~\s*(\d{7})?', s):
        if d := roc_to_date(a):
            starts.append(d)
        if d := roc_to_date(b):
            ends.append(d)
        elif not b:
            open_ended = True
    return (min(starts) if starts else None), (max(ends) if ends else None), open_ended


# ── 路名（完工後成屋與備查案比對用）─────────────────────────

_ROAD = re.compile(r'^(.+?(?:路|街|大道)(?:[一二三四五六七八九十]段)?(?:\d+巷)?(?:\d+弄)?)')


def road_key(address: str | None, district: str) -> str | None:
    """「臺南市歸仁區保大路二段170巷12號」→「保大路二段170巷」；取不出路名回 None"""
    s = unicodedata.normalize('NFKC', address or '').replace('台南市', '臺南市')
    s = re.sub(r'\s+', '', s).replace('臺南市', '').replace(district, '', 1)
    s = re.sub(r'^[一-鿿]{1,4}[里村](?=[一-鿿])', '', s)
    s = re.sub(r'(\d)段', lambda m: '零一二三四五六七八九'[int(m.group(1))] + '段', s)
    m = _ROAD.match(s)
    return m.group(1) if m else None


# ── 地號定位 ─────────────────────────────────────────────────

_LOT = re.compile(r'^(.+?段(?:[^\d]+?小段)?)(\d+)(?:-(\d+))?(?:地號|$)')


def parse_lot(raw: str | None, district: str) -> tuple[str, int, int] | None:
    """「永康段1139-5地號」→ ('永康段', 1139, 5)"""
    s = re.sub(r'\s+', '', unicodedata.normalize('NFKC', raw or '')).replace(district, '', 1)
    m = _LOT.match(s)
    return (m.group(1), int(m.group(2)), int(m.group(3) or 0)) if m else None


def parcel_urls() -> dict[str, str]:
    r = requests.get(PARCEL_DATASET, headers=UA, timeout=30)
    r.raise_for_status()
    body = r.json()
    urls = {}
    for x in body.get('result', body).get('distribution') or []:
        m = re.search(r'臺南市(\S+?區)地籍', x.get('resourceDescription') or '')
        if m and (x.get('resourceFormat') or '').upper() == 'CSV':
            urls[m.group(1)] = x['resourceDownloadUrl']
    return urls


def load_parcels(district: str, url: str, wanted: set[tuple[str, int, int]], cache_dir: str | None) -> dict:
    """
    下載一個行政區的地號檔，只留下用得到的：
      exact   指定地號的座標
      parent  同母號（1139-x）的座標清單：分割、合併後原地號會消失，用鄰近子號代替
      section 地段的座標總和與筆數（算地段中心）
    """
    path = os.path.join(cache_dir, f'{district}.csv') if cache_dir else None
    if path and os.path.exists(path):
        text = open(path, encoding='utf-8-sig').read()
    else:
        r = requests.get(url, headers=UA, timeout=90)
        r.raise_for_status()
        text = r.content.decode('utf-8-sig', errors='replace')
        if path:
            with open(path, 'w', encoding='utf-8') as fh:
                fh.write(text)

    sections = {s for s, _, _ in wanted}
    parents = {(s, a) for s, a, _ in wanted}
    exact, parent, section = {}, defaultdict(list), defaultdict(lambda: [0.0, 0.0, 0])
    n = 0
    for row in csv.DictReader(io.StringIO(text)):
        n += 1
        sec = (row.get('地段名') or '').strip()
        if sec not in sections:
            continue
        m = re.match(r'(\d+)(?:-(\d+))?$', (row.get('地號') or '').strip())
        try:
            lat, lon = float(row['緯度']), float(row['經度'])
        except (KeyError, TypeError, ValueError):
            continue
        if not m or not (22.5 < lat < 23.6 and 119.8 < lon < 120.8):
            continue
        a, b = int(m.group(1)), int(m.group(2) or 0)
        if (sec, a, b) in wanted:
            exact[(sec, a, b)] = (lat, lon)
        if (sec, a) in parents:
            parent[(sec, a)].append((b, lat, lon))
        acc = section[sec]
        acc[0] += lat
        acc[1] += lon
        acc[2] += 1
    if n < 100:
        raise ValueError(f'{district} 地號檔只有 {n} 列，內容可能不對')
    return {'exact': exact, 'parent': parent, 'section': section}


def locate(lot: tuple[str, int, int] | None, parcels: dict | None, road: tuple | None):
    """回傳 (lat, lon, 精度)；依序：地號 → 同母號鄰近地號 → 路段代表點 → 地段中心"""
    if lot and parcels:
        if lot in parcels['exact']:
            return (*parcels['exact'][lot], 'parcel')
        near = parcels['parent'].get((lot[0], lot[1]))
        if near:
            _, lat, lon = min(near, key=lambda x: abs(x[0] - lot[2]))   # 子號最接近的那筆
            return lat, lon, 'parcel_near'
    if road:
        return (*road, 'road')
    if lot and parcels and parcels['section'][lot[0]][2]:
        la, lo, n = parcels['section'][lot[0]]
        return la / n, lo / n, 'section'
    return None, None, None


# ── 狀態判斷 ─────────────────────────────────────────────────

def roc(d: date | None) -> str:
    return f'{d.year - 1911}/{d.month}/{d.day}' if d else '—'


def judge(c: dict, today: date) -> tuple[str, str, str]:
    """回傳 (狀態, 信心, 依據)；c 的欄位見 main()"""
    units, sold, after = c['total_units'], c['sold_presale'], c['first_sales_after']
    last, last_first = c['last_presale_date'], c['last_first_sale']
    done = c['first_reg_date']
    age = lambda d: (today - d).days if d else None   # noqa: E731

    total_sold = sold + (after if done else 0)
    if units and total_sold >= SOLD_OUT_RATIO * units:
        if sold < SOLD_OUT_RATIO * units and total_sold > max(OVERSOLD_RATIO * units, units + 1):
            # 完工後的成交比剩下的戶數還多：同路段鄰近期別的門牌可能被算進來了
            return 'sold_out', 'low', f'預售成交 {sold}/{units} 戶，完工後同路段推估首售 {after} 戶（超過剩餘戶數，可能含鄰近期別）'
        extra = f'（含完工後推估首售 {after} 戶）' if done and after else ''
        return 'sold_out', 'medium', f'已申報成交 {min(total_sold, units)}/{units} 戶{extra}'

    if done:
        recent = [d for d in (last, last_first) if d and age(d) <= RECENT_DAYS]
        if recent:
            what = '完工後推估首售' if last_first and max(recent) == last_first else '預售申報'
            n6 = c['first_sales_6m']
            conf = 'medium' if n6 >= 2 or (last and age(last) <= RECENT_DAYS) else 'low'
            return 'new_house', conf, f'{roc(done)} 完工登記，最近一筆{what}在 {roc(max(recent))}'
        end = c['selling_end']
        if age(done) <= RECENT_DAYS and (c['open_ended'] or (end and end >= today)):
            until = '賣到完為止' if c['open_ended'] else f'到 {roc(end)}'
            return 'new_house', 'low', f'{roc(done)} 剛完工登記，備查的銷售期{until}，近 6 個月還沒有成交申報'
        if age(done) <= CLOSED_DAYS:
            return 'unsure', 'low', f'{roc(done)} 完工登記，近 6 個月沒有成交申報，無法確認是否還有餘屋'
        return 'closed', 'low', f'{roc(done)} 完工登記，超過 2 年且沒有近期成交'

    if last and age(last) <= RECENT_DAYS:
        return 'presale', 'high', f'最近成交 {roc(last)}'
    if last and age(last) <= YEAR_DAYS:
        return 'presale', 'medium', f'最近成交 {roc(last)}，已超過 6 個月沒有新成交'
    if not last and c['declare_date'] and age(c['declare_date']) <= YEAR_DAYS:
        start = c['selling_start']
        when = f'預定 {roc(start)} 開賣' if start and start > today else '尚無成交申報'
        return 'new_filing', 'medium', f'{roc(c["declare_date"])} 備查，{when}'

    end = c['selling_end']
    tail = f'銷售期已於 {roc(end)} 結束' if end and end < today and not c['open_ended'] else '備查的銷售期還沒結束'
    head = f'最近成交 {roc(last)}' if last else f'{roc(c["declare_date"])} 備查後一直沒有成交申報' if c['declare_date'] else '沒有成交申報'
    return 'unsure', 'low', f'{head}，{tail}'


# ── 資料讀取 ─────────────────────────────────────────────────

def pick_district(rows: list[dict], district: str) -> list[dict]:
    """同名建案可能在不同行政區（例：皇邑）→ 優先取同區；完全沒有同區的才用其他區"""
    same = [r for r in rows if r['district'] == district]
    return same or rows


def load_presale() -> dict[str, list[dict]]:
    by_project = defaultdict(list)
    for r in query("""
        SELECT m.project_name, m.tx_name, t.district, COUNT(*)::int AS n, MAX(t.transaction_date) AS last,
               MODE() WITHIN GROUP (ORDER BY t.building_type) AS building_type,
               AVG(t.unit_price_sqm) FILTER (WHERE t.unit_price_sqm > 0) * 3.3058 / 10000 AS price_all,
               AVG(t.unit_price_sqm) FILTER (WHERE t.unit_price_sqm > 0 AND t.transaction_date >= CURRENT_DATE - 365)
                 * 3.3058 / 10000 AS price_1y
        FROM project_name_map m
        JOIN transactions t ON t.is_presale AND t.project_name = m.tx_name AND t.district = m.district
        WHERE t.transaction_target LIKE '%建物%'
        GROUP BY 1, 2, 3"""):
        by_project[r['project_name']].append(r)
    return by_project


def load_cancels() -> dict[str, list[dict]]:
    by_project = defaultdict(list)
    for r in query("""
        SELECT m.project_name, c.district, COUNT(*)::int AS n
        FROM project_name_map m
        JOIN presale_cancellations c ON c.project_name = m.tx_name AND c.district = m.district
        GROUP BY 1, 2"""):
        by_project[r['project_name']].append(r)
    return by_project


def load_first_sales() -> list[dict]:
    """
    推估首售：以成屋成交、不是預售交屋的重複申報，而且同一戶（完整門牌含樓層）之前沒有任何成交紀錄。
    先對全部成屋交易排序再篩，才看得到「這戶其實是預售交屋後轉手」。
    """
    return query(f"""
        WITH t AS (
          SELECT district, address, transaction_date, completion_date, building_type, unit_price_sqm,
                 COALESCE(notes, '') LIKE '%{HANDOVER}%' AS handover,
                 REGEXP_REPLACE(address, '[0-9零一二三四五六七八九十百千]+樓.*$', '') AS location_key,
                 ROW_NUMBER() OVER (PARTITION BY district, address
                   ORDER BY (COALESCE(notes, '') LIKE '%{HANDOVER}%') DESC, transaction_date) AS rn
          FROM transactions
          WHERE NOT is_presale AND completion_date >= '1100101' AND completion_date ~ '^1[0-9]{{6}}$'
            AND transaction_target LIKE '%建物%' AND address <> ''
        )
        SELECT t.district, t.address, t.transaction_date, t.completion_date, t.building_type,
               t.unit_price_sqm * 3.3058 / 10000 AS price, a.project_name AS mapped
        FROM t LEFT JOIN project_address_map a
          ON a.location_key = t.location_key AND a.district = t.district AND a.confidence <> '低'
        WHERE t.rn = 1 AND NOT t.handover
          AND COALESCE(t.building_type, '') ~ '大樓|華廈|透天|公寓|套房'""")


def assign_first_sales(projects: list[dict], sales: list[dict]) -> dict[str, list[dict]]:
    """
    首售 → 備查案：
      1. 門牌對照表已經對到的直接用
      2. 沒對到的：同區、同路段（含巷弄）、建築完成日落在第一次登記日前 150 天內，而且只有一個備查案符合
    """
    out = defaultdict(list)
    by_road = defaultdict(list)
    for p in projects:
        reg = to_date(p['first_reg_date'])
        rk = road_key(p['address'], p['district'] or '')
        if reg and rk:
            by_road[(p['district'], rk)].append((p['project_name'], reg))
    names = {p['project_name'] for p in projects}
    for s in sales:
        if s['mapped']:
            if s['mapped'] in names:
                out[s['mapped']].append(s)
            continue
        built = roc_to_date(s['completion_date'])
        rk = road_key(s['address'], s['district'] or '')
        if not built or not rk:
            continue
        cands = {n for n, reg in by_road.get((s['district'], rk), [])
                 if timedelta(0) <= reg - built <= timedelta(days=REG_LAG_DAYS)}
        if len(cands) == 1:
            out[cands.pop()].append(s)
    return out


# ── 主流程 ───────────────────────────────────────────────────

def geocode(cases: list[dict], existing: dict[str, dict], regeo: bool, cache_dir: str | None) -> None:
    """把 lat／lon／loc_precision 填進 cases；已定位且地號沒變的沿用，只下載需要的行政區"""
    roads = {r['location_key']: (float(r['lat']), float(r['lon'])) for r in query(
        "SELECT location_key, lat, lon FROM building_locations WHERE location_type = 'presale' AND lat IS NOT NULL")}
    todo = defaultdict(list)
    for c in cases:
        old = existing.get(c['project_key'])
        if not regeo and old and old['loc_precision'] in ('parcel', 'parcel_near') and old['land_lots'] == c['land_lots']:
            c['lat'], c['lon'], c['loc_precision'] = old['lat'], old['lon'], old['loc_precision']
        else:
            todo[c['district']].append(c)
    if not todo:
        return

    parcels: dict[str, dict] = {}
    try:
        urls = parcel_urls()
    except Exception as e:  # noqa: BLE001  市府網站偶爾連不上，退回路段代表點，不讓整批失敗
        print(f'  ⚠️ 地號資料集讀不到（{e}），這次先用路段代表點')
        urls = {}
    # 有新案或地號變動的行政區才下載；上次沒對到地號（或下載失敗、用路段頂替）的案子，每月第一旬重試一次
    retry = date.today().day <= 10
    jobs = {}
    with ThreadPoolExecutor(4) as pool:
        for d, cs in todo.items():
            wanted = {lot for c in cs if (lot := parse_lot(c['land_lots'], d))}
            is_new = regeo or retry or any(
                c['project_key'] not in existing or existing[c['project_key']]['land_lots'] != c['land_lots'] for c in cs)
            if d in urls and wanted and is_new:
                jobs[pool.submit(load_parcels, d, urls[d], wanted, cache_dir)] = d
        for f in as_completed(jobs):
            try:
                parcels[jobs[f]] = f.result()
            except Exception as e:  # noqa: BLE001
                print(f'  ⚠️ {jobs[f]} 地號檔失敗（{e}），該區先用路段代表點')
    print(f'  地號檔：需要 {len(jobs)} 區，成功 {len(parcels)} 區')

    for d, cs in todo.items():
        for c in cs:
            old = existing.get(c['project_key'])
            if d not in parcels and old and old['loc_precision'] and old['land_lots'] == c['land_lots']:
                c['lat'], c['lon'], c['loc_precision'] = old['lat'], old['lon'], old['loc_precision']
                continue
            lat, lon, prec = locate(parse_lot(c['land_lots'], d), parcels.get(d),
                                    roads.get(c['tx_name']) or roads.get(c['project_name']))
            c['lat'] = round(lat, 6) if lat is not None else None
            c['lon'] = round(lon, 6) if lon is not None else None
            c['loc_precision'] = prec


def build(today: date) -> list[dict]:
    # 舊版匯入留下的錯位資料（行政區欄是一段說明文字）直接略過
    projects = [p for p in fetch_all('presale_projects', '*', 'project_name') if p['district'] in DISTRICTS]
    presale, cancels = load_presale(), load_cancels()
    sales = assign_first_sales(projects, load_first_sales())
    permits, started = defaultdict(list), {}
    for r in query("""
        SELECT pp.project_name, pp.permit_no, a.started_on
        FROM project_permits pp LEFT JOIN permit_archive a ON a.permit_no = pp.permit_no
        ORDER BY pp.project_name, pp.permit_no"""):
        permits[r['project_name']].append(r['permit_no'])
        if d := to_date(r['started_on']):
            started[r['project_name']] = min(d, started.get(r['project_name'], d))

    out = []
    for p in projects:
        name, district = p['project_name'], p['district']
        tx = pick_district(presale.get(name, []), district)
        top = max(tx, key=lambda r: r['n'], default=None)
        fs = sales.get(name, [])
        fs_dates = [to_date(s['transaction_date']) for s in fs]
        start, end, open_ended = parse_period(p['selling_period'])
        units = p['total_units'] if p['total_units'] and 0 < p['total_units'] <= MAX_UNITS else None
        sold = sum(r['n'] for r in tx)
        if units and sold > max(OVERSOLD_RATIO * units, units + 1):
            units = None
        fs_prices = [float(s['price']) for s in fs if s['price']]
        price = (top and (top['price_1y'] or top['price_all'])) or (sum(fs_prices) / len(fs_prices) if fs_prices else None)
        types = Counter(s['building_type'] for s in fs if s['building_type'])
        c = {
            'project_key': f'P:{name}', 'source': 'moi_buildcase', 'project_name': name,
            'tx_name': top['tx_name'] if top else None,
            'district': district, 'address': p['address'], 'builder': p['builder'],
            'building_type': (top and top['building_type']) or (types.most_common(1)[0][0] if types else None),
            'total_units': units,
            'sold_presale': sold,
            'cancel_count': sum(r['n'] for r in pick_district(cancels.get(name, []), district)),
            'last_presale_date': max((to_date(r['last']) for r in tx), default=None),
            'first_sales_after': len(fs),
            'last_first_sale': max(fs_dates, default=None),
            'first_sales_6m': sum((today - d).days <= RECENT_DAYS for d in fs_dates),
            'unit_price': round(float(price), 1) if price else None,
            'declare_date': roc_to_date(p['declare_date']),
            'selling_start': start, 'selling_end': end, 'open_ended': open_ended,
            'selling_period': p['selling_period'],
            'permit_nos': permits.get(name, []), 'permit_date': to_date(p['permit_date']),
            'started_on': started.get(name), 'first_reg_date': to_date(p['first_reg_date']),
            'land_lots': p['land_lots'],
        }
        # 工程狀態只看證據：沒有登記日、也查不到申報開工日就是「未知」，不拿發照日推算
        c['build_status'] = 'completed' if c['first_reg_date'] else 'started' if c['started_on'] else 'unknown'
        c['auto_status'], c['auto_confidence'], c['auto_reason'] = judge(c, today)
        out.append(c)
    return out


INTERNAL = {'first_sales_6m', 'open_ended'}   # 只用來判斷，不入庫


def to_row(c: dict) -> dict:
    return {k: (v.isoformat() if isinstance(v, date) else v) for k, v in c.items() if k not in INTERNAL}


def same(new: dict, old: dict) -> bool:
    for k, v in new.items():
        o = old.get(k)
        if isinstance(v, float) or isinstance(o, float):
            if v is None or o is None or abs(float(v) - float(o)) > 1e-6:
                if v is not o:
                    return False
        elif v != o:
            return False
    return True


def report(cases: list[dict]) -> None:
    label = {'presale': '預售在售', 'new_filing': '新備查尚無成交', 'new_house': '新成屋在售', 'unsure': '待確認',
             'sold_out': '推估完銷', 'closed': '完工逾 2 年'}
    print(f'\n{"狀態":<10}{"案數":>6}{"無座標":>6}  信心／工程')
    for k, name in label.items():
        cs = [c for c in cases if c['auto_status'] == k]
        conf = ' '.join(f'{a}{n}' for a, n in Counter(c['auto_confidence'] for c in cs).most_common())
        bs = ' '.join(f'{a}{n}' for a, n in Counter(c['build_status'] for c in cs).most_common())
        print(f'{name:<10}{len(cs):>6}{sum(c["lat"] is None for c in cs):>6}  {conf}｜{bs}')
    print('定位精度：', dict(Counter(c['loc_precision'] or '無' for c in cases).most_common()))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--write', action='store_true', help='寫入 sales_projects（預設只試算）')
    ap.add_argument('--regeo', action='store_true', help='全部重新定位')
    ap.add_argument('--parcel-dir', help='地號檔本機快取資料夾')
    ap.add_argument('--dump', help='把結果另存成 CSV（核對用）')
    a = ap.parse_args()

    existing = {r['project_key']: r for r in fetch_all('sales_projects', '*', 'project_key')}
    cases = build(date.today())
    print(f'備查建案 {len(cases)} 案；資料庫現有 {len(existing)} 列')
    geocode(cases, existing, a.regeo, a.parcel_dir)
    report(cases)
    rows = [to_row(c) for c in cases]
    if a.dump:
        with open(a.dump, 'w', newline='', encoding='utf-8-sig') as fh:
            w = csv.DictWriter(fh, fieldnames=list(rows[0]))
            w.writeheader()
            w.writerows(rows)

    changed = [r for r in rows if r['project_key'] not in existing or not same(r, existing[r['project_key']])]
    keys = {r['project_key'] for r in rows}
    stale = [k for k, r in existing.items() if r['source'] == 'moi_buildcase' and k not in keys]
    print(f'\n要更新 {len(changed)} 列、移除 {len(stale)} 列')
    if not a.write:
        print('（試算模式，沒有寫入；加 --write 才會寫）')
        return 0
    # 備查清單讀到的案數突然大減，多半是來源或查詢出錯 → 不寫，避免地圖被清空
    if existing and len(rows) < 0.8 * sum(r['source'] == 'moi_buildcase' for r in existing.values()):
        print('❌ 案數比上次少兩成以上，停止寫入，請先檢查 presale_projects')
        return 1
    stamp = datetime.now(timezone.utc).isoformat()
    for i in range(0, len(changed), 200):
        supabase.table('sales_projects').upsert(
            [{**r, 'updated_at': stamp} for r in changed[i:i + 200]], on_conflict='project_key').execute()
    for i in range(0, len(stale), 100):
        supabase.table('sales_projects').delete().in_('project_key', stale[i:i + 100]).execute()
    print('✅ 已寫入')
    return 0


if __name__ == '__main__':
    sys.exit(main())
