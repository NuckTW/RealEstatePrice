"""
建案／建設公司資料的正規化工具（fetch_buildcase.py 使用，也可單獨 import 測試）

- norm_project_name：建案名比對鍵（全形半形、標點、中文期數差異）
- parse_builder：起造人字串 → 法人名稱清單 + 是否含自然人（自然人姓名一律丟棄，不入庫）
- company_key：公司搜尋鍵
- parse_permits：建造執照欄位 → 正規化建照號清單（處理範圍、缺年份、錯字）
- parse_buildcase_row：備查 CSV 一列（欄位內含逗號會錯位）→ dict
"""

from __future__ import annotations

import re
import unicodedata
from datetime import date

# ── 建案名 ───────────────────────────────────────────────────

_CN = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}


def _cn_to_int(s: str) -> int | None:
    """一～九十九的中文數字 → int（十三、二十、二十一）"""
    if not s or any(c not in _CN and c != '十' for c in s):
        return None
    if '十' not in s:
        return _CN[s] if len(s) == 1 else None
    tens, _, ones = s.partition('十')
    t = _CN.get(tens, 1 if tens == '' else None)
    o = _CN.get(ones, 0 if ones == '' else None)
    return None if t is None or o is None else t * 10 + o


_PUNCT = re.compile(r'[\s\-_~·‧・．.。,，、:：;；『』【】「」《》<>()（）\[\]?？!！\'"`/\\|]+')


def norm_project_name(name: str | None) -> str:
    """建案名比對鍵：「得意人生第十三期」＝「得意人生13期」、「佳展 · 大新」＝「佳展大新」"""
    s = unicodedata.normalize('NFKC', name or '').casefold()
    s = s.replace('ⅰ', 'i').replace('ⅱ', 'ii').replace('ⅲ', 'iii').replace('ⅳ', 'iv').replace('ⅴ', 'v')
    s = s.replace('臺', '台')
    # 第十三期 / 十三期 → 13期
    s = re.sub(r'第?([一二三四五六七八九十]{1,3})期',
               lambda m: f'{_cn_to_int(m.group(1))}期' if _cn_to_int(m.group(1)) else m.group(0), s)
    s = re.sub(r'第(\d+)期', r'\1期', s)
    return _PUNCT.sub('', s)


# ── 公司 ─────────────────────────────────────────────────────

# 法人名稱結尾（取到第一個出現的結尾為止，後面的「代表人○○○」一律丟掉）
_CORP_END = re.compile(r'^(.+?(?:股份有限公司|有限公司|無限公司|兩合公司|公司|合作社|基金會|協會|銀行|農會|事務所))')
# 沒有公司結尾、但屬機關團體（例：臺南市政府、財團法人…）
_ORG_HINT = re.compile(r'政府|公所|局|署|部|處|財團法人|社團法人|寺|宮|廟|教會|學校|大學'
                      r'|建設|開發|營造|建築|實業|興業|企業|事業|投資|機構|集團')  # 「旺第建設」這種省略公司字樣
# 代表人等字樣之後都是個人姓名
_REP_WORDS = re.compile(r'\s*(?:法定)?(?:代表人|負責人|代理人|董事長)[:：\s]*.*$')
_SPLIT = re.compile(r'[、,，;；/]|(?<=公司)\s*及\s*')


def company_key(name: str) -> str:
    """公司搜尋鍵：NFKC、去空白、小寫、臺→台"""
    s = unicodedata.normalize('NFKC', name or '').casefold().replace('臺', '台')
    return re.sub(r'\s+', '', s)


def clean_company_name(name: str) -> str:
    s = unicodedata.normalize('NFKC', name).strip()
    s = re.sub(r'^(?:起造人|起造)[:：\s]*', '', s)
    s = re.sub(r'\s+', '', s)
    # 前面的案別代號：「(A1)向暘建設…」「A1怡華實業…」（純英文開頭的公司名如「JJ建設」不動）
    s = re.sub(r'^(?:\([A-Za-z]{0,2}\d{0,2}\)|[A-Za-z]{1,2}\d{1,2})(?=[一-鿿])', '', s)
    return s


