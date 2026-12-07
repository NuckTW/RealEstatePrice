"""
建立「台南建照起造人／承造人舊檔」精簡 CSV：data/tainan_permit_archive.csv

來源：臺南市工務局「施工建案明細表」（政府資料開放平臺 53263，臺南市資料集 d4f1df7e-…，
      政府資料開放授權條款第1版）。該資料集已下架，這裡用網頁時光機（web.archive.org）保存的原始 CSV。
      以「開工日期」分年：開工 105～112 年（缺 110/08/11～110/12/31），104 年以前的檔沒有承造人欄。

輸出欄位（只留法人／商號名稱；自然人姓名、承造人住址電話、設計監造人一律不存）：
  permit_no         正規化建照號 '110-02162'
  district          行政區
  issued_on         發照日期 YYYY-MM-DD
  started_on        開工日期 YYYY-MM-DD
  builders          法人起造人（多家以 | 分隔）
  builder_individual 起造人含自然人（1/0，不存姓名）
  contractors       承造人（營造廠、土木包工業；多家以 | 分隔）
  contractor_self   自辦／免承造人（1/0）

這份檔案是一次性的歷史資料（官方已不再更新），建好後放進 repo，匯入用 import_permit_archive.py。
執行方式：
  python3 scripts/build_permit_archive.py                       # 從網頁時光機下載
  python3 scripts/build_permit_archive.py --local <資料夾>       # 用已下載的 CSV（檔名含資源代號即可）
  python3 scripts/build_permit_archive.py --fia BGMOPEN1.zip    # 另用稅籍登記把「?」罕用字補回來
"""

from __future__ import annotations

import argparse
import csv
import io
import os
import re
import sys
import time
import unicodedata
import zipfile

import requests

sys.path.insert(0, os.path.dirname(__file__))
from builder_utils import parse_builder, parse_contractor, parse_permits, roc_to_date  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), '..', 'data', 'tainan_permit_archive.csv')

_BASE = 'https://data.tainan.gov.tw/dataset/d4f1df7e-6c52-448b-b362-daf38f73d115/resource'
# (期別, 網頁時光機收錄時間, 資源代號/檔名)；同一期有兩份收錄時，第二份是備援（內容相同）
SOURCES = [
    ('105',   '20241121005045', '515813be-2799-498c-8c55-3196ac3a619d/download/cusersuserdesktop105.csv'),
    ('105',   '20250228012348', '3064a48d-cf05-4a55-adb2-e8629e3b5884/download/37b1f2b0-0f64-42ad-a703-05f31cc1e852.csv'),
    ('106',   '20241121005048', '25295115-65fc-443b-ac2e-fa562617fbd6/download/cusersuserdesktop106.csv'),
    ('106',   '20250228051857', '63366459-1e5c-4c9e-826a-d45496493fc4/download/5722ab49-0861-416f-99ad-4014d8f3293e.csv'),
    ('107',   '20241121005041', '76a4b938-e9f1-430b-9aff-33c19764e05a/download/cusersuserdesktop107.csv'),
    ('107',   '20250228014610', 'a5a2bec8-9a6d-4610-a918-31b65595e24f/download/5cf0464d-c710-4329-9769-5be6e4933769.csv'),
    ('108',   '20241121005057', '9c1d3732-edc8-4d32-8a2d-f04d036b93d4/download/cusersuserdesktop108.csv'),
    ('108',   '20250228051949', 'dff74f9c-098b-4aa3-b9ed-d908ef6f78f4/download/76e2f9b5-862a-4ae4-b76f-aa863edd6bc4.csv'),
    ('109',   '20241121005043', 'a03949f7-9241-42df-8489-182d28a3291c/download/cusersuserdesktop109.csv'),
    ('110H1', '20241121005052', '55035390-a0d1-4e53-96ee-b2e9c570b1d1/download/cusersuserdesktop11006.csv'),
    ('111H1', '20250228063553', '6695b243-abfa-46c2-87a4-3a2e19d06312/download/a695a7be-2960-44f9-999d-a33c57a55554.csv'),
    ('111H1', '20241121005048', '6695b243-abfa-46c2-87a4-3a2e19d06312/download/e43dff26-b816-400e-a652-d55a5aec6f8f.csv'),
    ('111H2', '20250228135020', 'b2c1716d-87e7-4812-a4d7-ee6291df8735/download/7b74931e-7480-4bc2-9777-1213adb411df.csv'),
    ('111H2', '20241121005055', 'b2c1716d-87e7-4812-a4d7-ee6291df8735/download/9847a972-a8ce-4cfc-ba63-24f2f4858243.csv'),
    ('112',   '20250228013249', 'd4fca6e5-4716-4504-957e-93c99d38cbbc/download/3267ae24-d640-4c30-beea-b1d383e3033c.csv'),
    ('112',   '20241121005054', 'd4fca6e5-4716-4504-957e-93c99d38cbbc/download/ad3b3c21-15e3-48e9-92ed-1fdfc2b12276.csv'),
]

