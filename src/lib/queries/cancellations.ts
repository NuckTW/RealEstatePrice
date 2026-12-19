/**
 * 預售解約查詢（presale_cancellations）
 *
 * 資料表與 transactions 互斥：解約件只在 presale_cancellations，成交統計都不含解約件。
 * 欄位跟 transactions 一樣，另有 cancel_date（解約日）、cancel_note（官方「解約情形」原文）。
 *
 * 口徑：
 *  - 官方「解約情形」欄從 113S1 才有，大約 2023-11-11 以後簽約的預售件才看得出是否解約，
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
