/**
 * 在售建案（/selling）共用的型別、名稱與合併規則。
 * 程式判斷（sales_projects）與人工確認（sales_project_reviews）分兩張表存，在 mergeReview() 合併：
 * 人工優先；但確認之後冒出新證據（例：標了完銷卻又有新成交）就標「需重新確認」。
 */

/** 地圖上的分類 */
export type SellingStatus = 'presale' | 'new_filing' | 'new_house' | 'unsure' | 'sold_out' | 'closed'
/** 人工確認的結果 */
export type ReviewStatus = 'selling' | 'sold_out' | 'not_found' | 'not_started'
export type BuildStatus = 'completed' | 'started' | 'unknown'
export type LocPrecision = 'manual' | 'parcel' | 'parcel_near' | 'road' | 'section'
export type Confidence = 'high' | 'medium' | 'low'

/** sales_projects 一列（日期都是 'YYYY-MM-DD'） */
export interface SalesProjectRow {
  project_key: string
  project_name: string
  tx_name: string | null
  district: string
  address: string | null
  builder: string | null
  building_type: string | null
  auto_status: SellingStatus
  auto_confidence: Confidence
  auto_reason: string
  total_units: number | null
  sold_presale: number
  cancel_count: number
  last_presale_date: string | null
  first_sales_after: number
  last_first_sale: string | null
  unit_price: number | null
  declare_date: string | null
  selling_period: string | null
  build_status: BuildStatus
  permit_nos: string[]
  permit_date: string | null
  started_on: string | null
  first_reg_date: string | null
  land_lots: string | null
  lat: number | null
  lon: number | null
  loc_precision: Exclude<LocPrecision, 'manual'> | null
}

/** sales_project_reviews 一列 */
export interface ReviewRow {
  project_key: string
  status: ReviewStatus | null
  lat: number | null
  lon: number | null
  checked_at: string | null
}

/** 合併後給前端用的一案 */
export interface SellingProject extends Omit<SalesProjectRow, 'loc_precision'> {
  status: SellingStatus
  confidence: Confidence
  loc_precision: LocPrecision | null
  /** 公開的部分；備註是內部筆記，不放進來（要密碼，另外走 /api/selling/review 讀） */
  review: { status: ReviewStatus | null; checkedAt: string | null } | null
  /** 需要重新確認的原因；null＝不用 */
  recheck: string | null
}

export const STATUS_META: Record<SellingStatus, { label: string; short: string; color: string; desc: string }> = {
  presale:    { label: '預售在售',   short: '預', color: '#c0613d', desc: '還沒完工，近一年有成交申報' },
  new_filing: { label: '新備查',     short: '備', color: '#2f7fb5', desc: '一年內備查，還沒有成交申報' },
  new_house:  { label: '新成屋',     short: '新', color: '#1f8f82', desc: '已完工，近 6 個月還有成交（推估）' },
  unsure:     { label: '待確認',     short: '？', color: '#8a8071', desc: '資料看不出是否還在賣' },
  sold_out:   { label: '完銷',       short: '完', color: '#5d564b', desc: '申報成交達 95% 戶數，或人工確認完銷' },
  closed:     { label: '完工逾 2 年', short: '舊', color: '#5d564b', desc: '完工超過 2 年且沒有近期成交' },
}
/** 篩選列的順序；closed 案數多、參考價值低，不放上地圖 */
export const MAP_STATUSES: SellingStatus[] = ['presale', 'new_filing', 'new_house', 'unsure', 'sold_out']
export const DEFAULT_STATUSES: SellingStatus[] = ['presale', 'new_filing', 'new_house']

export const REVIEW_META: Record<ReviewStatus, string> = {
  selling: '確認在售', sold_out: '確認完銷', not_found: '查無銷售資訊', not_started: '還沒開賣',
}
export const BUILD_META: Record<BuildStatus, string> = {
  completed: '已完工', started: '已申報開工', unknown: '已領建照，開工與否未知',
}
export const PRECISION_META: Record<LocPrecision, string> = {
  manual: '人工標定', parcel: '基地地號中心', parcel_near: '同母號的鄰近地號', road: '路段代表點，非精確位置', section: '地段中心，非精確位置',
}
export const CONFIDENCE_META: Record<Confidence, string> = { high: '高', medium: '中', low: '低' }

/** 台南範圍（人工標定位置的檢查，與資料表 CHECK 相同） */
export const TAINAN_BOUNDS = { south: 22.5, north: 23.6, west: 119.8, east: 120.8 }

