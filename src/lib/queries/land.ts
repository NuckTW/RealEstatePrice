/**
 * 土地獵地查詢（/api/land/*）
 *
 * 行情口徑（LAND_SCOPE_SQL）：中位數只算「市場上一般人買得到的開發用地」，排除：
 *   - 持分與混合移轉（約 4 成，多半是共有人之間買賣）；子表缺地號、判斷不了的件也排除
 *   - 特殊關係、共有土地買賣、政府協議價購、債務抵償
 *   - 公設保留地（備註）與道路／公共設施用地（分區）：多半是容積移轉或既成巷道
 *   - 政府機關標讓售、承購、地清標售：官方沒分開「標售」與「讓售」，讓售常遠低於市價
 *   - 未滿 10 坪（MIN_SCOPE_PING）：鄰地合併、畸零小塊、巷道邊角，單價極端
 * 獵地清單與地段行情可切換「全部交易」，每筆標出被排除的原因（lib/land.ts 的 NOTE_TAGS）。
 *
 * 單位：地坪單價＝unit_price_sqm × 3.3058 / 10000（萬/坪）；面積換坪÷3.3058。
 */
import { cachedQuery, type Row } from './client'
import { escapeSqlString } from '@/lib/filters'
import { SQM_PER_PING, MIN_SCOPE_PING } from '@/lib/land'

/** 季序列起點：土地從 108S3 季檔起入庫，2019 年的季度不完整 */
export const LAND_START = '2020-01-01'

const QUARTER_SQL = (p: string) =>
  `TO_CHAR(${p}transaction_date, 'YYYY') || 'Q' || EXTRACT(QUARTER FROM ${p}transaction_date)::int`

/**
 * 分區分組（見 lib/land.ts 的 ZoneClass）。都市土地的分區欄有兩種寫法：
 * 單字（住、商、工、農）與「都市：其他:第五種住宅區」這類全名；道路公設要先判斷，
 * 避免「道路用地(兼供河川使用)」之類被歸到其他類。
 */
export const ZONE_CLASS_SQL = (p = '') => `
  CASE
    WHEN ${p}urban_zone IS NOT NULL THEN CASE
      WHEN ${p}urban_zone ~ '(道路|道$|道路地|公共設施|停車場|綠地|公園|廣場|河川|學校|機關|市場|鐵路|溝|排水|堤防|水利|墓|變電|加油|郵政|電信|自來水|污水|垃圾|體育|社教|文教|醫療|抽水|滯洪|人行|兒童遊樂)' THEN 'pub'
      WHEN ${p}urban_zone IN ('住', '都市：住') OR ${p}urban_zone LIKE '%住宅%' THEN 'res'
      WHEN ${p}urban_zone IN ('商', '都市：商') OR ${p}urban_zone LIKE '%商業%' THEN 'com'
      WHEN ${p}urban_zone IN ('工', '都市：工') OR ${p}urban_zone LIKE '%工業%' THEN 'ind'
      WHEN ${p}urban_zone IN ('農', '都市：農') OR ${p}urban_zone ~ '(農業|保護區)' THEN 'uagr'
      ELSE 'uoth' END
    WHEN ${p}non_urban_category IN ('甲種建築用地', '乙種建築用地', '丙種建築用地', '丁種建築用地') THEN 'nbld'
    WHEN ${p}non_urban_category IN ('農牧用地', '養殖用地', '林業用地') THEN 'nagr'
    WHEN ${p}non_urban_category IS NOT NULL OR ${p}non_urban_zone IS NOT NULL THEN 'noth'
    ELSE 'unk' END`

/** 備註排除關鍵字（與 lib/land.ts NOTE_TAGS 裡 excluded=true 的項目一致） */
const EXCLUDED_NOTES_RE = '(特殊關係|共有土地|協議價購|債權債務|債務抵償|公共設施保留地|政府機關|標讓售|承購|地清)'

/** 行情口徑（布林運算式），見檔頭 */
export const LAND_SCOPE_SQL = (p = '') => `(
  ${p}share_type = '全筆'
  AND ${p}unit_price_sqm > 0 AND ${p}total_price > 0 AND ${p}land_area_sqm >= ${MIN_SCOPE_PING * SQM_PER_PING}
  AND (${ZONE_CLASS_SQL(p)}) <> 'pub'
  AND COALESCE(${p}notes, '') !~ '${EXCLUDED_NOTES_RE}'
)`

