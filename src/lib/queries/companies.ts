/**
 * 建設公司／營造廠查詢（/api/companies）
 *
 * 資料來源（見 supabase/migrations/20261207_builder_companies.sql、20261208_contractors_brands.sql）：
 * - companies / project_companies：預售建案 ↔ 公司
 *     起造人＝實價登錄預售備查（2021-07 起）；承造人＝台南工務局施工建案明細表舊檔（以建照號對上）
 * - permit_archive / permit_archive_companies：台南建造執照舊檔（開工 105～112 年，含透天、自地自建等非預售）
 * - brands / company_brands：品牌歸併（稅籍同營業地址＋名稱首字，scripts/build_brands.py）
 * - project_name_map：交易表建案名寫法 → 備查建案名；project_address_map：成屋門牌 → 建案名（算轉手價）
 *
 * 第二階段的表（permit_archive、brands…）可能還沒建：v2 查詢失敗時由 API 退回第一階段查詢，頁面照常可用。
 * 價格口徑與建案頁一致：中位數、萬/坪；排除「特殊關係」交易。
 */
import { escapeSqlString } from '@/lib/filters'
import { cachedQuery, type Row } from './client'

export type CompanyRole = 'all' | 'builder' | 'contractor'

/** 與 scripts/builder_utils.py 的 company_key 相同：NFKC、去空白、小寫、臺→台 */
export function companyKey(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/臺/g, '台').replace(/\s+/g, '')
}

/** LIKE 樣式：跳脫單引號與 LIKE 萬用字元（% _ \） */
function likePattern(s: string): string {
  return `%${escapeSqlString(s.replace(/[\\%_]/g, c => `\\${c}`))}%`
}

/** 起造單位不算「建設公司」夥伴：銀行信託、建經、機關學校、宗教團體 */
const NOT_PARTNER = `'銀行|信託|建築經理|政府|公所|學校|大學|農會|寺|宮|廟|教會|醫院'`

/** 成屋門牌去樓層（與 src/lib/queries/map.ts、scripts/build_project_address_map.py 相同規則） */
const LOC_KEY = `REGEXP_REPLACE(t.address, '[0-9零一二三四五六七八九十百千]+樓.*$', '')`

/**
 * 搜尋公司：比對公司名稱，也比對旗下建案名（輸入建案名可反查起造人／承造人）
 * q 為空時回傳案量最多的公司（瀏覽用）
 * withArchive=true（v2）：納入建照舊檔與品牌；第二階段 migration 未執行時會失敗，由呼叫端改用 false
 */
