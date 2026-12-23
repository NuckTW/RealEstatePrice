/**
 * 土地獵地：前後端共用的分組、級距、標籤與型別（不 import 任何伺服器端模組）
 *
 * 資料表：land_transactions（交易標的＝土地）＋ land_parcels（各筆地號），見
 * supabase/migrations/20261210_land_transactions.sql 與 scripts/land_import.py。
 */

/** 和 FilterBar 的 TAINAN_DISTRICTS 相同（那個檔案是 client component，伺服器端不能 import） */
export const LAND_DISTRICTS = [
  '中西區', '東區', '南區', '北區', '安平區', '安南區',
  '永康區', '歸仁區', '新化區', '左鎮區', '玉井區', '楠西區',
  '南化區', '仁德區', '關廟區', '龍崎區', '官田區', '麻豆區',
  '佳里區', '西港區', '七股區', '將軍區', '學甲區', '北門區',
  '新營區', '後壁區', '白河區', '東山區', '六甲區', '下營區',
  '柳營區', '鹽水區', '善化區', '大內區', '山上區', '新市區', '安定區',
] as const

export function isLandDistrict(v: string | null | undefined): v is (typeof LAND_DISTRICTS)[number] {
  return !!v && (LAND_DISTRICTS as readonly string[]).includes(v)
}

// ── 分區分組 ──────────────────────────────────────────────────

/**
 * res 都市住宅區、com 商業區、ind 工業區、uagr 都市農業／保護區、pub 道路與公共設施用地、uoth 都市其他、
 * nbld 非都市建地（甲乙丙丁種建築用地）、nagr 非都市農牧／養殖／林業、noth 非都市其他、unk 無分區資料
 */
export type ZoneClass = 'res' | 'com' | 'ind' | 'uagr' | 'pub' | 'uoth' | 'nbld' | 'nagr' | 'noth' | 'unk'

/** 行情統計顯示的分組（道路公設、其他類樣本雜、不畫） */
export const MARKET_ZONES = ['res', 'com', 'ind', 'nbld', 'uagr', 'nagr'] as const
export type MarketZone = (typeof MARKET_ZONES)[number]

export const ZONE_META: Record<ZoneClass, { label: string; short: string; color: string }> = {
  res:  { label: '都市住宅區',   short: '住宅區',   color: 'var(--series-1)' },
  com:  { label: '都市商業區',   short: '商業區',   color: 'var(--series-3)' },
  ind:  { label: '都市工業區',   short: '工業區',   color: 'var(--series-7)' },
  nbld: { label: '非都市建地',   short: '非都建地', color: 'var(--series-2)' },
  uagr: { label: '都市農業區',   short: '都市農業', color: 'var(--series-6)' },
  nagr: { label: '非都市農地',   short: '非都農地', color: 'var(--series-8)' },
  pub:  { label: '道路／公設用地', short: '道路公設', color: 'var(--text-faint)' },
  uoth: { label: '都市其他',     short: '都市其他', color: 'var(--text-faint)' },
  noth: { label: '非都市其他',   short: '非都其他', color: 'var(--text-faint)' },
  unk:  { label: '分區不明',     short: '不明',     color: 'var(--text-faint)' },
}

/** 篩選選單用（獵地清單、地段行情） */
export const ZONE_FILTER_OPTIONS: { id: ZoneClass; label: string }[] = [
  { id: 'res', label: '都市住宅區' }, { id: 'com', label: '都市商業區' }, { id: 'ind', label: '都市工業區' },
  { id: 'nbld', label: '非都市建地' }, { id: 'uagr', label: '都市農業區' }, { id: 'nagr', label: '非都市農地' },
  { id: 'pub', label: '道路／公設用地' }, { id: 'uoth', label: '都市其他' }, { id: 'noth', label: '非都市其他' },
]

export function isZoneClass(v: string | null | undefined): v is ZoneClass {
  return !!v && v in ZONE_META
}

// ── 面積級距（坪） ────────────────────────────────────────────

export const SQM_PER_PING = 3.3058

/**
 * 行情口徑的最小面積（坪）：未滿 10 坪多半是鄰地合併、畸零小塊或巷道邊角，
 * 單價極端（近 4 季住宅區未滿 10 坪的件 P25–P75 約 6–27 萬/坪），不代表一般建地行情
 */
export const MIN_SCOPE_PING = 10

/** 開發商常用的基地規模分級：零星／透天危老、中型大樓、大基地 */
export const SIZE_BANDS = [
  { id: 's',  label: '< 100 坪',       min: 0,   max: 100 },
  { id: 'm',  label: '100–300 坪',     min: 100, max: 300 },
  { id: 'l',  label: '300–600 坪',     min: 300, max: 600 },
  { id: 'xl', label: '600 坪以上',     min: 600, max: null },
] as const
export type SizeBand = (typeof SIZE_BANDS)[number]['id']

export function isSizeBand(v: string | null | undefined): v is SizeBand {
  return SIZE_BANDS.some(b => b.id === v)
}

// ── 非都市建地法定建蔽／容積（非都市土地使用管制規則第 9 條） ──

