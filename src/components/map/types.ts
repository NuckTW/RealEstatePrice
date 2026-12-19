/** /api/map 回傳的一筆標記：預售按建案、成屋按去樓層地址聚合（座標為路名級） */
export interface MapMarker {
  location_key: string
  case_type: '預售' | '成屋'
  district: string
  display_name: string
  count: number
  unit_price: number
  avg_total: number
  avg_area?: number | null
  lat: number
  lon: number
  total_units?: number | null
  sold_total?: number | null
  sales_ratio?: number | null
  last_tx_month?: string | null
  /** 篩選期間內最新成交日 'YYYY-MM-DD'（情報欄依日期排序用） */
  last_tx_date?: string | null
  /** 成屋才有：由預售交屋紀錄配對推估的建案名稱（project_address_map，只帶信心高／中） */
  project_guess?: string | null
  project_conf?: '高' | '中' | null
  /** 預售解約（地圖開啟解約顯示時才有）：解約筆數、解約件均價、最近解約日 */
  cancel_count?: number | null
  cancel_unit_price?: number | null
  last_cancel_date?: string | null
  /** 只代表解約的標記：「只看解約」模式的全部標記，或「成交＋解約」模式中沒有成交標記的建案 */
  cancel_only?: boolean
}

/** /api/map-cancellations 回傳的一筆解約標記（依建案彙總） */
export interface CancelMarker {
  location_key: string
  district: string
  cancel_count: number
  cancel_unit_price: number | null
  cancel_avg_total: number | null
  last_cancel_date: string | null
  lat: number
  lon: number
}

/**
 * 依解約顯示模式組出地圖要畫的標記：
 *  - off ：原本的成交標記
 *  - with：成交標記帶上解約筆數；沒有成交標記的建案另外補一顆「只有解約」的標記
 *  - only：只畫解約標記（有成交標記的沿用其名稱、銷售資訊），count／unit_price 換成解約的數字
 */
export function mergeCancelMarkers(base: MapMarker[], cancels: CancelMarker[], mode: 'off' | 'with' | 'only'): MapMarker[] {
  if (mode === 'off') return base
  const baseByKey = new Map(base.filter(m => m.case_type === '預售').map(m => [m.location_key, m]))
  const asCancelOnly = (c: CancelMarker, b?: MapMarker): MapMarker => ({
    ...(b ?? {}),
    location_key: c.location_key,
    case_type: '預售',
    district: b?.district ?? c.district,
    display_name: b?.display_name ?? c.location_key,
    count: mode === 'only' ? c.cancel_count : 0,
    unit_price: c.cancel_unit_price ?? 0,
    avg_total: c.cancel_avg_total ?? 0,
    lat: c.lat,
    lon: c.lon,
    last_tx_date: mode === 'only' ? c.last_cancel_date : (b?.last_tx_date ?? null),
    cancel_count: c.cancel_count,
    cancel_unit_price: c.cancel_unit_price,
    last_cancel_date: c.last_cancel_date,
    cancel_only: true,
  })
  if (mode === 'only') return cancels.map(c => asCancelOnly(c, baseByKey.get(c.location_key)))

  const cancelByKey = new Map(cancels.map(c => [c.location_key, c]))
  const out = base.map(m => {
    const c = m.case_type === '預售' ? cancelByKey.get(m.location_key) : undefined
    return c ? { ...m, cancel_count: c.cancel_count, cancel_unit_price: c.cancel_unit_price, last_cancel_date: c.last_cancel_date } : m
  })
  for (const c of cancels) if (!baseByKey.has(c.location_key)) out.push(asCancelOnly(c))
  return out
}