export function searchCompanies(q: string, role: CompanyRole, limit = 60, withArchive = true): Promise<Row[]> {
  const key = companyKey(q).slice(0, 40)
  const nameLike = key ? `c.name_key LIKE '${likePattern(key)}' ESCAPE '\\'` : 'true'
  const projLike = `lower(pc.project_name) LIKE '${likePattern(q.trim().toLowerCase().slice(0, 40))}' ESCAPE '\\'`
  const roleOf = (alias: string) => (role === 'all' ? '' : `AND ${alias}.role = '${role}'`)
  const lim = Math.max(1, Math.min(200, limit))

  if (!withArchive) return searchCompaniesLegacy(key, role, lim, nameLike, projLike, roleOf)

  return cachedQuery(`
    WITH hit AS (
      SELECT c.id FROM companies c
      WHERE ${nameLike}
        AND (EXISTS (SELECT 1 FROM project_companies pc WHERE pc.company_id = c.id ${roleOf('pc')})
             OR EXISTS (SELECT 1 FROM permit_archive_companies ac WHERE ac.company_id = c.id ${roleOf('ac')}))
      ${key ? `UNION SELECT pc.company_id FROM project_companies pc WHERE ${projLike} ${roleOf('pc')}` : ''}
    ),
    via AS (
      ${key
        ? `SELECT pc.company_id AS id, array_agg(DISTINCT pc.project_name) AS via_projects
           FROM project_companies pc JOIN companies c ON c.id = pc.company_id
           WHERE pc.company_id IN (SELECT id FROM hit) AND ${projLike} AND NOT (${nameLike})
           GROUP BY pc.company_id`
        : `SELECT NULL::bigint AS id, ARRAY[]::text[] AS via_projects WHERE false`}
    ),
    proj AS (
      -- 一案可能同時是起造人與承造人：先收成「每案一列」再彙總，戶數才不會重複算
      SELECT pc.company_id, pc.project_name,
             bool_or(pc.role = 'builder')    AS is_builder,
             bool_or(pc.role = 'contractor') AS is_contractor
      FROM project_companies pc
      WHERE pc.company_id IN (SELECT id FROM hit)
      GROUP BY pc.company_id, pc.project_name
    ),
    pagg AS (
      SELECT proj.company_id,
             count(*)::int                                   AS projects,
             count(*) FILTER (WHERE proj.is_builder)::int    AS builder_projects,
             count(*) FILTER (WHERE proj.is_contractor)::int AS contractor_projects,
             sum(pp.total_units)::int                        AS total_units,
             min(extract(year FROM pp.permit_date))::int     AS first_year,
             max(extract(year FROM pp.permit_date))::int     AS last_year
      FROM proj JOIN presale_projects pp ON pp.project_name = proj.project_name
      GROUP BY proj.company_id
    ),
    arch AS (
      SELECT DISTINCT ac.company_id, ac.role, pa.batch_key, pa.district, pa.started_on
      FROM permit_archive_companies ac JOIN permit_archive pa ON pa.permit_no = ac.permit_no
      WHERE ac.company_id IN (SELECT id FROM hit)
    ),
    aagg AS (
      SELECT company_id,
             count(DISTINCT batch_key)::int                                         AS batches,
             count(DISTINCT batch_key) FILTER (WHERE role = 'builder')::int         AS builder_batches,
             count(DISTINCT batch_key) FILTER (WHERE role = 'contractor')::int      AS contractor_batches,
             min(extract(year FROM started_on))::int                                AS a_first_year,
             max(extract(year FROM started_on))::int                                AS a_last_year
      FROM arch GROUP BY company_id
    ),
    dist AS (
      -- 行政區：預售建案數＋舊檔批數，取前 3（'區:數量'）
      SELECT company_id, (array_agg(district || ':' || n ORDER BY n DESC, district))[1:3] AS districts
      FROM (
        SELECT company_id, district, count(*) AS n FROM (
          SELECT proj.company_id, pp.district FROM proj JOIN presale_projects pp ON pp.project_name = proj.project_name
          UNION ALL
          SELECT company_id, district FROM (SELECT DISTINCT company_id, batch_key, district FROM arch) b
        ) x WHERE district IS NOT NULL GROUP BY company_id, district
      ) y GROUP BY company_id
    )
    SELECT c.id, c.name,
           coalesce(pagg.projects, 0)              AS projects,
           coalesce(pagg.builder_projects, 0)      AS builder_projects,
           coalesce(pagg.contractor_projects, 0)   AS contractor_projects,
           pagg.total_units,
           least(pagg.first_year, aagg.a_first_year)   AS first_year,
           greatest(pagg.last_year, aagg.a_last_year)  AS last_year,
           coalesce(aagg.batches, 0)               AS batches,
           coalesce(aagg.builder_batches, 0)       AS builder_batches,
           coalesce(aagg.contractor_batches, 0)    AS contractor_batches,
           coalesce(dist.districts, ARRAY[]::text[]) AS districts,
           coalesce(via.via_projects, ARRAY[]::text[]) AS via_projects,
           b.id AS brand_id, b.name AS brand_name,
           (SELECT count(*)::int FROM company_brands x WHERE x.brand_id = b.id AND x.status <> 'rejected') AS brand_size
    FROM hit
    JOIN companies c       ON c.id = hit.id
    LEFT JOIN pagg         ON pagg.company_id = c.id
    LEFT JOIN aagg         ON aagg.company_id = c.id
    LEFT JOIN dist         ON dist.company_id = c.id
    LEFT JOIN via          ON via.id = c.id
    LEFT JOIN company_brands cb ON cb.company_id = c.id AND cb.status <> 'rejected'
    LEFT JOIN brands b     ON b.id = cb.brand_id
    ORDER BY coalesce(pagg.projects, 0) DESC, coalesce(aagg.batches, 0) DESC, pagg.total_units DESC NULLS LAST, c.name
    LIMIT ${lim}
  `)
}