DISTRICTS = {
    '中西區', '東區', '南區', '北區', '安平區', '安南區', '永康區', '歸仁區', '新化區', '左鎮區', '玉井區', '楠西區',
    '南化區', '仁德區', '關廟區', '龍崎區', '官田區', '麻豆區', '佳里區', '西港區', '七股區', '將軍區', '學甲區',
    '北門區', '新營區', '後壁區', '白河區', '東山區', '六甲區', '下營區', '柳營區', '鹽水區', '善化區', '大內區',
    '山上區', '新市區', '安定區',
}


def district_of(place: str) -> str | None:
    """「臺南市佳里區鎮安段…」「中西區府前段…」→ 行政區"""
    s = re.sub(r'^\s*\d{3}', '', unicodedata.normalize('NFKC', place or '')).strip()
    s = re.sub(r'^(?:臺南市|台南市)', '', s)
    for n in (3, 2):
        if s[:n] in DISTRICTS:
            return s[:n]
    return None


def roc_any(v: str | None):
    """'105/02/05'、'1050205' → date"""
    digits = re.sub(r'\D', '', v or '')
    return roc_to_date(digits.zfill(7)) if len(digits) in (6, 7) else None


def download(ts: str, path: str) -> str | None:
    url = f'https://web.archive.org/web/{ts}id_/{_BASE}/{path}'
    for attempt in range(6):
        try:
            r = requests.get(url, timeout=90, headers={'User-Agent': 'Mozilla/5.0'})
            if r.status_code == 200 and b'Temporarily Offline' not in r.content[:2000]:
                return r.content.decode('utf-8-sig', errors='replace')
            print(f'    HTTP {r.status_code}，重試 {attempt + 1}')
        except requests.RequestException as e:
            print(f'    {str(e)[:60]}，重試 {attempt + 1}')
        time.sleep(10 * (attempt + 1))   # 網頁時光機常回 429，慢慢來
    return None


def load_sources(local: str | None) -> list[tuple[str, str]]:
    """回傳 [(期別, CSV 文字)]，每期取第一份成功的"""
    out, done = [], set()
    files = os.listdir(local) if local else []
    for period, ts, path in SOURCES:
        if period in done:
            continue
        res = path.split('/')[0]
        text = None
        if local:
            hit = next((f for f in files if f.startswith(res) and path.rsplit('/', 1)[-1][:20] in f), None)
            if hit:
                text = open(os.path.join(local, hit), 'rb').read().decode('utf-8-sig', errors='replace')
        else:
            print(f'  下載 {period}（{res[:8]}）…')
            text = download(ts, path)
            time.sleep(3)
        if text:
            out.append((period, text))
            done.add(period)
    missing = sorted({p for p, _, _ in SOURCES} - done)
    if missing:
        print(f'  ⚠️ 缺期別：{missing}')
    return out


def _not_big5(ch: str) -> bool:
    """舊檔是 Big5 編碼，罕用字（Big5 沒有的字）才會變成 ? 或整個字消失"""
    try:
        ch.encode('big5')
        return False
    except UnicodeEncodeError:
        return True


