/**
 * 地圖標記查詢（/api/map）
 * 注意：熱力圖模式僅支援預售屋，不可擴展到成屋。
 */
import { cachedQuery, type Row } from './client'

/**
 * 預售屋標記：按 project_name 聚合，JOIN building_locations 取座標。
 * HAVING 過濾掉 36 個月內無交易的建案（僅顯示銷售中建案，Signal 1）。
 * s 子查詢統計「完整銷售期」的已售戶數與最新成交月（不受日期篩選影響），
 * 搭配 presale_projects 的核准總戶數算銷售成數，口徑與建案排行一致。
 * last_tx_date 則是「篩選期間內」的最新成交日，供情報欄依日期排序。
 */
export function fetchPresaleMarkers(where: string): Promise<Row[]> {
  return cachedQuery(`
    SELECT
      t.project_name                                          AS location_key,
      '預售'                                                   AS case_type,
      t.district,
      t.project_name                                          AS display_name,
      COUNT(*)::int                                           AS count,
      ROUND((AVG(t.unit_price_sqm)*3.3058/10000)::numeric,1) AS unit_price,
      ROUND(AVG(t.total_price)/10000)::int                   AS avg_total,
      ROUND((AVG(NULLIF(t.building_area_sqm,0))*0.3025)::numeric,1) AS avg_area,
      pp.total_units                                          AS total_units,
      s.sold_total::int                                       AS sold_total,
      CASE WHEN pp.total_units > 0
        THEN ROUND(s.sold_total::numeric / pp.total_units * 100)::int
        ELSE NULL END                                         AS sales_ratio,
      TO_CHAR(s.last_tx, 'YYYY-MM')                           AS last_tx_month,
      TO_CHAR(MAX(t.transaction_date), 'YYYY-MM-DD')          AS last_tx_date,
      bl.lat,
      bl.lon
    FROM transactions t
    JOIN building_locations bl
      ON bl.location_key = t.project_name
     AND bl.location_type = 'presale'
    LEFT JOIN (
      SELECT project_name, COUNT(*) AS sold_total, MAX(transaction_date) AS last_tx
      FROM transactions
      WHERE is_presale = true AND project_name IS NOT NULL AND project_name != ''
        AND unit_price_sqm > 0 AND total_price > 0
      GROUP BY project_name
    ) s ON s.project_name = t.project_name
    LEFT JOIN presale_projects pp ON pp.project_name = t.project_name
    WHERE ${where}
      AND t.is_presale = true
      AND t.project_name IS NOT NULL AND t.project_name != ''
      AND bl.lat IS NOT NULL
    GROUP BY t.project_name, t.district, bl.lat, bl.lon,
             pp.total_units, s.sold_total, s.last_tx
    HAVING MAX(t.transaction_date) >= CURRENT_DATE - INTERVAL '36 months'
    ORDER BY count DESC
    LIMIT 2000
  `)
}

/**
 * 成屋標記：按去樓層地址聚合，JOIN building_locations 取座標；last_tx_* 為篩選期間內最新成交。
 * project_address_map 帶出推估建案名（scripts/build_project_address_map.py --write 產生，
 * 主鍵 = location_key + district，每組最多一列，用 MAX 取值即可不必放進 GROUP BY）。
 */
export function fetchExistingMarkers(where: string): Promise<Row[]> {
  return cachedQuery(`
    SELECT
      REGEXP_REPLACE(t.address, '[0-9零一二三四五六七八九十百千]+樓.*$', '') AS location_key,
      '成屋'                                                   AS case_type,
      t.district,
      REGEXP_REPLACE(t.address, '[0-9零一二三四五六七八九十百千]+樓.*$', '') AS display_name,
      COUNT(*)::int                                           AS count,
      ROUND((AVG(t.unit_price_sqm)*3.3058/10000)::numeric,1) AS unit_price,
      ROUND(AVG(t.total_price)/10000)::int                   AS avg_total,
      ROUND((AVG(NULLIF(t.building_area_sqm,0))*0.3025)::numeric,1) AS avg_area,
      TO_CHAR(MAX(t.transaction_date), 'YYYY-MM')             AS last_tx_month,
      TO_CHAR(MAX(t.transaction_date), 'YYYY-MM-DD')          AS last_tx_date,
      MAX(pam.project_name)                                   AS project_guess,
      MAX(pam.confidence)                                     AS project_conf,
      bl.lat,
      bl.lon
    FROM transactions t
    JOIN building_locations bl
      ON bl.location_key = REGEXP_REPLACE(t.address, '[0-9零一二三四五六七八九十百千]+樓.*$', '')
     AND bl.location_type = 'existing'
    LEFT JOIN project_address_map pam
      ON pam.location_key = REGEXP_REPLACE(t.address, '[0-9零一二三四五六七八九十百千]+樓.*$', '')
     AND pam.district = t.district
     AND pam.confidence <> '低'
    WHERE ${where}
      AND t.is_presale = false
      AND t.address IS NOT NULL AND t.address != ''
      AND t.transaction_target LIKE '%建物%'
      AND bl.lat IS NOT NULL
    GROUP BY
      REGEXP_REPLACE(t.address, '[0-9零一二三四五六七八九十百千]+樓.*$', ''),
      t.district, bl.lat, bl.lon
    ORDER BY count DESC
    LIMIT 3000
  `)
}