/** 第一階段查詢（只看預售建案）：第二階段 migration 未執行時使用 */
function searchCompaniesLegacy(
  key: string, role: CompanyRole, lim: number, nameLike: string, projLike: string, roleOf: (a: string) => string,
): Promise<Row[]> {
  const match = key ? `AND (${nameLike} OR ${projLike.replace('pc.project_name', 'pp.project_name')})` : ''
  const viaProject = key
    ? `array_remove(array_agg(DISTINCT CASE WHEN NOT (${nameLike}) THEN pp.project_name END), NULL)`
    : `ARRAY[]::text[]`
  return cachedQuery(`
    WITH hit AS (
      SELECT DISTINCT c.id
      FROM companies c
      JOIN project_companies pc ON pc.company_id = c.id ${roleOf('pc')}
      JOIN presale_projects pp  ON pp.project_name = pc.project_name
      WHERE true ${match}
    ),
    via AS (
      SELECT c.id, ${viaProject} AS via_projects
      FROM companies c
      JOIN project_companies pc ON pc.company_id = c.id ${roleOf('pc')}
      JOIN presale_projects pp  ON pp.project_name = pc.project_name
      WHERE c.id IN (SELECT id FROM hit) ${match}
      GROUP BY c.id
    ),
    proj AS (
      SELECT pc.company_id, pc.project_name,
             bool_or(pc.role = 'builder')    AS is_builder,
             bool_or(pc.role = 'contractor') AS is_contractor
      FROM project_companies pc
      WHERE pc.company_id IN (SELECT id FROM hit)
      GROUP BY pc.company_id, pc.project_name
    )
    SELECT c.id, c.name,
           count(*)::int                                   AS projects,
           count(*) FILTER (WHERE proj.is_builder)::int    AS builder_projects,
           count(*) FILTER (WHERE proj.is_contractor)::int AS contractor_projects,
           sum(pp.total_units)::int                        AS total_units,
           min(extract(year FROM pp.permit_date))::int     AS first_year,
           max(extract(year FROM pp.permit_date))::int     AS last_year,
           (array_agg(pp.district ORDER BY pp.district))   AS districts_raw,
           coalesce(via.via_projects, ARRAY[]::text[])     AS via_projects
    FROM proj
    JOIN companies c         ON c.id = proj.company_id
    JOIN presale_projects pp ON pp.project_name = proj.project_name
    LEFT JOIN via            ON via.id = c.id
    GROUP BY c.id, c.name, via.via_projects
    ORDER BY count(*) DESC, sum(pp.total_units) DESC NULLS LAST, c.name
    LIMIT ${lim}
  `)
}

/** 公司基本資料 */
export async function fetchCompany(id: number): Promise<Row | null> {
  const rows = await cachedQuery(`
    SELECT id, name, tax_id, capital, established_on, industry, tax_matched_at
    FROM companies WHERE id = ${id}
  `)
  return rows[0] ?? null
}

/** 資料截止日（實價登錄最近一筆交易日；最近約 2 個月尚未登完，去化計算要避開） */
export async function fetchDataEnd(): Promise<string | null> {
  const rows = await cachedQuery(`SELECT to_char(max(transaction_date), 'YYYY-MM-DD') AS d FROM transactions`)
  return (rows[0]?.d as string | null) ?? null
}

/**
 * 公司旗下歷年預售建案：備查資料（建照、完工、戶數）＋ 交易統計（透過 project_name_map 合併同案異寫）
 * tx_name 取交易筆數最多的寫法，前端用來連到地圖（地圖以交易表建案名為鍵）
 *
 * 第三階段指標（只用既有表，不受第二階段 migration 影響）：
 * - 去化：預售成交「戶」數（戶別去重、排除解約與純車位）、開賣 6 個月內成交戶數、成交到總戶數一半的日期
 * - 轉手：完工後成屋轉手（成屋門牌經 project_address_map 高信度精確／放寬配對反查建案），
 *         排除預售交屋的二次申報、特殊關係、解約、車位未拆價、店面；與預售同口徑比中位單價
 */
