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
_ORG_HINT = re.compile(r'政府|公所|局|署|部|處|財團法人|社團法人|寺|宮|廟|教會|學校|大學|小學|中學|高中|國小|國中|醫院|委員會|籌備會|籌備處'
                      r'|建設|開發|營造|建築|實業|興業|企業|事業|投資|機構|集團'  # 「旺第建設」這種省略公司字樣
                      r'|包工業|工程行')  # 「巨東土木包工業」：營造業法的土木包工業商號，不是自然人
# 代表人等字樣之後都是個人姓名
_REP_WORDS = re.compile(r'\s*(?:法定)?(?:代表人|負責人|代理人|董事長)[:：\s]*.*$')
# 機關學校的首長職稱＋姓名：「國立成功大學校長:蘇○○」「臺南市體育處代理處長:林○○」「…國民小學校長康○○」
# 職稱後面要接冒號／空白、2–4 字（姓名）或直接結尾，避免「東區長榮國小」的「區長」被誤切
_TITLE_WORDS = re.compile(r'(?:代理)?(?:校長|局長|處長|市長|區長|所長|院長|署長|部長|館長|園長|隊長|站長|場長|廠長'
                          r'|主任委員|主委|主任|執行長|總經理|理事長|會長|社長|鄉長|鎮長|村長|里長|主席|住持|管理人|管理者'
                          r'|段長|課長|科長|組長|秘書長|總幹事|召集人|董事|監事)'
                          r'(?:[:：\s].*|[一-鿿?]{2,4})?$')
# 職稱不在清單裡也一樣：冒號後面 2–4 字到結尾視為姓名，一律拿掉
_COLON_NAME = re.compile(r'[:：][一-鿿?]{2,4}$')
# 「…局長葉○○等壹人」
_N_PEOPLE = re.compile(r'等[壹一貳二兩參三肆四伍五陸六柒七捌八玖九拾十\d]+人$')
# 「竹溪禪寺黃○○(資定師父)」「福德爺廟洪○○」：寺廟名後面直接接管理人姓名
_TEMPLE_NAME = re.compile(r'([寺宮廟殿壇])(?!籌備|籌建|管理|委員|基金|協會|董事|重建)[一-鿿?]{2,4}(?:[(（【].*)?$')
# 「黃○○(鎮山宮籌備會」：自然人代表宗教團體起造 → 只留括號內的團體名
_PERSON_PAREN = re.compile(r'^([一-鿿]{2,4})[(（【](.+)$')
_SPLIT = re.compile(r'[、,，;；/]|(?<=公司)\s*及\s*')


def company_key(name: str) -> str:
    """公司搜尋鍵：NFKC、去空白、小寫、臺→台"""
    s = unicodedata.normalize('NFKC', name or '').casefold().replace('臺', '台')
    return re.sub(r'\s+', '', s)


def _clean_chars(s: str) -> str:
    """舊檔 Big5 造字區的罕用字（U+E000–F8FF）→ ?，之後再用稅籍登記補回；控制字元直接拿掉"""
    return ''.join('?' if unicodedata.category(ch) == 'Co' else ch for ch in s if unicodedata.category(ch) != 'Cc')


# 3 個字的機關團體（「鎮安宮」「代天府」）；其他 3 字的多半是人名，不收
_ORG3 = re.compile(r'[寺宮廟府殿處局署]$')


def clean_company_name(name: str) -> str:
    s = _clean_chars(unicodedata.normalize('NFKC', name).strip())
    s = re.sub(r'^(?:起造人|起造)[:：\s]*', '', s)
    s = re.sub(r'\s+', '', s)
    # 前面的案別代號：「(A1)向暘建設…」「A1怡華實業…」「(A1戶)」「(A1.A2)」「(2A1)」「(DE棟)」「A01.」
    # 「【B7】」「(特2)」「(A1~A2)」「(A場)」「(A2)(A3)」「(A6):」「B戶信家建設…」「B長遠開發…」「戶:臻易開發…」
    # （兩個英文字母開頭、後面沒數字的公司名如「JJ建設」不動）
    s = re.sub(r'^(?:(?:[(\[【][A-Za-z0-9.,、\-~特]{1,12}[戶棟區場]?[)\]】])+:?|[A-Za-z]\d{0,3}戶?[.\-、:]?'
               r'|[A-Za-z]{2}\d{1,3}戶?[.\-、:]?|戶:)(?=[一-鿿?])', '', s)
    # 結尾沒收的括號（「財團法人私立長榮大學(」「臺南市政府文化局(」）
    s = re.sub(r'[(\[【][^)\]】]*$', '', s)
    return s


# 承造人欄的「沒有營造廠」寫法
_SELF_BUILT = re.compile(r'自辦|自建|免承造|免營造|依法免|免設')


def parse_contractor(raw: str | None) -> tuple[list[str], bool]:
    """
    承造人字串 → (營造廠名稱清單, 是否自辦／免承造人)
    「開茂營造工程有限公司」→ (['開茂營造工程有限公司'], False)
    「巨東土木包工業」→ (['巨東土木包工業'], False)
    「自辦(依法免營造廠)」「免承造人」→ ([], True)
    人名、電話等其他寫法 → ([], False)（不入庫）
    """
    s = unicodedata.normalize('NFKC', raw or '').strip()
    if not s or s.lower() == 'nan':
        return [], False
    if _SELF_BUILT.search(s):
        return [], True
    companies, _individual = parse_builder(s)   # 自然人寫法直接丟掉，不記錄
    return companies, False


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
    for part in _SPLIT.split(_clean_chars(unicodedata.normalize('NFKC', str(raw)))):
        part = part.strip()
        if not part:
            continue
        m = _CORP_END.match(clean_company_name(part))
        if m:
            name = m.group(1)
            if len(name) >= 4 and name not in companies:
                companies.append(name)
            continue
        pm = _PERSON_PAREN.match(part)
        if pm and not _ORG_HINT.search(pm.group(1)):
            # 「周○○(A)(國中企業行)」→ 括號內剩「A)(國中企業行)」，再去掉案別代號
            part, individual = re.sub(r'^[A-Za-z0-9~\-]{1,6}[)）】][(（【]?', '', pm.group(2)), True
        o = _N_PEOPLE.sub('', _REP_WORDS.sub('', part).strip())
        if not re.search(r'[(\[【（]', o):
            o = re.sub(r'[)\]】）]+$', '', o)          # 「靈武宮籌備處)」：前面的括號在上一段
        o = _TEMPLE_NAME.sub(r'\1', _TITLE_WORDS.sub('', _COLON_NAME.sub('', o)))
        org = clean_company_name(o)
        if _ORG_HINT.search(org) and (len(org) >= 4 or (len(org) == 3 and _ORG3.search(org))):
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
