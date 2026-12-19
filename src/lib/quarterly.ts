/**
 * 市場頁「總覽」的季別工具與 API 回傳型別（server 與 client 共用，不放任何 DB 依賴）
 * 季別一律用 'YYYYQn'（西元），顯示時才轉民國 '115Q2'。
 */

/** '2026-04' 或 '2026-04-15' → '2026Q2' */
export function quarterOf(isoDate: string): string {
  const y = isoDate.slice(0, 4)
  const m = parseInt(isoDate.slice(5, 7))
  return `${y}Q${Math.ceil(m / 3)}`
}

/** '2026Q2' → [2026, 2] */
function parseQuarter(q: string): [number, number] {
  return [parseInt(q.slice(0, 4)), parseInt(q.slice(5))]
}

/** 季別位移：shiftQuarter('2026Q1', -1) → '2025Q4' */
export function shiftQuarter(q: string, delta: number): string {
  const [y, n] = parseQuarter(q)
  const idx = y * 4 + (n - 1) + delta
  return `${Math.floor(idx / 4)}Q${(idx % 4) + 1}`
}

/** '2026Q2' → '115Q2' */
export function quarterLabel(q: string): string {
  const [y, n] = parseQuarter(q)
  return `${y - 1911}Q${n}`
}

/** '2026Q2' → '4–6 月' */
export function quarterMonths(q: string): string {
  const n = parseQuarter(q)[1]
  return `${n * 3 - 2}–${n * 3} 月`
}

/** '2026Q2' → '2026-04-01'（該季第一天） */
export function quarterStartDate(q: string): string {
  const [y, n] = parseQuarter(q)
  return `${y}-${String(n * 3 - 2).padStart(2, '0')}-01`
}

/** from、to 兩季之間（含頭尾）的所有季別 */
export function quarterRange(from: string, to: string): string[] {
  const out: string[] = []
  for (let q = from; q <= to; q = shiftQuarter(q, 1)) out.push(q)
  return out
}

// ── API 回傳型別（/api/market-quarterly） ─────────────────────────

/** 組成圖的 5 類建物型態 */
export type TypeGroup = 'tower' | 'mid' | 'house' | 'apt' | 'other'
/** 價格分組：condo = 住宅大樓＋華廈 */
export type PriceGroup = 'condo' | 'house' | 'apt'

export interface PriceStat {
  n: number
  up25: number; up50: number; up75: number   // 單價（萬/坪）
  tp25: number; tp50: number; tp75: number   // 總價（萬）
}

/** 某一季、成屋或預售其中一邊 */
export interface SegQuarter {
  n: number                                  // 件數（全型態）
  sales: number                              // 金額（億，全型態）
  types: Record<TypeGroup, number>           // 各型態件數
  price: Partial<Record<PriceGroup, PriceStat>>
}

/** 同口徑價差（預售相對成屋，%）與實際納入的樣本 */
export interface GapStat {
  pct: number | null
  preN: number      // 納入計算的預售筆數
  exN: number       // 納入計算的成屋筆數
  cells: number     // 納入的格子數（行政區 × 坪數帶）
}

export interface QuarterRow {
  q: string          // '2026Q2'
  label: string      // '115Q2'
  incomplete: boolean
  ex: SegQuarter
  pre: SegQuarter
  gapNew: GapStat    // 對屋齡 0–10 年成屋
  gapAll: GapStat    // 對不限屋齡成屋
}

export interface DistrictGapRow {
  district: string
  preTotal: number   // 期間內大樓＋華廈預售總筆數
  gapNew: GapStat
  gapAll: GapStat
}

export interface QuarterlyResponse {
  lastDate: string | null
  backfillMonths: number          // 視為申報中的月數
  latestComplete: string | null   // 最近一個完整季
  minCellN: number                // 價差每格最少筆數
  quarters: QuarterRow[]
  districtGap: { from: string; to: string; rows: DistrictGapRow[] } | null
}