export const NON_URBAN_FAR: Record<string, { coverage: number; far: number }> = {
  甲種建築用地: { coverage: 60, far: 240 },
  乙種建築用地: { coverage: 60, far: 240 },
  丙種建築用地: { coverage: 40, far: 120 },
  丁種建築用地: { coverage: 70, far: 300 },
}

// ── 備註標籤 ──────────────────────────────────────────────────

/** 備註關鍵字 → 標籤；excluded = 行情統計會排除（與 queries/landScope.ts 的 LAND_SCOPE_SQL 一致） */
export const NOTE_TAGS: { label: string; re: RegExp; excluded: boolean }[] = [
  { label: '特殊關係',   re: /特殊關係|共有土地/,            excluded: true },
  { label: '協議價購',   re: /協議價購/,                    excluded: true },
  { label: '債務抵償',   re: /債權債務|債務抵償/,            excluded: true },
  { label: '公設保留地', re: /公共設施保留地/,               excluded: true },
  { label: '政府標讓售', re: /政府機關|標讓售|承購/,          excluded: true },
  { label: '地清標售',   re: /地清/,                        excluded: true },
  { label: '抵費地',     re: /抵費地/,                      excluded: false },  // 重劃區抵費地標售：接近市價的定錨價
  { label: '畸零地',     re: /畸零地/,                      excluded: false },
  { label: '有地上物',   re: /未登記建物|增建|農作物|農業設施/, excluded: false },
  { label: '急買急賣',   re: /急買急賣/,                    excluded: false },
  { label: '重建效益',   re: /重建|重劃|都更|合併使用/,       excluded: false },
  { label: '含稅費',     re: /增值稅|稅費|仲介費|服務費/,     excluded: false },
]

export function noteTags(notes: string | null | undefined): { label: string; excluded: boolean }[] {
  if (!notes) return []
  return NOTE_TAGS.filter(t => t.re.test(notes)).map(({ label, excluded }) => ({ label, excluded }))
}

/** 官方 8 碼地號 → 顯示格式：'01380003' → '138-3'、'10120000' → '1012' */
export function formatParcelNo(no: string | null | undefined): string {
  if (!no || !/^\d{8}$/.test(no)) return no ?? ''
  const main = String(parseInt(no.slice(0, 4), 10))
  const sub = parseInt(no.slice(4), 10)
  return sub ? `${main}-${sub}` : main
}

/** [[地段, 地號], ...] → '三德段 1012、1013-1；新市段 5'（重複地號只列一次） */
export function formatParcels(parcels: [string | null, string | null][] | null | undefined): string {
  if (!parcels?.length) return ''
  const bySection = new Map<string, string[]>()
  for (const [sec, no] of parcels) {
    const k = sec ?? ''
    if (!bySection.has(k)) bySection.set(k, [])
    const list = bySection.get(k)!
    const f = formatParcelNo(no)
    if (!list.includes(f)) list.push(f)  // 持分移轉常把同一筆地號拆成多列（不同權利範圍），顯示時合併
  }
  return [...bySection].map(([s, nos]) => `${s} ${nos.join('、')}`.trim()).join('；')
}

// ── API 回應型別 ─────────────────────────────────────────────

export interface ZoneStat {
  n: number          // 行情交易筆數（已排除口徑外的件）
  p25: number | null // 地坪單價（萬/坪）
  p50: number | null
  p75: number | null
  areaMed: number | null // 中位面積（坪）
}

export interface LandQuarterRow {
  q: string
  label: string
  incomplete: boolean
  nAll: number   // 全部土地交易（含口徑外）
  n: number      // 行情交易
  sales: number  // 行情交易金額（億）
  zones: Partial<Record<MarketZone, ZoneStat>>
}

export interface LandDistrictRow {
  district: string
  zones: Partial<Record<MarketZone, { n: number; p50: number | null }>>
}

export interface PresaleDistrictRow {
  district: string
  n: number
  p50: number | null // 預售大樓＋華廈中位單價（萬/坪）
}

export interface LandMarketResponse {
  lastDate: string
  backfillMonths: number
  latestComplete: string | null
  district: string | null
  quarters: LandQuarterRow[]
  /** 最近 4 個完整季：各區 × 分區中位地坪單價 */
  districtTable: { from: string; to: string; rows: LandDistrictRow[] } | null
  /** 最近 4 個完整季（房地資料）：各區預售大樓＋華廈中位單價，銷坪地價試算用 */
  presale: { from: string; to: string; rows: PresaleDistrictRow[] } | null
}

export interface LandDealRow {
  serial: string
  date: string
  district: string
  location: string | null
  section: string | null
  zone: ZoneClass
  zoneText: string | null
  areaPing: number | null
  totalWan: number | null
  unitWan: number | null
  parcelCount: number | null
  shareType: string | null
  notes: string | null
  inScope: boolean
  parcels: [string | null, string | null][] | null
}

export interface LandDealsResponse {
  rows: LandDealRow[]
  total: number
  limit: number
  offset: number
}

export interface LandSectionRow {
  section: string
  district: string
  n: number          // 行情交易
  nAll: number       // 全部
  p25: number | null
  p50: number | null
  p75: number | null
  lastDate: string | null
  lastUnit: number | null
}

export interface LandSectionsResponse {
  from: string
  rows: LandSectionRow[]
}