const UNIT_WAN = (p = '') => `${p}unit_price_sqm * ${SQM_PER_PING} / 10000`
const AREA_PING = (p = '') => `${p}land_area_sqm / ${SQM_PER_PING}`

/** 土地資料最新交易日 */
export function fetchLandMeta(): Promise<Row[]> {
  return cachedQuery(`SELECT MAX(transaction_date)::text AS last_date FROM land_transactions`)
}

/** 各季 × 分區：全部件數、行情件數、行情金額、地坪單價四分位、中位面積 */
export function fetchLandQuarterly(district: string | null): Promise<Row[]> {
  const d = district ? `AND district = '${escapeSqlString(district)}'` : ''
  return cachedQuery(`
    WITH b AS (
      SELECT ${QUARTER_SQL('')} AS q, ${ZONE_CLASS_SQL()} AS zc, ${LAND_SCOPE_SQL()} AS ok,
             ${UNIT_WAN()} AS up, ${AREA_PING()} AS ap, total_price
      FROM land_transactions
      WHERE transaction_date >= '${LAND_START}' ${d}
    )
    SELECT q, zc,
      COUNT(*)::int                                                                         AS n_all,
      COUNT(*) FILTER (WHERE ok)::int                                                        AS n,
      ROUND((COALESCE(SUM(total_price) FILTER (WHERE ok), 0) / 100000000.0)::numeric, 2)     AS sales,
      ROUND((percentile_cont(0.25) WITHIN GROUP (ORDER BY up) FILTER (WHERE ok))::numeric, 2) AS p25,
      ROUND((percentile_cont(0.5)  WITHIN GROUP (ORDER BY up) FILTER (WHERE ok))::numeric, 2) AS p50,
      ROUND((percentile_cont(0.75) WITHIN GROUP (ORDER BY up) FILTER (WHERE ok))::numeric, 2) AS p75,
      ROUND((percentile_cont(0.5)  WITHIN GROUP (ORDER BY ap) FILTER (WHERE ok))::numeric, 0) AS area_med
    FROM b
    GROUP BY 1, 2
    ORDER BY 1, 2
  `)
}

/** 指定期間：各區 × 分區的行情件數與中位地坪單價 */
export function fetchLandDistrictTable(from: string, to: string): Promise<Row[]> {
  return cachedQuery(`
    SELECT district, ${ZONE_CLASS_SQL()} AS zc, COUNT(*)::int AS n,
      ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY ${UNIT_WAN()}))::numeric, 2) AS p50
    FROM land_transactions
    WHERE transaction_date >= '${from}' AND transaction_date < '${to}' AND ${LAND_SCOPE_SQL()}
    GROUP BY 1, 2
  `)
}

/**
 * 指定期間：各區預售大樓＋華廈的中位單價（銷坪地價試算的對照價）。
 * 口徑跟市場頁總覽一致：住宅用途、排除特殊關係。
 */
export function fetchPresaleByDistrict(from: string, to: string): Promise<Row[]> {
  return cachedQuery(`
    SELECT district, COUNT(*)::int AS n,
      ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY unit_price_sqm * ${SQM_PER_PING} / 10000))::numeric, 1) AS p50
    FROM transactions
    WHERE is_presale = true
      AND unit_price_sqm > 0 AND total_price > 0
      AND transaction_date >= '${from}' AND transaction_date < '${to}'
      AND main_use IN ('住家用', '住商用', '見其他登記事項')
      AND COALESCE(notes, '') NOT LIKE '%特殊關係%'
      AND (TRIM(building_type) LIKE '住宅大樓%' OR TRIM(building_type) LIKE '華廈%')
    GROUP BY 1
  `)
}

// ── 獵地清單 ─────────────────────────────────────────────────

export interface LandWhereInput {
  district?: string | null
  zone?: string | null
  minPing?: number | null
  maxPing?: number | null
  from?: string | null     // 'YYYY-MM-DD'（含）
  section?: string | null
  q?: string | null        // 地段關鍵字（模糊）
  scope: 'clean' | 'all'
}