/** 「確認在售」超過這個天數、期間又沒有新成交，就請人再看一次 */
export const RECHECK_DAYS = 90
const DAY_MS = 86_400_000

/** 確認之後才發生的事，會讓人工判斷失效 */
function recheckReason(p: SalesProjectRow, r: ReviewRow, now: number): string | null {
  if (!r.status || !r.checked_at) return null
  const checked = r.checked_at.slice(0, 10)
  const latest = [p.last_presale_date, p.last_first_sale].filter((d): d is string => !!d).sort().pop() ?? null
  const newDeal = latest != null && latest > checked
  if (r.status !== 'selling') return newDeal ? `確認後又有成交（${latest}）` : null
  if (p.first_reg_date && p.first_reg_date > checked) return `確認後已完工登記（${p.first_reg_date}）`
  if (!newDeal && now - Date.parse(r.checked_at) > RECHECK_DAYS * DAY_MS) return `確認已超過 ${RECHECK_DAYS} 天，期間沒有新成交`
  return null
}

export function mergeReview(p: SalesProjectRow, r: ReviewRow | undefined, now: number): SellingProject {
  let status = p.auto_status, confidence = p.auto_confidence
  const recheck = r ? recheckReason(p, r, now) : null
  if (r?.status) {
    if (r.status === 'selling') status = p.first_reg_date ? 'new_house' : 'presale'
    else if (r.status === 'sold_out') status = 'sold_out'
    else if (r.status === 'not_started') status = p.first_reg_date ? 'unsure' : 'new_filing'
    else status = 'unsure'
    confidence = recheck ? 'low' : 'high'
  }
  const moved = r?.lat != null && r?.lon != null
  return {
    ...p,
    status, confidence, recheck,
    lat: moved ? Number(r!.lat) : p.lat != null ? Number(p.lat) : null,
    lon: moved ? Number(r!.lon) : p.lon != null ? Number(p.lon) : null,
    loc_precision: moved ? 'manual' : p.loc_precision,
    review: r ? { status: r.status, checkedAt: r.checked_at } : null,
  }
}

/** 已申報售出（預售＋完工後推估首售） */
export const soldOf = (p: Pick<SellingProject, 'sold_presale' | 'first_sales_after' | 'first_reg_date'>) =>
  p.sold_presale + (p.first_reg_date ? p.first_sales_after : 0)

/** 西元 'YYYY-MM-DD' → 民國 '115/3/2' */
export function rocDay(d: string | null | undefined): string {
  if (!d) return '—'
  const [y, m, day] = d.slice(0, 10).split('-').map(Number)
  return `${y - 1911}/${m}/${day}`
}

/** 備查的銷售期間原文整理成好讀的樣子：「自售:無;代銷:1141103~1160606;」→「代銷 114/11/3～116/6/6」 */
export function readablePeriod(raw: string | null | undefined): string {
  if (!raw) return ''
  return raw
    .replace(/&#\d+;/g, '')                                       // 原始檔殘留的控制字元編碼
    .replace(/(?<!\d)(\d{2,3})(\d{2})(\d{2})(?!\d)/g, (_, y, m, d) => `${+y}/${+m}/${+d}`)
    .split(';').map(t => t.trim()).filter(t => t && !/^((自售|代銷)[:：])?無$/.test(t))
    .map(t => t.replace(/^(自售|代銷)[:：]\s*/, '$1 ').replace(/[~～]\s*[.·．]*\s*$/, ' 起').replace(/~/g, '～'))
    .join('；')
}

/**
 * 外部網站查詢連結：用 Google 限定網站搜尋，由人點開自己看。
 * ⚠️ 591 服務條款第 30 條禁止爬蟲，樂居擋自動讀取 → 程式不可以去抓這兩站，也不要存它們的內容。
 */
export function lookupLinks(p: Pick<SellingProject, 'project_name' | 'district'>) {
  const g = (site: string) => `https://www.google.com/search?q=${encodeURIComponent(`site:${site} ${p.project_name} 台南 ${p.district}`)}`
  return [
    { label: '591 新建案', href: g('newhouse.591.com.tw') },
    { label: '樂居', href: g('leju.com.tw') },
    { label: 'Google', href: `https://www.google.com/search?q=${encodeURIComponent(`${p.project_name} 台南 ${p.district} 建案`)}` },
  ]
}
