/**
 * 建設公司／營造廠查詢（/api/companies）
 *
 * 資料來源（見 supabase/migrations/20261207_builder_companies.sql、scripts/fetch_buildcase.py）：
 * - companies / project_companies：起造人來自實價登錄預售備查（2021-07 起），承造人第二階段人工補登
 * - project_name_map：交易表建案名寫法 → 備查建案名（全形半形、標點、中文期數差異）
 *
 * 價格口徑與建案頁一致：中位數、萬/坪；排除「特殊關係」交易（親友／員工間買賣會拉低行情）。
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

/**
 * 搜尋公司：比對公司名稱，也比對旗下建案名（輸入建案名可反查起造人）
 * q 為空時回傳建案數最多的公司（瀏覽用）
 */
export function searchCompanies(q: string, role: CompanyRole, limit = 60): Promise<Row[]> {
  const key = companyKey(q).slice(0, 40)
  const roleCond = role === 'all' ? '' : `AND pc.role = '${role}'`
  const nameMatch = key
    ? `AND (c.name_key LIKE '${likePattern(key)}' ESCAPE '\\'
            OR lower(pp.project_name) LIKE '${likePattern(q.trim().toLowerCase().slice(0, 40))}' ESCAPE '\\')`
    : ''
  // 比對到建案名（而非公司名）時，回傳命中的建案供前端顯示「因建案『…』命中」
  const viaProject = key
    ? `array_remove(array_agg(DISTINCT CASE WHEN c.name_key NOT LIKE '${likePattern(key)}' ESCAPE '\\'
                                         THEN pp.project_name END), NULL)`
    : `ARRAY[]::text[]`
  return cachedQuery(`
    WITH hit AS (
      SELECT DISTINCT c.id
      FROM companies c
      JOIN project_companies pc ON pc.company_id = c.id ${roleCond}
      JOIN presale_projects pp  ON pp.project_name = pc.project_name
      WHERE true ${nameMatch}
    ),
    via AS (
      SELECT c.id, ${viaProject} AS via_projects
      FROM companies c
      JOIN project_companies pc ON pc.company_id = c.id ${roleCond}
      JOIN presale_projects pp  ON pp.project_name = pc.project_name
      WHERE c.id IN (SELECT id FROM hit) ${nameMatch}
      GROUP BY c.id
    ),
    proj AS (
      -- 一案可能同時是起造人與承造人：先收成「每案一列」再彙總，戶數才不會重複算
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
           (array_agg(pp.district ORDER BY pp.district))   AS districts,
           coalesce(via.via_projects, ARRAY[]::text[])     AS via_projects
    FROM proj
    JOIN companies c         ON c.id = proj.company_id
    JOIN presale_projects pp ON pp.project_name = proj.project_name
    LEFT JOIN via            ON via.id = c.id
    GROUP BY c.id, c.name, via.via_projects
    ORDER BY count(*) DESC, sum(pp.total_units) DESC NULLS LAST, c.name
    LIMIT ${Math.max(1, Math.min(200, limit))}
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

/**
 * 公司旗下歷年建案：備查資料（建照、完工、戶數）＋ 交易統計（透過 project_name_map 合併同案異寫）
 * tx_name 取交易筆數最多的寫法，前端用來連到地圖（地圖以交易表建案名為鍵）
 */
export function fetchCompanyProjects(id: number): Promise<Row[]> {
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
    partners AS (
      -- 同案的其他公司（共同起造、合建；第二階段的承造人也會出現在這裡）
      SELECT pc.project_name,
             json_agg(json_build_object('id', c.id, 'name', c.name, 'role', pc.role) ORDER BY pc.role, c.name) AS partners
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
           coalesce(partners.partners, '[]'::json) AS partners,
           (SELECT array_agg(permit_no ORDER BY permit_no) FROM project_permits pm WHERE pm.project_name = p.project_name) AS permits
    FROM proj
    JOIN presale_projects p ON p.project_name = proj.project_name
    LEFT JOIN txa      ON txa.project_name = p.project_name
    LEFT JOIN txp      ON txp.project_name = p.project_name
    LEFT JOIN partners ON partners.project_name = p.project_name
    ORDER BY coalesce(p.permit_date, (txa.first_tx || '-01')::date) DESC NULLS LAST, p.project_name
  `)
}