export function fetchCompanyProjects(id: number): Promise<Row[]> {
  // 共用的交易排除條件：特殊關係／親友、解約、車位有面積卻沒拆價（單價會被稀釋）、店面與商業用途
  const cleanTx = `
    (t.notes IS NULL OR (t.notes NOT LIKE '%特殊關係%' AND t.notes NOT LIKE '%親友%' AND t.notes NOT LIKE '%解約%'))
    AND NOT (coalesce(t.parking_area_sqm, 0) > 0 AND coalesce(t.parking_price, 0) = 0)
    AND coalesce(t.building_type, '') NOT LIKE '%店%' AND coalesce(t.main_use, '') NOT LIKE '%商%'`
  return cachedQuery(`
    WITH proj AS (
      SELECT project_name,
             array_agg(DISTINCT role ORDER BY role) AS roles,
             array_agg(DISTINCT source)             AS sources
      FROM project_companies WHERE company_id = ${id}
      GROUP BY project_name
    ),
    tx AS (
      SELECT m.project_name, t.project_name AS tx_name,
             count(*)                                                          AS n,
             min(t.transaction_date)                                           AS first_tx,
             max(t.transaction_date)                                           AS last_tx
      FROM transactions t
      JOIN project_name_map m ON m.tx_name = t.project_name AND m.district = coalesce(t.district, '')
      WHERE m.project_name IN (SELECT project_name FROM proj)
        AND t.is_presale = true AND t.unit_price_sqm > 0 AND t.total_price > 0
      GROUP BY m.project_name, t.project_name
    ),
    txp AS (
      SELECT m.project_name,
             round(percentile_cont(0.5) WITHIN GROUP (ORDER BY t.unit_price_sqm * 3.3058 / 10000)::numeric, 1) AS price_median,
             round(percentile_cont(0.5) WITHIN GROUP (ORDER BY t.total_price / 10000.0)::numeric, 0)          AS total_median,
             round(percentile_cont(0.5) WITHIN GROUP (ORDER BY t.building_area_sqm / 3.3058)::numeric, 1)     AS area_median
      FROM transactions t
      JOIN project_name_map m ON m.tx_name = t.project_name AND m.district = coalesce(t.district, '')
      WHERE m.project_name IN (SELECT project_name FROM proj)
        AND t.is_presale = true AND t.unit_price_sqm > 0 AND t.total_price > 0
        AND (t.notes IS NULL OR t.notes NOT LIKE '%特殊關係%')
      GROUP BY m.project_name
    ),
    txa AS (
      SELECT project_name,
             sum(n)::int                                AS tx_count,
             (array_agg(tx_name ORDER BY n DESC))[1]    AS tx_name,
             to_char(min(first_tx), 'YYYY-MM')          AS first_tx,
             to_char(max(last_tx), 'YYYY-MM')           AS last_tx
      FROM tx GROUP BY project_name
    ),
    sold AS (
      -- 去化：每戶取第一次成交日（同一戶換約、補登只算一次）；排除解約、純車位（建物面積 0）
      -- 戶別欄只有棟＋戶號（「A棟A5號」）不含樓層，要和樓層一起當鍵
      SELECT m.project_name,
             coalesce(nullif(t.unit_number, ''), t.address) || '|' || coalesce(t.floor, '') AS unit_key,
             min(t.transaction_date) AS d
      FROM transactions t
      JOIN project_name_map m ON m.tx_name = t.project_name AND m.district = coalesce(t.district, '')
      WHERE m.project_name IN (SELECT project_name FROM proj)
        AND t.is_presale = true AND t.total_price > 0 AND coalesce(t.building_area_sqm, 0) > 0
        AND (t.notes IS NULL OR t.notes NOT LIKE '%解約%')
      GROUP BY 1, 2
    ),
    soldr AS (
      SELECT project_name, d,
             min(d) OVER (PARTITION BY project_name)                AS first_d,
             row_number() OVER (PARTITION BY project_name ORDER BY d) AS rn
      FROM sold
    ),
    pace AS (
      SELECT r.project_name,
             count(*)::int                                                          AS units_sold,
             count(*) FILTER (WHERE r.d < r.first_d + interval '6 months')::int     AS sold_6m,
             to_char(min(r.first_d), 'YYYY-MM-DD')                                  AS first_sale,
             to_char(min(r.d) FILTER (WHERE r.rn = ceil(p.total_units * 0.5)), 'YYYY-MM-DD') AS half_sale
      FROM soldr r JOIN presale_projects p ON p.project_name = r.project_name
      GROUP BY r.project_name
    ),
    pre AS (
      -- 預售比價基準（排除口徑與轉手相同）
      SELECT m.project_name,
             count(*)::int AS n,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY t.unit_price_sqm * 3.3058 / 10000)      AS price,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM t.transaction_date)) AS ts
      FROM transactions t
      JOIN project_name_map m ON m.tx_name = t.project_name AND m.district = coalesce(t.district, '')
      WHERE m.project_name IN (SELECT project_name FROM proj)
        AND t.is_presale = true AND t.unit_price_sqm > 0 AND t.total_price > 0 AND ${cleanTx}
      GROUP BY m.project_name
    ),
    resale AS (
      SELECT m.project_name,
             count(*)::int AS n,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY t.unit_price_sqm * 3.3058 / 10000)      AS price,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM t.transaction_date)) AS ts
      FROM transactions t
      JOIN project_address_map pam ON pam.location_key = ${LOC_KEY} AND pam.district = t.district
                                  AND pam.confidence = '高' AND pam.method IN ('精確配對', '放寬配對')
      JOIN project_name_map m      ON m.tx_name = pam.project_name AND m.district = pam.district
      JOIN presale_projects p      ON p.project_name = m.project_name
      WHERE m.project_name IN (SELECT project_name FROM proj)
        AND t.district IN (SELECT pp.district FROM presale_projects pp JOIN proj ON proj.project_name = pp.project_name)
        AND t.is_presale = false AND t.unit_price_sqm > 0 AND t.total_price > 0
        AND p.first_reg_date IS NOT NULL AND t.transaction_date >= p.first_reg_date
        AND (t.notes IS NULL OR t.notes NOT LIKE '%預售屋、或土地及建物分件%')
        AND ${cleanTx}
      GROUP BY m.project_name
    ),
    partners AS (
      -- 同案的其他公司（共同起造、合建、承造人）
      SELECT pc.project_name,
             json_agg(json_build_object('id', c.id, 'name', c.name, 'role', pc.role, 'source', pc.source) ORDER BY pc.role, c.name) AS partners
      FROM project_companies pc
      JOIN companies c ON c.id = pc.company_id
      WHERE pc.project_name IN (SELECT project_name FROM proj) AND pc.company_id <> ${id}
      GROUP BY pc.project_name
    )
    SELECT p.project_name, p.district, p.total_units, p.address, p.main_use, p.main_material,
           to_char(p.permit_date, 'YYYY-MM-DD')    AS permit_date,
           to_char(p.first_reg_date, 'YYYY-MM-DD') AS first_reg_date,
           p.builder_individual,
           proj.roles, proj.sources,
           txa.tx_count, txa.tx_name, txa.first_tx, txa.last_tx,
           txp.price_median, txp.total_median, txp.area_median,
           pace.units_sold, pace.sold_6m, pace.first_sale, pace.half_sale,
           pre.n AS pre_n, round(pre.price::numeric, 1) AS pre_price, to_char(to_timestamp(pre.ts), 'YYYY-MM-DD') AS pre_date,
           resale.n AS re_n, round(resale.price::numeric, 1) AS re_price, to_char(to_timestamp(resale.ts), 'YYYY-MM-DD') AS re_date,
           coalesce(partners.partners, '[]'::json) AS partners,
           (SELECT array_agg(permit_no ORDER BY permit_no) FROM project_permits pm WHERE pm.project_name = p.project_name) AS permits
    FROM proj
    JOIN presale_projects p ON p.project_name = proj.project_name
    LEFT JOIN txa      ON txa.project_name = p.project_name
    LEFT JOIN txp      ON txp.project_name = p.project_name
    LEFT JOIN pace     ON pace.project_name = p.project_name
    LEFT JOIN pre      ON pre.project_name = p.project_name
    LEFT JOIN resale   ON resale.project_name = p.project_name
    LEFT JOIN partners ON partners.project_name = p.project_name
    ORDER BY coalesce(p.permit_date, (txa.first_tx || '-01')::date) DESC NULLS LAST, p.project_name
  `)
}