def fix_rare_chars(names: set[str], fia_zip: str) -> dict[str, str]:
    """
    「?盛營造股份有限公司」（舊檔 Big5 沒有的罕用字變成 ?，或造字區字元已轉成 ?）→ 用財政部稅籍登記補回：
    ? 換成任一字後唯一符合的名稱；多家符合時只取 ? 位置是罕用字的那家，仍不只一家就不補。
    只補得回仍在營業的公司（稅籍登記只有營業中的營業人）。
    """
    targets = {n: re.compile('^' + re.escape(n).replace(r'\?', '.') + '$') for n in names if '?' in n}
    if not targets:
        return {}
    by_key: dict[tuple[int, str], list[str]] = {}
    for n in targets:
        by_key.setdefault((len(n), n[-4:]), []).append(n)
    cands: dict[str, set[str]] = {n: set() for n in targets}
    with zipfile.ZipFile(fia_zip) as z, z.open(z.namelist()[0]) as fh:
        for row in csv.DictReader(io.TextIOWrapper(fh, encoding='utf-8-sig', errors='replace')):
            name = unicodedata.normalize('NFKC', row.get('營業人名稱', '')).replace(' ', '')
            for t in by_key.get((len(name), name[-4:]), []):
                if targets[t].match(name):
                    cands[t].add(name)
    fixed: dict[str, str] = {}
    for t, c in cands.items():
        if len(c) > 1:
            pos = [i for i, ch in enumerate(t) if ch == '?']
            c = {x for x in c if all(_not_big5(x[i]) for i in pos)}
        if len(c) == 1:
            fixed[t] = next(iter(c))
    print(f'  罕用字補回 {len(fixed)}/{len(targets)} 個名稱')
    for a, b in sorted(fixed.items()):
        print(f'    {a} → {b}')
    return fixed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--local', help='已下載 CSV 的資料夾')
    ap.add_argument('--fia', help='財政部稅籍登記 BGMOPEN1.zip（補罕用字）')
    args = ap.parse_args()

    sources = load_sources(args.local)
    recs: dict[str, dict] = {}
    for period, text in sources:              # SOURCES 依時間排序：後面的期別覆蓋前面
        rows = list(csv.DictReader(io.StringIO(text)))
        n = 0
        for r in rows:
            place = r.get('建築地點') or r.get('建築地點/地號') or ''
            issued = roc_any(r.get('發照日期'))
            permits = parse_permits(r.get('執照號碼', ''))
            if not permits:
                continue                     # 只收建造執照（雜項、拆除、臨時執照不收）
            builders, individual = parse_builder(r.get('起造人'))
            contractors, self_built = parse_contractor(r.get('承造人'))
            started = roc_any(r.get('開工日期'))
            for p in permits:
                prev = recs.get(p)
                rec = {
                    'permit_no':          p,
                    'district':           district_of(place) or (prev or {}).get('district'),
                    'issued_on':          issued.isoformat() if issued else None,
                    'started_on':         started.isoformat() if started else None,
                    'builders':           builders,
                    'builder_individual': individual,
                    'contractors':        contractors,
                    'contractor_self':    self_built,
                }
                if prev and not contractors and not self_built and prev['contractors']:
                    rec['contractors'] = prev['contractors']    # 後期沒寫承造人就沿用前期
                recs[p] = rec
                n += 1
        print(f'  {period}：{len(rows)} 列 → {n} 張建照')

    if args.fia:
        names = {c for r in recs.values() for c in r['builders'] + r['contractors']}
        fixed = fix_rare_chars(names, args.fia)
        for r in recs.values():
            r['builders'] = [fixed.get(c, c) for c in r['builders']]
            r['contractors'] = [fixed.get(c, c) for c in r['contractors']]

    # 沒有任何法人（自然人起造＋自辦）的建照對公司頁沒用，不收
    keep = [r for r in recs.values() if r['builders'] or r['contractors']]
    keep.sort(key=lambda r: r['permit_no'])
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f)
        w.writerow(['permit_no', 'district', 'issued_on', 'started_on', 'builders', 'builder_individual',
                    'contractors', 'contractor_self'])
        for r in keep:
            w.writerow([r['permit_no'], r['district'] or '', r['issued_on'] or '', r['started_on'] or '',
                        '|'.join(r['builders']), int(r['builder_individual']),
                        '|'.join(r['contractors']), int(r['contractor_self'])])
    n_c = sum(1 for r in keep if r['contractors'])
    print(f'✅ {len(keep)} 張建照（有承造人 {n_c}）→ {os.path.relpath(OUT)}')


if __name__ == '__main__':
    main()