/** 一組標記的解約摘要（「只看解約」模式的情報欄 KPI） */
export function summarizeCancels(markers: MapMarker[]) {
  const withC = markers.filter(m => (m.cancel_count ?? 0) > 0)
  const total = withC.reduce((s, m) => s + (m.cancel_count ?? 0), 0)
  const priced = withC.filter(m => (m.cancel_unit_price ?? 0) > 0)
  const latest = withC.map(m => m.last_cancel_date ?? '').sort().pop() || null
  return {
    projects: withC.length,
    total,
    medianPrice: weightedMedianPrice(priced.map(m => ({ ...m, unit_price: m.cancel_unit_price!, count: m.cancel_count ?? 1 }))),
    latest,
  }
}

/** 情報欄目前顯示的內容 */
export type Selection =
  | { kind: 'viewport' }
  | { kind: 'group'; title: string; keys: string[] }
  | { kind: 'project'; key: string; from?: Selection }
  | { kind: 'area'; shape: 'box'; bounds: [[number, number], [number, number]] }
  | { kind: 'area'; shape: 'point'; center: [number, number] }

/** 地圖工具 */
export type MapTool = 'none' | 'box' | 'point'

/** 落點半徑選項（公尺）：座標只到路段級，下限 800m */
export const POINT_RADII = [800, 1000, 1500, 2000] as const

/** 同一座標的標記 key（路名級座標，同一條路會共用一點） */
export function coordKey(m: Pick<MapMarker, 'lat' | 'lon'>): string {
  return `${m.lat.toFixed(5)},${m.lon.toFixed(5)}`
}

/**
 * 依成交筆數加權的中位單價：每個標記本身是一個建案的平均單價，
 * 用筆數加權比較接近「交易層級」的中位數，避免只賣 2 戶的案跟賣 300 戶的案同權重。
 */
export function weightedMedianPrice(markers: MapMarker[]): number | null {
  const v = markers.filter(m => m.unit_price > 0).map(m => ({ p: m.unit_price, w: Math.max(1, m.count) }))
  if (!v.length) return null
  v.sort((a, b) => a.p - b.p)
  const total = v.reduce((s, x) => s + x.w, 0)
  let acc = 0
  for (const x of v) {
    acc += x.w
    if (acc >= total / 2) return x.p
  }
  return v[v.length - 1].p
}

/** 一組標記的摘要（情報欄 KPI）；只代表解約的標記不算成交 */
export function summarize(all: MapMarker[]) {
  const markers = all.filter(m => !m.cancel_only)
  const presale = markers.filter(m => m.case_type === '預售')
  const txCount = markers.reduce((s, m) => s + (m.count || 0), 0)
  const ratios = presale.map(m => m.sales_ratio).filter((r): r is number => r != null)
  return {
    places: markers.length,
    presaleCount: presale.length,
    txCount,
    medianPrice: weightedMedianPrice(markers),
    avgSalesRatio: ratios.length ? Math.round(ratios.reduce((s, r) => s + r, 0) / ratios.length) : null,
  }
}

/** 兩點距離（公尺，haversine） */
export function distanceMeters(a: [number, number], b: [number, number]): number {
  const R = 6371000
  const toRad = (d: number) => d * Math.PI / 180
  const dLat = toRad(b[0] - a[0]), dLon = toRad(b[1] - a[1])
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

export interface Bounds { south: number; west: number; north: number; east: number }

export function inBounds(m: Pick<MapMarker, 'lat' | 'lon'>, b: Bounds): boolean {
  return m.lat >= b.south && m.lat <= b.north && m.lon >= b.west && m.lon <= b.east
}

/** 'YYYY-MM-DD' → '115/05/21' */
export function rocDate(ymd?: string | null): string {
  if (!ymd || ymd.length < 10) return ''
  return `${rocMonth(ymd)}/${ymd.slice(8, 10)}`
}

/** 'YYYY-MM' → '115/05' */
export function rocMonth(ym?: string | null): string {
  if (!ym || ym.length < 7) return ''
  return `${parseInt(ym.slice(0, 4)) - 1911}/${ym.slice(5, 7)}`
}
