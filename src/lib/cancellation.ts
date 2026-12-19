/**
 * 預售解約：前後端共用的口徑常數、型別與顯示用工具（不含資料庫存取，可在 client 元件引用）
 * 查詢本身在 src/lib/queries/cancellations.ts
 */

/** 官方開始揭露「解約情形」的簽約日（113S1 季檔最早的交易日）；解約率只算這天以後的成交 */
export const CANCEL_DATA_FROM = '2023-11-11'

/** 解約日前後的空窗超過這麼多天，視為官方可能漏標（正常情況每月都有解約） */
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
  return `官方資料在 ${spans} 之間沒有任何解約紀錄，疑似漏標，這段期間的解約可能沒有揭露。`
}

/** 解約率口徑說明（建案頁、明細面板共用） */
export const CANCEL_RATE_NOTE =
  `解約率＝解約戶數 ÷ ${rocYm(CANCEL_DATA_FROM)} 以後簽約的成交戶數（含解約戶；同一戶解約後再賣只算一次）。官方 113 年第 1 季起才揭露解約情形，更早的簽約看不出是否解約。`