/** 公司在建照舊檔裡的那幾張建照（CTE，供下面幾個查詢共用） */
const mineCte = (id: number) => `
  mine AS (
    SELECT pa.permit_no, pa.district, pa.issued_on, pa.started_on, pa.batch_key, pa.builder_individual, ac.role
    FROM permit_archive_companies ac JOIN permit_archive pa ON pa.permit_no = ac.permit_no
    WHERE ac.company_id = ${id}
  )`

/** 建照舊檔：年份、行政區統計（需第二階段 migration） */
export async function fetchArchiveStats(id: number): Promise<Row | null> {
  const rows = await cachedQuery(`
    WITH ${mineCte(id)}
    SELECT
      (SELECT count(DISTINCT batch_key)::int FROM mine) AS batches,
      (SELECT count(DISTINCT permit_no)::int FROM mine) AS permits,
      (SELECT coalesce(json_agg(x ORDER BY x.year), '[]'::json) FROM (
         SELECT extract(year FROM started_on)::int AS year, count(DISTINCT batch_key)::int AS batches,
                count(DISTINCT permit_no)::int AS permits
         FROM mine WHERE started_on IS NOT NULL GROUP BY 1) x) AS years,
      (SELECT coalesce(json_agg(x ORDER BY x.count DESC, x.name), '[]'::json) FROM (
         SELECT district AS name, count(DISTINCT batch_key)::int AS count
         FROM mine WHERE district IS NOT NULL GROUP BY 1) x) AS districts
  `)
  return rows[0] ?? null
}

