/**
 * 預售解約查詢（presale_cancellations）
 *
 * 資料表與 transactions 互斥：解約件只在 presale_cancellations，成交統計都不含解約件。
 * 欄位跟 transactions 一樣，另有 cancel_date（解約日）、cancel_note（官方「解約情形」原文）。
 *
 * 口徑：
 *  - 解約以實價登錄官網的「預售屋解約註記」為準（開放資料會漏標，另從官網匯入），
 *    實價登錄 2.0 上路（2021-07-01）後簽約的預售件才有解約申報，
 *    所以解約率的分母只算這天以後的成交（CANCEL_DATA_FROM）。
 *  - 用「戶」算不用「件」：同一戶解約後再賣出，在分母只算一次。
 *    一戶＝棟及號＋移轉層次（棟及號像「A棟13號」不含樓層，每層都有同號的一戶）；
 *    棟號缺漏的件退回用編號，當成獨立一戶。
 *  - 建案以 lower(btrim(project_name)) 對應，跟建案排行、建案明細同一套。
 */
import { escapeSqlString } from '@/lib/filters'
import { CANCEL_DATA_FROM, CANCEL_GAP_DAYS } from '@/lib/cancellation'
import { cachedQuery, type Row } from './client'

/** 同一戶的識別鍵（棟及號去空白＋樓層；棟號缺漏用編號） */
export function unitKeySql(alias: string): string {
  const a = `${alias}.`
  return `COALESCE(
    NULLIF(upper(regexp_replace(COALESCE(${a}unit_number, ''), '[[:space:]　]', '', 'g')), '')
      || '|' || COALESCE(regexp_replace(${a}floor, '[[:space:]　]', '', 'g'), ''),
    ${a}serial_number)`
}

const projectKey = (alias: string) => `lower(btrim(${alias}.project_name))`

/**
 * 全市預售建案的解約統計（建案排行用），以建案名稱分組。
 *  sold_units   ：CANCEL_DATA_FROM 以後成交的戶數（含解約戶，同戶只算一次）
 *  cancel_units ：解約戶數
 *  has_pre      ：CANCEL_DATA_FROM 以前就有成交（解約率只涵蓋之後的銷售，前端要加註）
 */
export function fetchCancellationStats(): Promise<Row[]> {
  return cachedQuery(`
    WITH u AS (
      SELECT ${projectKey('t')} AS pkey, ${unitKeySql('t')} AS ukey, false AS cancelled, t.transaction_date
      FROM transactions t
      WHERE t.is_presale AND t.project_name IS NOT NULL AND btrim(t.project_name) <> ''
        AND t.total_price > 0 AND t.building_area_sqm > 0
      UNION ALL
      SELECT ${projectKey('c')}, ${unitKeySql('c')}, true, c.transaction_date
      FROM presale_cancellations c
      WHERE c.project_name IS NOT NULL AND btrim(c.project_name) <> ''
    )
    SELECT pkey,
           count(DISTINCT ukey) FILTER (WHERE transaction_date >= '${CANCEL_DATA_FROM}')::int               AS sold_units,
           count(DISTINCT ukey) FILTER (WHERE cancelled AND transaction_date >= '${CANCEL_DATA_FROM}')::int AS cancel_units,
           bool_or(NOT cancelled AND transaction_date < '${CANCEL_DATA_FROM}')                              AS has_pre
    FROM u
    GROUP BY pkey
  `)
}

/**
 * 單一建案的解約清單＋再售配對。
 * 再售＝同建案、同一戶（棟號＋樓層）在原簽約日之後的第一筆有效成交；價差用官方單價（已拆車位）比。
 */