/** 組 WHERE（呼叫端負責驗證：district／zone 必須是白名單值，日期必須是 YYYY-MM-DD） */
export function buildLandWhere(w: LandWhereInput): string {
  const c: string[] = []
  if (w.district) c.push(`district = '${escapeSqlString(w.district)}'`)
  if (w.zone) c.push(`(${ZONE_CLASS_SQL()}) = '${escapeSqlString(w.zone)}'`)
  if (w.minPing != null) c.push(`land_area_sqm >= ${w.minPing * SQM_PER_PING}`)
  if (w.maxPing != null) c.push(`land_area_sqm < ${w.maxPing * SQM_PER_PING}`)
  if (w.from) c.push(`transaction_date >= '${w.from}'`)
  if (w.section) c.push(`section = '${escapeSqlString(w.section)}'`)
  if (w.q) c.push(`section LIKE '%${escapeSqlString(w.q).replace(/[%_\\]/g, '\\$&')}%'`)
  if (w.scope === 'clean') c.push(LAND_SCOPE_SQL())
  return c.length ? c.join(' AND ') : 'TRUE'
}

export const DEAL_SORTS = {
  date: 'transaction_date',
  total: 'total_price',
  unit: 'unit_price_sqm',
  area: 'land_area_sqm',
} as const
export type DealSort = keyof typeof DEAL_SORTS

export function fetchLandDeals(where: string, sort: DealSort, desc: boolean, limit: number, offset: number): Promise<Row[]> {
  const dir = desc ? 'DESC' : 'ASC'
  return cachedQuery(`
    SELECT t.serial_number AS serial, t.transaction_date::text AS date, t.district, t.location, t.section,
      ${ZONE_CLASS_SQL('t.')} AS zc,
      COALESCE(t.urban_zone, NULLIF(CONCAT_WS('・', t.non_urban_zone, t.non_urban_category), '')) AS zone_text,
      ROUND((${AREA_PING('t.')})::numeric, 1)      AS area_ping,
      ROUND((t.total_price / 10000.0)::numeric, 0) AS total_wan,
      ROUND((${UNIT_WAN('t.')})::numeric, 2)       AS unit_wan,
      t.parcel_count, t.share_type, t.notes,
      ${LAND_SCOPE_SQL('t.')}                      AS in_scope,
      (SELECT json_agg(json_build_array(p.section, p.parcel_no) ORDER BY p.seq)
         FROM land_parcels p WHERE p.serial_number = t.serial_number) AS parcels
    FROM land_transactions t
    WHERE ${where /* 外層只有 t 一張表，未加前綴的欄位都指向 t；子查詢的欄位一律寫 p. */}
    ORDER BY t.${DEAL_SORTS[sort]} ${dir} NULLS LAST, t.serial_number
    LIMIT ${limit} OFFSET ${offset}
  `)
}

export function countLandDeals(where: string): Promise<Row[]> {
  return cachedQuery(`SELECT COUNT(*)::int AS n FROM land_transactions WHERE ${where}`)
}

// ── 地段行情 ─────────────────────────────────────────────────

/** 各地段：全部件數、行情件數、地坪單價四分位、最近一筆行情交易 */
export function fetchLandSections(where: string, limit: number): Promise<Row[]> {
  return cachedQuery(`
    WITH b AS (
      SELECT section, district, transaction_date, ${UNIT_WAN()} AS up, ${LAND_SCOPE_SQL()} AS ok
      FROM land_transactions
      WHERE section IS NOT NULL AND ${where}
    ),
    last_ok AS (
      SELECT DISTINCT ON (section, district) section, district, transaction_date, up
      FROM b WHERE ok ORDER BY section, district, transaction_date DESC
    )
    SELECT b.section, b.district,
      COUNT(*)::int                                                                           AS n_all,
      COUNT(*) FILTER (WHERE b.ok)::int                                                        AS n,
      ROUND((percentile_cont(0.25) WITHIN GROUP (ORDER BY b.up) FILTER (WHERE b.ok))::numeric, 2) AS p25,
      ROUND((percentile_cont(0.5)  WITHIN GROUP (ORDER BY b.up) FILTER (WHERE b.ok))::numeric, 2) AS p50,
      ROUND((percentile_cont(0.75) WITHIN GROUP (ORDER BY b.up) FILTER (WHERE b.ok))::numeric, 2) AS p75,
      MAX(l.transaction_date)::text                                                            AS last_date,
      ROUND(MAX(l.up)::numeric, 2)                                                             AS last_unit
    FROM b LEFT JOIN last_ok l ON l.section = b.section AND l.district = b.district
    GROUP BY 1, 2
    ORDER BY n DESC, n_all DESC, b.section
    LIMIT ${limit}
  `)
}
