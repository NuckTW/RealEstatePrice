/**
 * 市場頁「總覽」季粒度查詢（/api/market-quarterly）
 *
 * 全市口徑（不吃篩選列），成屋與預售分開統計。共用規則：
 *   - 起點 2021-07-01：實價登錄 2.0 上路，建商自售預售才全面申報；之前的預售件數不完整，放進來會誤判成長
 *   - 只算住宅：主要用途限住家用、住商用，以及預售常見的「見其他登記事項」。
 *     南科廠房常被標成透天厝或華廈（主要用途寫工業用、辦公用、其他），單筆動輒上百億，
 *     2026-04 一筆 148.5 億就讓當季成屋金額翻倍；限定用途後單筆最高約 5 億
 *   - 排除備註含「特殊關係」的交易（親友、員工、共有人間買賣，價格不具代表性）
 *   - 成屋排除「預售交屋過戶」的二次申報：備註「預售屋、或土地及建物分件登記」那批是預售交屋時再報一次、
 *     交易日沿用當年簽約日，會跟預售那筆重複計算，而且是舊約價格。另外交易年早於完工年（屋齡 < 0）
 *     的成屋也是同一回事（簽約時房子還沒蓋好），一併排除。
 *     2026-12 實測：2022 年以來成屋約 22% 是這類件；不排除的話，越近的季度交屋件越少，成屋量會「看起來」一路下滑
 *   - 透天厝的單價含土地，不跟大樓、華廈混算中位單價：價格一律依型態分組，透天另外給中位總價
 *
 * 單價換算：unit_price_sqm × 3.3058 / 10000（萬/坪）；中位數與四分位用 percentile_cont。
 */
import { cachedQuery, type Row } from './client'

/** 季度序列起點（含），見檔頭說明 */
export const QUARTERLY_START = '2021-07-01'

/** 'YYYYQn' */
const QUARTER_SQL = (p: string) =>
  `TO_CHAR(${p}transaction_date, 'YYYY') || 'Q' || EXTRACT(QUARTER FROM ${p}transaction_date)::int`

/** 屋齡（交易年 − 完工年）；完工年月格式不對時為 NULL。用 CASE 保證先檢查格式才轉型 */
const AGE_SQL = (p: string) =>
  `CASE WHEN ${p}completion_date ~ '^[0-9]{3}'
        THEN EXTRACT(YEAR FROM ${p}transaction_date)::int - (LEFT(${p}completion_date, 3)::int + 1911) END`

/** 去樓層地址，與 project_address_map.location_key、成屋地圖標記同格式 */
const ADDR_BASE_SQL = (p: string) =>
  `REGEXP_REPLACE(${p}address, '[0-9零一二三四五六七八九十百千]+樓.*$', '')`

/** 所有總覽查詢共用的基本條件 */
function baseWhere(p = ''): string {
  return [
    `${p}unit_price_sqm > 0`,
    `${p}total_price > 0`,
    `${p}transaction_date >= '${QUARTERLY_START}'`,
    `${p}main_use IN ('住家用', '住商用', '見其他登記事項')`,
    `COALESCE(${p}notes, '') NOT LIKE '%特殊關係%'`,
  ].join(' AND ')
}

/** 預售全收；成屋排除預售交屋過戶的二次申報（備註標記、屋齡 < 0） */
function segmentWhere(p = ''): string {
  return `(${p}is_presale = true OR (
      COALESCE(${p}notes, '') NOT LIKE '%預售屋、或土地及建物分件登記%'
      AND COALESCE(${AGE_SQL(p)}, 0) >= 0
    ))`
}

/** 建物型態分組：組成圖用的 5 類 */
const TYPE_GROUP_SQL = `
  CASE WHEN TRIM(building_type) LIKE '住宅大樓%' THEN 'tower'
       WHEN TRIM(building_type) LIKE '華廈%'     THEN 'mid'
       WHEN TRIM(building_type) LIKE '透天厝%'   THEN 'house'
       WHEN TRIM(building_type) LIKE '公寓%'     THEN 'apt'
       ELSE 'other' END`

