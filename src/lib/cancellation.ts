/**
 * 預售解約：前後端共用的口徑常數、型別與顯示用工具（不含資料庫存取，可在 client 元件引用）
 * 查詢本身在 src/lib/queries/cancellations.ts
 */

/**
 * 解約資料的起點（簽約日）：實價登錄 2.0 上路日 110/7/1，預售屋簽約與解約從這天起都要申報；解約率只算這天以後的成交。
 * 解約以實價登錄官網即時查詢的「預售屋解約註記」為準：開放資料的舊季檔不會補上後來才發生的解約，
 * 所以另外從官網匯入（scripts/import_live_cancellations.py）。
 */
export const CANCEL_DATA_FROM = '2021-07-01'

/** 解約日前後的空窗超過這麼多天，視為可能漏標或還沒從官網匯入（正常情況每月都有解約） */
export const CANCEL_GAP_DAYS = 120

/** 簽約後這麼多天內就解約，多半是換約、換名或調整車位，不一定是真的退戶 */
export const QUICK_CANCEL_DAYS = 30

/** 建案排行依解約率排序時，預設只看 CANCEL_DATA_FROM 以後成交至少這麼多戶的建案 */
export const CANCEL_RATE_MIN_UNITS = 10

/** 地圖的解約顯示模式：只看成交（預設）／成交＋解約／只看解約 */
export type CancelMode = 'off' | 'with' | 'only'

/** 疑似漏標的空窗（依資料偵測） */
export interface CancelGap { from: string; to: string }

export interface CancelMeta {
  total: number
  firstCancel: string | null
  lastCancel: string | null
  gaps: CancelGap[]
}

/** 單一建案的解約摘要（/api/case-detail） */
export interface CancelSummary {
  /** 解約戶數（同戶多次解約只算一戶） */
  cancelUnits: number
  /** CANCEL_DATA_FROM 以後成交的戶數（含解約戶，同戶只算一次） */
  soldUnits: number
  /** 解約率（%），soldUnits 為 0 時為 null */
  rate: number | null
  /** CANCEL_DATA_FROM 以前就開始賣：解約率只涵蓋之後的銷售 */
  hasPre: boolean
  /** 解約後同一戶有再成交 */
  resoldUnits: number
  /** 再售單價相對原約的價差中位數（%） */
  medianResaleDiff: number | null
  /** 簽約到解約天數中位數 */
  medianHoldDays: number | null
  /** QUICK_CANCEL_DAYS 天內就解約的筆數 */
  quickCount: number
}

/** 單筆解約（/api/case-detail） */
export interface CancelRow {
  serial_number: string
  transaction_date: string
  cancel_date: string | null
  hold_days: number | null
  unit_number: string | null
  floor: string | null
  total_floors: number | null
  rooms: number
  area: number | null
  unit_price: number | null
  total_price: number | null
  cancel_note: string | null
  resale_date: string | null
  resale_unit_price: number | null
  resale_total_price: number | null
  resale_diff_pct: number | null
}

/** 把 fetchCancellationMeta() 的一列轉成 CancelMeta */
export function toCancelMeta(r: Record<string, unknown> | undefined): CancelMeta {
  return {
    total:       Number(r?.total ?? 0),
    firstCancel: (r?.first_cancel as string | null) ?? null,
    lastCancel:  (r?.last_cancel as string | null) ?? null,
    gaps:        Array.isArray(r?.gaps) ? (r.gaps as CancelGap[]) : [],
  }
}