def parse_builder(raw: str | None) -> tuple[list[str], bool]:
    """
    起造人字串 → (法人名稱清單, 是否含自然人)
    「誠銳建設有限公司劉惠榆」→ (['誠銳建設有限公司'], False)
    「甲開發有限公司、乙建設有限公司」→ (['甲開發有限公司', '乙建設有限公司'], False)
    「王小明」→ ([], True)；自然人姓名不回傳（個資）
    """
    if not raw or not str(raw).strip() or str(raw).strip().lower() == 'nan':
        return [], False
    companies: list[str] = []
    individual = False
    for part in _SPLIT.split(str(raw)):
        part = part.strip()
        if not part:
            continue
        m = _CORP_END.match(clean_company_name(part))
        if m:
            name = m.group(1)
            if len(name) >= 4 and name not in companies:
                companies.append(name)
            continue
        org = clean_company_name(_REP_WORDS.sub('', part))
        if _ORG_HINT.search(org) and len(org) >= 4:
            if org not in companies:
                companies.append(org)
        elif re.search(r'[一-鿿]', part):
            # 只剩代表人姓名（例：「代表人：陳○○」接在上一段公司後面）不算自然人起造
            if not re.match(r'^\s*(?:法定)?(?:代表人|負責人|代理人)', part):
                individual = True
    return companies, individual


# ── 建造執照號 ───────────────────────────────────────────────

_PERMIT_YEAR = re.compile(r'\(?\s*(\d{2,3})\s*\)?\s*南?工?造')
_NUM_RANGE = re.compile(r'(\d{3,5})(?:\s*[-~～至]\s*(\d{2,5}))?')


def parse_permits(raw: str | None, permit_date: date | None = None, max_range: int = 200) -> list[str]:
    """
    建造執照欄位 → 正規化建照號清單（'110-02162'、'110-01030-01'）
    - 年份缺漏時用建照核發日期的民國年補
    - 「02500~2556」「2616-2649」視為範圍、逐號展開（上限 max_range 張）
    - 「01030-01」（後綴 2 碼）視為分號，不展開
    """
    s = unicodedata.normalize('NFKC', raw or '').strip()
    if not s or not re.search(r'\d{3}', s):
        return []
    ym = _PERMIT_YEAR.search(s)
    year = int(ym.group(1)) if ym else (permit_date.year - 1911 if permit_date else None)
    if not year or not (90 <= year <= 130):
        return []
    body = s[ym.end():] if ym else s
    body = re.sub(r'字(?:號)?[第地]?', '', body)   # 「字第」「字地」「字號第」
    out: list[str] = []
    for m in _NUM_RANGE.finditer(body):
        a, b = m.group(1), m.group(2)
        if b and len(b) == 2 and len(a) >= 4:           # 分號：01030-01
            out.append(f'{year}-{int(a):05d}-{b}')
            continue
        start = int(a)
        if b:
            end = int(b)
            if len(b) < len(a):                           # 02500~2556 → 2556；03112~0313 這種錯字只取起號
                end = int(a[:len(a) - len(b)] + b) if len(b) >= 3 else end
            if start < end <= start + max_range:
                out.extend(f'{year}-{n:05d}' for n in range(start, end + 1))
                continue
        out.append(f'{year}-{start:05d}')
    return list(dict.fromkeys(out))


# ── 日期 ─────────────────────────────────────────────────────

def roc_to_date(v: str | None) -> date | None:
    """'1100621' → date(2021, 6, 21)；格式不對回 None"""
    s = (v or '').strip()
    if not re.fullmatch(r'\d{7}', s):
        return None
    try:
        return date(int(s[:3]) + 1911, int(s[3:5]), int(s[5:7]))
    except ValueError:
        return None


# ── 備查 CSV 一列 ────────────────────────────────────────────

HEADER = ['鄉鎮市區', '建案名稱', '坐落街道', '起造人', '層棟戶數', '使用分區', '主要用途', '主要建材',
          '申報備查日期', '銷售期間', '坐落基地', '建照核發日期', '建造執照', '第1次登記日期', '編號']


def parse_buildcase_row(r: list[str]) -> dict | None:
    """
    備查 CSV 沒有用引號包欄位，「主要用途」「銷售期間」內含逗號會多出欄位：
    左邊固定 6 欄、右邊固定 5 欄，中間用「7 碼申報備查日期」定位主要建材／銷售期間。
    """
    n = len(HEADER)
    if len(r) < n:
        return None
    left, right, mid = r[:6], r[-5:], r[6:-5]           # mid 原本 4 欄：用途、建材、備查日期、銷售期間
    if len(mid) == 4:
        use, material, declare, selling = mid
    else:
        idx = next((i for i in range(1, len(mid)) if re.fullmatch(r'\d{7}', mid[i].strip())), None)
        if idx is None:                                  # 找不到備查日期：假設多出來的逗號都在銷售期間
            use, material, declare, selling = mid[0], mid[1], mid[2], ','.join(mid[3:])
        else:
            use, material, declare, selling = ','.join(mid[:idx - 1]), mid[idx - 1], mid[idx], ','.join(mid[idx + 1:])
    row = dict(zip(HEADER[:6], left))
    row.update({'主要用途': use, '主要建材': material, '申報備查日期': declare, '銷售期間': selling})
    row.update(dict(zip(HEADER[10:], right)))
    return {k: (v or '').strip() for k, v in row.items()}