/** 建照舊檔：依批列出（最近 300 批），附同批合作公司、對到的預售建案名 */
export function fetchArchiveBatches(id: number, limit = 300): Promise<Row[]> {
  return cachedQuery(`
    WITH ${mineCte(id)},
    batches AS (
      SELECT batch_key,
             array_agg(DISTINCT role)                      AS roles,
             count(DISTINCT permit_no)::int                AS permits,
             min(permit_no)                                AS first_permit,
             to_char(min(issued_on), 'YYYY-MM-DD')         AS issued_on,
             to_char(min(started_on), 'YYYY-MM-DD')        AS started_from,
             to_char(max(started_on), 'YYYY-MM-DD')        AS started_to,
             min(district)                                 AS district,
             bool_or(builder_individual)                   AS individual
      FROM mine GROUP BY batch_key
    ),
    others AS (
      SELECT DISTINCT m.batch_key, c.id, c.name, o.role
      FROM mine m
      JOIN permit_archive_companies o ON o.permit_no = m.permit_no AND o.company_id <> ${id}
      JOIN companies c ON c.id = o.company_id
    ),
    linked AS (
      SELECT m.batch_key, min(pm.project_name) AS project_name
      FROM mine m JOIN project_permits pm ON pm.permit_no = m.permit_no
      GROUP BY m.batch_key
    )
    SELECT b.*, l.project_name,
           coalesce((SELECT json_agg(json_build_object('id', o.id, 'name', o.name, 'role', o.role) ORDER BY o.role, o.name)
                     FROM others o WHERE o.batch_key = b.batch_key), '[]'::json) AS partners
    FROM batches b LEFT JOIN linked l ON l.batch_key = b.batch_key
    ORDER BY b.started_from DESC NULLS LAST, b.first_permit DESC
    LIMIT ${Math.max(1, Math.min(500, limit))}
  `)
}

/**
 * 常合作公司：起造人看承造人、承造人看起造人；以「合作批數」排序（透天一戶一照會灌票，所以不算張數）
 * 舊檔（105～112 年開工）＋ 舊檔沒涵蓋的預售建案（例：113 年後、其他來源的承造人）
 */