/** 價格分組：大樓＋華廈合併（同屬電梯集合住宅），透天、公寓各自一組；店面等「其他」不算價格 */
const PRICE_GROUP_SQL = `
  CASE WHEN TRIM(building_type) LIKE '住宅大樓%' OR TRIM(building_type) LIKE '華廈%' THEN 'condo'
       WHEN TRIM(building_type) LIKE '透天厝%' THEN 'house'
       WHEN TRIM(building_type) LIKE '公寓%'   THEN 'apt'
       ELSE 'other' END`

/** 各季 × 成屋/預售 × 建物型態：件數與金額（組成圖、量圖、KPI 件數金額） */
export function fetchQuarterlyByType(): Promise<Row[]> {
  return cachedQuery(`
    SELECT
      ${QUARTER_SQL('')}                                         AS q,
      is_presale,
      ${TYPE_GROUP_SQL}                                          AS tg,
      COUNT(*)::int                                              AS n,
      ROUND((SUM(total_price) / 100000000.0)::numeric, 2)        AS sales
    FROM transactions
    WHERE ${baseWhere()} AND ${segmentWhere()}
    GROUP BY 1, 2, 3
    ORDER BY 1, 2, 3
  `)
}

/**
 * 各季 × 成屋/預售 × 價格分組：單價與總價的 P25／中位／P75（走勢圖、KPI 中位單價）
 * up* = 單價（萬/坪），tp* = 總價（萬）
 */
export function fetchQuarterlyPrice(): Promise<Row[]> {
  return cachedQuery(`
    WITH b AS (
      SELECT
        ${QUARTER_SQL('')}                       AS q,
        is_presale,
        ${PRICE_GROUP_SQL}                       AS pg,
        unit_price_sqm * 3.3058 / 10000          AS up,
        total_price / 10000.0                    AS tp
      FROM transactions
      WHERE ${baseWhere()} AND ${segmentWhere()}
    )
    SELECT
      q, is_presale, pg,
      COUNT(*)::int                                                                    AS n,
      ROUND((percentile_cont(0.25) WITHIN GROUP (ORDER BY up))::numeric, 1)            AS up25,
      ROUND((percentile_cont(0.5)  WITHIN GROUP (ORDER BY up))::numeric, 1)            AS up50,
      ROUND((percentile_cont(0.75) WITHIN GROUP (ORDER BY up))::numeric, 1)            AS up75,
      ROUND((percentile_cont(0.25) WITHIN GROUP (ORDER BY tp))::numeric)::int          AS tp25,
      ROUND((percentile_cont(0.5)  WITHIN GROUP (ORDER BY tp))::numeric)::int          AS tp50,
      ROUND((percentile_cont(0.75) WITHIN GROUP (ORDER BY tp))::numeric)::int          AS tp75
    FROM b
    WHERE pg <> 'other'
    GROUP BY 1, 2, 3
    ORDER BY 1, 2, 3
  `)
}

/** 同口徑價差：每一格兩邊都至少要這麼多筆才納入（格 = 期間 × 行政區 × 坪數帶） */
export const GAP_MIN_CELL_N = 5

/**
 * 預售 vs 成屋「同口徑」價差的共用 CTE。
 *
 * 不用「全部預售 ÷ 全部成屋」：預售幾乎都是新大樓，成屋混了透天、老公寓，直接相除只是在比產品組合。
 * 改成只比「同期間、同行政區、住宅大樓＋華廈、同坪數帶（扣車位面積）」的格子：
 *   1. 每格分別算預售與成屋的中位單價
 *   2. 兩邊都 ≥ GAP_MIN_CELL_N 筆的格子才納入
 *   3. 以預售件數加權平均各格的 ln(預售/成屋)，再換回百分比（= 加權幾何平均，比值的平均不會被大比值拉偏）
 *
 * 成屋比較組另外排除「屋齡 0–2 年且門牌屬於預售建案」的件（project_address_map 標出的門牌）：
 * 這些多半是沒附備註的交屋過戶或建商餘屋，價格屬於新案而不是成屋市場。
 * 兩組成屋：new = 屋齡 0–10 年（新古屋），all = 不限屋齡（含老屋，價差會大很多，只當參考）。
 *
 * @param periodSql  分組期間的 SQL 運算式（季序列傳季別，行政區表傳常數）
 * @param dateCond   額外的日期條件
 */