export function fetchCaseCancellations(district: string, name: string): Promise<Row[]> {
  const d = escapeSqlString(district)
  const n = escapeSqlString(name)
  return cachedQuery(`
    WITH c AS (
      SELECT c.*, ${unitKeySql('c')} AS ukey
      FROM presale_cancellations c
      WHERE c.district = '${d}' AND ${projectKey('c')} = lower(btrim('${n}'))
    )
    SELECT
      c.serial_number,
      c.transaction_date,
      c.cancel_date,
      (c.cancel_date - c.transaction_date)                                AS hold_days,
      c.unit_number,
      c.floor,
      c.total_floors,
      COALESCE(c.rooms, 0)                                                AS rooms,
      ROUND((NULLIF(c.building_area_sqm,0) * 0.3025)::numeric, 1)        AS area,
      ROUND((NULLIF(c.unit_price_sqm,0) * 3.3058 / 10000)::numeric, 1)   AS unit_price,
      ROUND(c.total_price / 10000)::int                                   AS total_price,
      c.cancel_note,
      r.transaction_date                                                  AS resale_date,
      r.unit_price                                                        AS resale_unit_price,
      r.total_price                                                       AS resale_total_price,
      CASE WHEN r.unit_price_sqm > 0 AND c.unit_price_sqm > 0
        THEN ROUND(((r.unit_price_sqm / c.unit_price_sqm - 1) * 100)::numeric, 1) END AS resale_diff_pct
    FROM c
    LEFT JOIN LATERAL (
      SELECT t.transaction_date, t.unit_price_sqm,
             ROUND((t.unit_price_sqm * 3.3058 / 10000)::numeric, 1) AS unit_price,
             ROUND(t.total_price / 10000)::int                       AS total_price
      FROM transactions t
      WHERE t.is_presale AND t.district = c.district
        AND ${projectKey('t')} = ${projectKey('c')}
        AND ${unitKeySql('t')} = c.ukey
        AND t.transaction_date >= c.transaction_date
        AND t.unit_price_sqm > 0
      ORDER BY t.transaction_date
      LIMIT 1
    ) r ON true
    ORDER BY c.cancel_date DESC, c.transaction_date DESC
  `)
}

/**
 * 解約資料的整體範圍與疑似漏標的空窗（依實際資料偵測，官方日後補上就自動消失）。
 * gaps：相鄰兩筆解約日相隔超過 CANCEL_GAP_DAYS 天的區間
 */
export function fetchCancellationMeta(): Promise<Row[]> {
  return cachedQuery(`
    SELECT
      count(*)::int                       AS total,
      to_char(min(cancel_date), 'YYYY-MM-DD') AS first_cancel,
      to_char(max(cancel_date), 'YYYY-MM-DD') AS last_cancel,
      (
        SELECT COALESCE(json_agg(json_build_object(
                 'from', to_char(prev, 'YYYY-MM-DD'), 'to', to_char(cancel_date, 'YYYY-MM-DD')) ORDER BY cancel_date), '[]'::json)
        FROM (
          SELECT cancel_date, lag(cancel_date) OVER (ORDER BY cancel_date) AS prev
          FROM presale_cancellations WHERE cancel_date IS NOT NULL
        ) s
        WHERE cancel_date - prev > ${CANCEL_GAP_DAYS}
      )                                   AS gaps
    FROM presale_cancellations
  `)
}

/**
 * 地圖用：依建案彙總的解約標記（座標沿用預售建案的路段代表點）。
 * where 由 buildWhere(params, 'c') 產生：presale_cancellations 欄位跟 transactions 一樣，
 * 全站篩選（行政區、型態、房型、期間）可以直接套用；期間是指「簽約日」。
 * location_key 回傳 building_locations 的建案名稱，跟成交標記的 key 一致才能合併。
 */
export function fetchCancelMarkers(where: string): Promise<Row[]> {
  return cachedQuery(`
    SELECT
      bl.location_key                                                     AS location_key,
      mode() WITHIN GROUP (ORDER BY c.district)                           AS district,
      count(*)::int                                                       AS cancel_count,
      ROUND((AVG(NULLIF(c.unit_price_sqm,0)) * 3.3058 / 10000)::numeric, 1) AS cancel_unit_price,
      ROUND(AVG(c.total_price) / 10000)::int                              AS cancel_avg_total,
      to_char(max(c.cancel_date), 'YYYY-MM-DD')                           AS last_cancel_date,
      bl.lat,
      bl.lon
    FROM presale_cancellations c
    JOIN building_locations bl
      ON lower(btrim(bl.location_key)) = ${projectKey('c')}
     AND bl.location_type = 'presale'
    WHERE ${where}
      AND bl.lat IS NOT NULL
    GROUP BY bl.location_key, bl.lat, bl.lon
  `)
}