export function fetchPartners(id: number, limit = 12): Promise<Row[]> {
  return cachedQuery(`
    WITH me_a AS (
      SELECT permit_no, role FROM permit_archive_companies WHERE company_id = ${id}
    ),
    pairs AS (
      SELECT o.company_id, o.role, pa.batch_key AS k, pa.started_on AS d
      FROM me_a m
      JOIN permit_archive_companies o ON o.permit_no = m.permit_no AND o.role <> m.role AND o.company_id <> ${id}
      JOIN permit_archive pa          ON pa.permit_no = m.permit_no
      UNION ALL
      SELECT o.company_id, o.role, 'p:' || me.project_name AS k, pp.permit_date AS d
      FROM project_companies me
      JOIN project_companies o ON o.project_name = me.project_name AND o.role <> me.role
                              AND o.company_id <> ${id} AND o.role IN ('builder', 'contractor')
      JOIN presale_projects pp ON pp.project_name = me.project_name
      WHERE me.company_id = ${id} AND me.role IN ('builder', 'contractor')
        AND NOT EXISTS (SELECT 1 FROM project_permits pm JOIN permit_archive pa2 ON pa2.permit_no = pm.permit_no
                        WHERE pm.project_name = me.project_name)
    )
    SELECT c.id, c.name, p.role,
           count(DISTINCT p.k)::int                AS cases,
           min(extract(year FROM p.d))::int        AS first_year,
           max(extract(year FROM p.d))::int        AS last_year
    FROM pairs p JOIN companies c ON c.id = p.company_id
    WHERE c.name !~ ${NOT_PARTNER}
    GROUP BY c.id, c.name, p.role
    ORDER BY count(DISTINCT p.k) DESC, c.name
    LIMIT ${Math.max(1, Math.min(50, limit))}
  `)
}

/**
 * 品牌與同址公司（需第二階段 migration）
 * - brand：company_brands 自動歸併（status <> rejected），附同品牌其他公司的案量
 * - same_address：稅籍同一門牌、該址營業人 ≤ 6 家、但沒歸成同品牌的公司（弱連結，可能為關係企業）
 */
export async function fetchCompanyBrand(id: number): Promise<Row | null> {
  const rows = await cachedQuery(`
    WITH my AS (
      SELECT cb.brand_id, cb.status, cb.evidence, b.name
      FROM company_brands cb JOIN brands b ON b.id = cb.brand_id
      WHERE cb.company_id = ${id} AND cb.status <> 'rejected'
    ),
    members AS (
      SELECT c.id, c.name,
             (SELECT count(DISTINCT project_name)::int FROM project_companies x WHERE x.company_id = c.id AND x.role = 'builder') AS projects,
             (SELECT coalesce(sum(pp.total_units), 0)::int FROM project_companies x JOIN presale_projects pp ON pp.project_name = x.project_name
               WHERE x.company_id = c.id AND x.role = 'builder') AS units,
             (SELECT count(DISTINCT pa.batch_key)::int FROM permit_archive_companies ac JOIN permit_archive pa ON pa.permit_no = ac.permit_no
               WHERE ac.company_id = c.id AND ac.role = 'builder') AS batches,
             -- 同集團的營造廠（例：宏騏營造）只有承造紀錄，另外算
             (SELECT count(DISTINCT pa.batch_key)::int FROM permit_archive_companies ac JOIN permit_archive pa ON pa.permit_no = ac.permit_no
               WHERE ac.company_id = c.id AND ac.role = 'contractor') AS "contractorBatches"
      FROM company_brands cb JOIN companies c ON c.id = cb.company_id
      WHERE cb.brand_id = (SELECT brand_id FROM my) AND cb.status <> 'rejected'
    )
    SELECT
      (SELECT row_to_json(my) FROM my) AS brand,
      (SELECT coalesce(json_agg(m ORDER BY m.projects DESC, m.batches DESC, m.name), '[]'::json) FROM members m) AS members,
      (SELECT coalesce(json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.name), '[]'::json)
         FROM companies me
         JOIN companies c ON c.tax_address = me.tax_address AND c.id <> me.id
        WHERE me.id = ${id} AND me.tax_address_density BETWEEN 2 AND 6
          AND c.id NOT IN (SELECT id FROM members)
          AND (EXISTS (SELECT 1 FROM project_companies x WHERE x.company_id = c.id)
               OR EXISTS (SELECT 1 FROM permit_archive_companies x WHERE x.company_id = c.id))) AS same_address
  `)
  return rows[0] ?? null
}