function gapCte(periodSql: string, dateCond: string): string {
  const area = `(t.building_area_sqm - COALESCE(t.parking_area_sqm, 0)) * 0.3025`
  const exBase = `NOT is_presale AND COALESCE(age, 0) >= 0 AND NOT (COALESCE(age, 99) <= 2 AND in_map)`
  const exNew = `${exBase} AND age BETWEEN 0 AND 10`
  return `
    WITH b AS (
      SELECT
        ${periodSql}                       AS period,
        t.district,
        t.is_presale,
        ${AGE_SQL('t.')}                   AS age,
        CASE WHEN ${area} < 25 THEN 1 WHEN ${area} < 35 THEN 2 WHEN ${area} < 45 THEN 3
             WHEN ${area} < 60 THEN 4 ELSE 5 END AS band,
        t.unit_price_sqm                   AS up,
        (pam.location_key IS NOT NULL)     AS in_map
      FROM transactions t
      LEFT JOIN project_address_map pam
        ON t.is_presale = false
       AND pam.location_key = ${ADDR_BASE_SQL('t.')}
       AND pam.district = t.district
      WHERE ${baseWhere('t.')} AND ${segmentWhere('t.')} AND ${dateCond}
        AND (TRIM(t.building_type) LIKE '住宅大樓%' OR TRIM(t.building_type) LIKE '華廈%')
        AND t.building_area_sqm > 0
    ),
    c AS (
      SELECT period, district, band,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY up) FILTER (WHERE is_presale) AS pre_med,
        COUNT(*) FILTER (WHERE is_presale)                                         AS pre_n,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY up) FILTER (WHERE ${exNew})    AS new_med,
        COUNT(*) FILTER (WHERE ${exNew})                                           AS new_n,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY up) FILTER (WHERE ${exBase})   AS all_med,
        COUNT(*) FILTER (WHERE ${exBase})                                          AS all_n
      FROM b
      GROUP BY 1, 2, 3
    )`
}

/** 價差彙總欄位（new / all 兩組成屋各一份） */
function gapSelect(): string {
  const one = (k: 'new' | 'all') => {
    const ok = `pre_n >= ${GAP_MIN_CELL_N} AND ${k}_n >= ${GAP_MIN_CELL_N}`
    return `
      ROUND(((EXP(SUM(pre_n * LN(pre_med / ${k}_med)) FILTER (WHERE ${ok})
             / NULLIF(SUM(pre_n) FILTER (WHERE ${ok}), 0)) - 1) * 100)::numeric, 1) AS gap_${k},
      (SUM(pre_n) FILTER (WHERE ${ok}))::int                                       AS ${k}_pre_n,
      (SUM(${k}_n) FILTER (WHERE ${ok}))::int                                      AS ${k}_ex_n,
      (COUNT(*) FILTER (WHERE ${ok}))::int                                         AS ${k}_cells`
  }
  return `SUM(pre_n)::int AS pre_total, ${one('new')}, ${one('all')}`
}

/** 各季同口徑價差 */
export function fetchQuarterlyGap(): Promise<Row[]> {
  return cachedQuery(`
    ${gapCte(QUARTER_SQL('t.'), 'TRUE')}
    SELECT period AS q, ${gapSelect()}
    FROM c
    GROUP BY period
    ORDER BY period
  `)
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * 各行政區同口徑價差（指定期間合併計算，季樣本太薄所以不分季）
 * @param fromDate    'YYYY-MM-DD'（含）
 * @param toDateExcl  'YYYY-MM-DD'（不含）
 */
export function fetchDistrictGap(fromDate: string, toDateExcl: string): Promise<Row[]> {
  // 日期由 API 依資料最新日推算，不是使用者輸入；仍檢查格式再進 SQL
  if (!ISO_DATE.test(fromDate) || !ISO_DATE.test(toDateExcl)) return Promise.resolve([])
  return cachedQuery(`
    ${gapCte(`'all'`, `t.transaction_date >= '${fromDate}' AND t.transaction_date < '${toDateExcl}'`)}
    SELECT district, ${gapSelect()}
    FROM c
    GROUP BY district
    HAVING SUM(pre_n) >= 20
    ORDER BY SUM(pre_n) DESC
  `)
}