export function median(values: number[]): number | null {
  const v = values.filter(x => Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return null
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

/** 'YYYY-MM-DD' → '115/05/21' */
export function rocYmd(iso?: string | null): string {
  if (!iso || iso.length < 10) return '—'
  return `${parseInt(iso.slice(0, 4)) - 1911}/${iso.slice(5, 7)}/${iso.slice(8, 10)}`
}

/** 'YYYY-MM-DD' → '115/05' */
export function rocYm(iso?: string | null): string {
  if (!iso || iso.length < 7) return '—'
  return `${parseInt(iso.slice(0, 4)) - 1911}/${iso.slice(5, 7)}`
}

/** 價差顯示：+3.2% / −1.5% */
export function signedPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(1)}%`
}

/** 疑似漏標說明文字；沒有空窗回傳 null */
export function gapNote(gaps: CancelGap[] | undefined): string | null {
  if (!gaps?.length) return null
  const spans = gaps.map(g => `${rocYm(g.from)}～${rocYm(g.to)}`).join('、')
  return `${spans} 之間沒有任何解約紀錄，可能是官方漏標或還沒從官網匯入，這段期間的解約數偏低。`
}

/** 解約資料起點，顯示用（110/07/01） */
export const CANCEL_FROM_LABEL = rocYmd(CANCEL_DATA_FROM)

/** 解約資料來源說明（各頁共用） */
export const CANCEL_SOURCE_NOTE =
  `解約以實價登錄官網的「預售屋解約註記」為準（開放資料會漏標後來才發生的解約，另從官網匯入），${CANCEL_FROM_LABEL} 實價登錄 2.0 上路後簽約的合約才看得到。`

/** 解約時間說明：解約多在交屋前後，近期簽約的解約數還會增加 */
export const CANCEL_TIMING_NOTE =
  '解約多發生在簽約後 1～3 年（交屋前後，中位數約兩年），越近簽約的合約，解約數之後還會再增加。'

/** 解約率口徑說明（建案頁、明細面板共用） */
export const CANCEL_RATE_NOTE =
  `解約率＝解約戶數 ÷ ${rocYm(CANCEL_DATA_FROM)} 以後簽約的成交戶數（含解約戶；同一戶解約後再賣只算一次）。${CANCEL_SOURCE_NOTE}${CANCEL_TIMING_NOTE}`

// ── 解約名單總表、市場頁解約段落（/api/cancellations） ─────────────────

/** 名單的一筆：單筆解約＋建案資訊 */
export interface CancelListRow extends CancelRow {
  district: string
  project_name: string
  building_type: string | null
}

/** 行政區 × 簽約季：簽約件數與後來解約的件數（CANCEL_DATA_FROM 以後簽約，一份合約一件） */
export interface SignedCell {
  district: string
  q: string
  signed: number
  cancels: number
}

export interface CancellationsResponse {
  rows: CancelListRow[]
  signed: SignedCell[]
  meta: CancelMeta
  /** 預售成交資料最晚的簽約日 */
  dataTo: string | null
}

const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v))

/** 資料庫一列 → CancelListRow（數字欄位轉 number） */
export function toCancelListRow(r: Record<string, unknown>): CancelListRow {
  return {
    serial_number:      String(r.serial_number),
    district:           String(r.district ?? ''),
    project_name:       String(r.project_name ?? ''),
    building_type:      (r.building_type as string | null) ?? null,
    transaction_date:   String(r.transaction_date ?? ''),
    cancel_date:        (r.cancel_date as string | null) ?? null,
    hold_days:          num(r.hold_days),
    unit_number:        (r.unit_number as string | null) ?? null,
    floor:              (r.floor as string | null) ?? null,
    total_floors:       num(r.total_floors),
    rooms:              Number(r.rooms ?? 0),
    area:               num(r.area),
    unit_price:         num(r.unit_price),
    total_price:        num(r.total_price),
    cancel_note:        (r.cancel_note as string | null) ?? null,
    resale_date:        (r.resale_date as string | null) ?? null,
    resale_unit_price:  num(r.resale_unit_price),
    resale_total_price: num(r.resale_total_price),
    resale_diff_pct:    num(r.resale_diff_pct),
  }
}

/** ISO 日期加減天數 */
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * 簽約到解約的典型天數，判斷簽約季的解約率是否偏低用。
 * 2026-12 從官網匯入後實測中位數約 720 天（110/7～112/10 簽約的合約中位數約 1,057 天，多在交屋前後解約）；
 * 只看開放資料時是 179 天，那是因為後來才發生的解約都漏掉了。
 */
export const TYPICAL_HOLD_DAYS = 720

/**
 * 依簽約季算的解約率是否明顯偏低：
 *  - 簽約後約兩年（典型解約時間）落在空窗裡 → 這段期間的解約沒揭露
 *  - 簽約後還不到兩年就到資料最後一天 → 還沒走到解約高峰
 */
export function signQuarterUnderstated(qStart: string, gaps: CancelGap[], dataTo: string | null): boolean {
  const probe = addDays(qStart, TYPICAL_HOLD_DAYS)
  if (dataTo && probe > dataTo) return true
  return gaps.some(g => probe > g.from && qStart < g.to)
}

/** 名單轉 CSV（含 BOM，Excel 直接開不會亂碼） */
export function cancellationsCsv(rows: CancelListRow[]): string {
  const head = ['行政區', '建案', '建物型態', '棟號', '樓層', '總樓層', '房數', '坪數', '簽約日', '解約日', '持有天數',
    '原約單價(萬/坪)', '原約總價(萬)', '再售日', '再售單價(萬/坪)', '再售總價(萬)', '再售價差(%)', '解約情形（官方原文）', '申報序號']
  const cell = (v: unknown) => {
    const s = v == null ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = rows.map(r => [
    r.district, r.project_name, r.building_type, r.unit_number, r.floor, r.total_floors, r.rooms || '', r.area,
    r.transaction_date, r.cancel_date, r.hold_days, r.unit_price, r.total_price,
    r.resale_date, r.resale_unit_price, r.resale_total_price, r.resale_diff_pct, r.cancel_note, r.serial_number,
  ].map(cell).join(','))
  return '\uFEFF' + [head.join(','), ...lines].join('\r\n')
}