/**
 * 全部解約件＋再售配對（解約名單總表、市場頁解約段落共用）。
 * 先把同建案的預售成交接起來再比對戶別（hash join），不用逐筆 LATERAL，213 筆約 2 秒、快取 1 小時。
 */
export function fetchCancellationList(): Promise<Row[]> {
  return cachedQuery(`
    WITH c AS (
      SELECT c.*, ${projectKey('c')} AS pkey, ${unitKeySql('c')} AS ukey
      FROM presale_cancellations c
    ),
    r AS (
      SELECT DISTINCT ON (c.serial_number)
             c.serial_number, t.transaction_date, t.unit_price_sqm, t.total_price
      FROM c
      JOIN transactions t
        ON t.is_presale AND t.district = c.district
       AND ${projectKey('t')} = c.pkey
       AND ${unitKeySql('t')} = c.ukey
       AND t.transaction_date >= c.transaction_date
       AND t.unit_price_sqm > 0
      ORDER BY c.serial_number, t.transaction_date
    )
    SELECT
      c.serial_number,
      c.district,
      btrim(c.project_name)                                               AS project_name,
      c.building_type,
      to_char(c.transaction_date, 'YYYY-MM-DD')                           AS transaction_date,
      to_char(c.cancel_date, 'YYYY-MM-DD')                                AS cancel_date,
      (c.cancel_date - c.transaction_date)                                AS hold_days,
      c.unit_number,
      c.floor,
      c.total_floors,
      COALESCE(c.rooms, 0)                                                AS rooms,
      ROUND((NULLIF(c.building_area_sqm,0) * 0.3025)::numeric, 1)        AS area,
      ROUND((NULLIF(c.unit_price_sqm,0) * 3.3058 / 10000)::numeric, 1)   AS unit_price,
      ROUND(c.total_price / 10000)::int                                   AS total_price,
      c.cancel_note,
      to_char(r.transaction_date, 'YYYY-MM-DD')                           AS resale_date,
      ROUND((r.unit_price_sqm * 3.3058 / 10000)::numeric, 1)             AS resale_unit_price,
      ROUND(r.total_price / 10000)::int                                   AS resale_total_price,
      CASE WHEN r.unit_price_sqm > 0 AND c.unit_price_sqm > 0
        THEN ROUND(((r.unit_price_sqm / c.unit_price_sqm - 1) * 100)::numeric, 1) END AS resale_diff_pct
    FROM c
    LEFT JOIN r USING (serial_number)
    ORDER BY c.cancel_date DESC NULLS LAST, c.transaction_date DESC
  `)
}

/**
 * 依行政區 × 簽約季的簽約件數與後來解約的件數（CANCEL_DATA_FROM 以後簽約）。
 * 這裡用「件」（一份合約一件）：每份合約只會出現一次（原約在解約表、再售那份在成交表），不會重複。
 * last_date：該組最晚的簽約日，前端拿來判斷資料到哪一天。
 */
export function fetchSignedByDistrictQuarter(): Promise<Row[]> {
  return cachedQuery(`
    WITH s AS (
      SELECT t.district, t.transaction_date, false AS cancelled
      FROM transactions t
      WHERE t.is_presale AND t.total_price > 0 AND t.building_area_sqm > 0
        AND t.transaction_date >= '${CANCEL_DATA_FROM}'
      UNION ALL
      SELECT c.district, c.transaction_date, true
      FROM presale_cancellations c
      WHERE c.transaction_date >= '${CANCEL_DATA_FROM}'
    )
    SELECT district,
           to_char(date_trunc('quarter', transaction_date), 'YYYY"Q"Q') AS q,
           count(*)::int                               AS signed,
           count(*) FILTER (WHERE cancelled)::int      AS cancels,
           to_char(max(transaction_date), 'YYYY-MM-DD') AS last_date
    FROM s
    GROUP BY 1, 2
  `)
}
