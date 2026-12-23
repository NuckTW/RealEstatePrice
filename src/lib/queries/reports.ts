/**
 * 報告頁（/reports）查詢。兩種切法共用同一套口徑與輸出：
 *   旬報：以「寫入日期」切出每一批匯入的資料
 *   月報：以「交易月份」切（補登舊件歸回原本的交易月，沒有 late 這一類）
 *
 * 批次：scraper 每月 1、11、21 日匯入，transactions.created_at（換成台灣日期）相同的就是同一批。
 *   - 2026-06-01 是首次整批灌入的歷史資料、不是一般批次，所以從 REPORT_START 起算
 *   - 少於 BATCH_MIN_ROWS 筆的日期視為手動補跑的零星寫入，不列為批次
 *   - 最新交易日比寫入日早 RESCAN_DAYS 天以上的是「補掃」（例：12/10 重掃舊季度），
 *     列出但不拿來當「上一批」比較
 *
 * 統計口徑（與市場頁一致，見 marketQuarterly.ts 檔頭）：
 *   - 住宅：主要用途住家用、住商用、見其他登記事項；型態限住宅大樓、華廈、透天厝、公寓、套房（店面、辦公等不算）
 *   - 排除特殊關係；成屋排除預售交屋的二次申報（備註標記或屋齡 < 0）
 *   - 成屋只看「新成屋」：屋齡 0–5 年（交易年 − 完工年），而且交易日在寫入日前 3 個月內
 *     （更早的是補登舊件，價格反映的是舊行情）
 *   - 預售：本批全部住宅成交
 * 單價：unit_price_sqm × 3.3058 / 10000（萬/坪，官方單價已扣車位）；坪數：(建物 − 車位面積) × 0.3025
 * 每段 json_agg 都要有完整排序（含次要排序）：凍結存檔用內容雜湊判斷「有沒有變」，順序不固定會一直出新版。
 */
// 不 import client.ts（裡面有 next/cache）：排程腳本（scripts/reports）在 Next 之外也要用同一套 SQL，
// 所以查詢函式由呼叫端傳入（網站傳 cachedQuery、腳本直接呼叫 execute_query）
import { ZONES, zoneCondition } from '../zones'
import { LAND_SCOPE_SQL, ZONE_CLASS_SQL } from './landScope'

export type Row = Record<string, unknown>
export type Runner = (sql: string) => Promise<Row[]>

/** 批次起算日（含），見檔頭 */
export const REPORT_START = '2026-06-11'
/** 少於這個筆數的寫入日不算一批 */
export const BATCH_MIN_ROWS = 50
/** 最新交易日早於寫入日這麼多天 → 補掃 */
export const RESCAN_DAYS = 45
/** 既有建案異動：本批至少幾戶才比較 */
export const CHG_MIN_UNITS = 3

/** 台灣日期 */
const CD_SQL = (p = '') => `(${p}created_at AT TIME ZONE 'Asia/Taipei')::date`

/** 屋齡（交易年 − 完工年）；完工年月格式不對時為 NULL */
const AGE_SQL = `CASE WHEN completion_date ~ '^[0-9]{3}'
  THEN EXTRACT(YEAR FROM transaction_date)::int - (LEFT(completion_date, 3)::int + 1911) END`

/** 建物型態：住宅五類，其餘歸「其他」（店面、辦公、廠辦…，不列入統計） */
const BT_SQL = `CASE
  WHEN TRIM(building_type) LIKE '住宅大樓%' THEN '住宅大樓'
  WHEN TRIM(building_type) LIKE '華廈%'     THEN '華廈'
  WHEN TRIM(building_type) LIKE '透天厝%'   THEN '透天厝'
  WHEN TRIM(building_type) LIKE '公寓%'     THEN '公寓'
  WHEN TRIM(building_type) LIKE '套房%'     THEN '套房'
  ELSE '其他' END`

/** 住宅且有價格（預售與成屋共用） */
const RESIDENTIAL_SQL = `main_use IN ('住家用', '住商用', '見其他登記事項')
  AND bt <> '其他' AND unit_price_sqm > 0 AND total_price > 0`

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
function assertDate(d: string): string {
  if (!DATE_RE.test(d)) throw new Error(`日期格式錯誤：${d}`)
  return d
}

/** 交易月（'2026-10'）的日期範圍條件；months 可不連續 */
function monthSql(months: string[], col = 'transaction_date'): string {
  if (!months.length) return 'false'
  return `(${months.map(m => {
    if (!MONTH_RE.test(m)) throw new Error(`月份格式錯誤：${m}`)
    return `(${col} >= '${m}-01' AND ${col} < '${m}-01'::date + INTERVAL '1 month')`
  }).join(' OR ')})`
}
const cdSql = (dates: string[]) => (dates.length ? `${CD_SQL()} IN (${dates.map(d => `'${assertDate(d)}'`).join(', ')})` : 'false')

/** 重劃區／生活圈代號（zones.ts 的 id），不在任何一區為 NULL；用在有 district、address、project_name 欄的查詢 */
const ZONE_ID_SQL = `CASE ${ZONES.map(z => `WHEN ${zoneCondition(z)} THEN '${z.id}'`).join(' ')} END`

/**
 * 逐筆分類（CTE x0、x）：旬報、月報與各自的比較基準共用，確保同一套口徑。
 * where：cdSql(批次) 或 monthSql(交易月)；late：旬報才把交易日超過 3 個月的補登件分出去。
 * 分類 g 是互斥的（漏斗用），依序判定：
 *   預售：pre_ok / pre_special / pre_nonres
 *   成屋：dup（預售交屋二次申報）→ special → nonres（非住宅或無價格）→ late（補登舊件）
 *        → new（0–5 年）/ mid（6–10）/ old（11 年以上）/ unk（屋齡不明）
 */
const classifiedCte = (where: string, late: boolean) => `
    x0 AS (
      SELECT ${CD_SQL()} AS cd, is_presale, transaction_date, district, serial_number,
        NULLIF(TRIM(project_name), '') AS pn, project_name, address, floor, rooms, main_use, notes,
        unit_price_sqm, total_price,
        ${AGE_SQL} AS age, ${BT_SQL} AS bt,
        unit_price_sqm * 3.3058 / 10000                              AS up,
        total_price / 10000.0                                        AS tp,
        (building_area_sqm - COALESCE(parking_area_sqm, 0)) * 0.3025 AS ping
      FROM transactions
      WHERE ${where}
    ),
    x AS (
      SELECT *,
        CASE
          WHEN is_presale THEN CASE
            WHEN COALESCE(notes, '') LIKE '%特殊關係%' THEN 'pre_special'
            WHEN NOT (${RESIDENTIAL_SQL}) THEN 'pre_nonres'
            ELSE 'pre_ok' END
          WHEN COALESCE(notes, '') LIKE '%預售屋、或土地及建物分件登記%' OR COALESCE(age, 0) < 0 THEN 'dup'
          WHEN COALESCE(notes, '') LIKE '%特殊關係%' THEN 'special'
          WHEN NOT (${RESIDENTIAL_SQL}) THEN 'nonres'
          ${late ? `WHEN transaction_date < cd - INTERVAL '3 months' THEN 'late'` : ''}
          WHEN age BETWEEN 0 AND 5  THEN 'new'
          WHEN age BETWEEN 6 AND 10 THEN 'mid'
          WHEN age > 10 THEN 'old'
          ELSE 'unk' END AS g
      FROM x0
    )`

/** 批次清單：寫入日、成屋/預售筆數、最新交易日 */
export function fetchBatches(run: Runner): Promise<Row[]> {
  return run(`
    SELECT ${CD_SQL()}::text AS cd,
      COUNT(*) FILTER (WHERE NOT is_presale)::int AS ex_n,
      COUNT(*) FILTER (WHERE is_presale)::int     AS pre_n,
      MAX(transaction_date)::text                 AS max_td
    FROM transactions
    WHERE created_at >= ('${REPORT_START}'::date)::timestamp AT TIME ZONE 'Asia/Taipei'
    GROUP BY ${CD_SQL()}
    HAVING COUNT(*) >= ${BATCH_MIN_ROWS}
    ORDER BY 1 DESC
  `)
}

/**
 * 一批的完整旬報（一次查完，回傳一列 j 欄位的 JSON）。
 * prev：上一個一般批次的寫入日（算「較上批」用），沒有就傳 null。
 */
export function fetchBatchReport(run: Runner, date: string, prev: string | null): Promise<Row[]> {
  const d = assertDate(date)
  return run(reportSql({
    cte: classifiedCte(cdSql(prev ? [d, prev] : [d]), true),
    cur: `cd = '${d}'`,
    prev: prev ? `cd = '${assertDate(prev)}'` : 'false',
    before: `created_at < ('${d}'::date)::timestamp AT TIME ZONE 'Asia/Taipei'`,
    land: `${CD_SQL()} = '${d}'`,
    cancel: `(moved_at AT TIME ZONE 'Asia/Taipei')::date = '${d}'`,
  }))
}

/** 一個交易月的完整月報（輸出格式與旬報相同；較上月、去年同月從 fetchTrend 取） */
export function fetchMonthReport(run: Runner, month: string): Promise<Row[]> {
  return run(reportSql({
    cte: classifiedCte(monthSql([month]), false),
    cur: 'true',
    prev: 'false',
    before: `transaction_date < '${month}-01'`,
    land: monthSql([month]),
    cancel: monthSql([month], 'cancel_date'),
  }))
}

/** cur／prev：套在 x 上的條件；before：建案歷史（本期之前）；land／cancel：土地、解約各自的條件 */
function reportSql(o: { cte: string; cur: string; prev: string; before: string; land: string; cancel: string }): string {
  return `
    WITH ${o.cte},
    -- 本期納入統計的：預售住宅＋新成屋
    s AS (
      SELECT *, CASE WHEN is_presale THEN 'pre' ELSE 'new' END AS seg
      FROM x WHERE ${o.cur} AND g IN ('pre_ok', 'new')
    ),
    -- 預售建案歷史（本期之前的住宅成交），以行政區＋建案名為鍵
    h AS (
      SELECT district, TRIM(project_name) AS pn, COUNT(*)::int AS hn, AVG(up) AS hup
      FROM (
        SELECT district, project_name, unit_price_sqm * 3.3058 / 10000 AS up, ${BT_SQL} AS bt,
               main_use, unit_price_sqm, total_price
        FROM transactions
        WHERE is_presale AND ${o.before}
          AND COALESCE(notes, '') NOT LIKE '%特殊關係%' AND TRIM(COALESCE(project_name, '')) <> ''
      ) q
      WHERE ${RESIDENTIAL_SQL}
      GROUP BY 1, 2
    ),
    proj AS (
      SELECT district, pn, COUNT(*)::int AS n, AVG(up) AS up, AVG(tp) AS tp,
        MIN(ping) AS pmin, MAX(ping) AS pmax, MODE() WITHIN GROUP (ORDER BY bt) AS bt
      FROM s WHERE seg = 'pre' AND pn IS NOT NULL GROUP BY 1, 2
    )
    SELECT json_build_object(
      'recv', (SELECT json_build_object(
          'ex', COUNT(*) FILTER (WHERE NOT is_presale),
          'pre', COUNT(*) FILTER (WHERE is_presale)) FROM x WHERE ${o.cur}),
      'funnel', (SELECT json_object_agg(g, n) FROM (
          SELECT g, COUNT(*)::int AS n FROM x WHERE ${o.cur} GROUP BY g) f),
      'bands', (SELECT json_agg(b) FROM (
          SELECT g, COUNT(*)::int AS n, ROUND(AVG(up)::numeric, 1) AS avg_up,
            ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY up))::numeric, 1) AS med_up
          FROM x WHERE ${o.cur} AND g IN ('mid', 'old', 'late') GROUP BY g) b),
      'kpi', (SELECT json_agg(k) FROM (
          SELECT seg, bt, COUNT(*)::int AS n,
            ROUND(AVG(up)::numeric, 1) AS avg_up,
            ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY up))::numeric, 1) AS med_up,
            ROUND(AVG(tp)::numeric) AS avg_tp,
            ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY tp))::numeric) AS med_tp,
            ROUND(AVG(ping)::numeric, 1) AS avg_ping
          FROM s GROUP BY GROUPING SETS ((seg), (seg, bt))) k),
      'prev', (SELECT json_agg(v) FROM (
          SELECT CASE WHEN is_presale THEN 'pre' ELSE 'new' END AS seg, COUNT(*)::int AS n,
            ROUND(AVG(up)::numeric, 1) AS avg_up, ROUND(AVG(tp)::numeric) AS avg_tp
          FROM x WHERE ${o.prev} AND g IN ('pre_ok', 'new') GROUP BY 1) v),
      'rooms', (SELECT json_agg(r ORDER BY r.seg, r.bt, r.rb) FROM (
          SELECT seg, bt,
            CASE WHEN rooms >= 4 THEN '4+' WHEN rooms BETWEEN 1 AND 3 THEN rooms::text ELSE '0' END AS rb,
            COUNT(*)::int AS n, ROUND(AVG(up)::numeric, 1) AS avg_up, ROUND(AVG(tp)::numeric) AS avg_tp,
            ROUND(AVG(ping)::numeric, 1) AS avg_ping
          FROM s WHERE bt IN ('住宅大樓', '華廈') GROUP BY 1, 2, 3) r),
      'newp', (SELECT json_agg(np ORDER BY np.n DESC, np.avg_up DESC, np.district, np.pn) FROM (
          SELECT p.district, p.pn, p.n, ROUND(p.up::numeric, 1) AS avg_up, ROUND(p.tp::numeric) AS avg_tp,
            ROUND(p.pmin::numeric) AS pmin, ROUND(p.pmax::numeric) AS pmax, p.bt
          FROM proj p WHERE NOT EXISTS (SELECT 1 FROM h WHERE h.district = p.district AND h.pn = p.pn)) np),
      'chg', (SELECT json_agg(c ORDER BY c.diff_pct DESC, c.district, c.pn) FROM (
          SELECT p.district, p.pn, p.n, ROUND(p.up::numeric, 1) AS avg_up, ROUND(h.hup::numeric, 1) AS hist_up,
            h.hn, ROUND(((p.up / h.hup - 1) * 100)::numeric, 1) AS diff_pct
          FROM proj p JOIN h ON h.district = p.district AND h.pn = p.pn
          WHERE p.n >= ${CHG_MIN_UNITS}) c),
      -- 全部預售建案（月報的成交排行用；hn 為空＝首次成交）
      'proj', (SELECT json_agg(c ORDER BY c.n DESC, c.avg_up DESC, c.district, c.pn) FROM (
          SELECT p.district, p.pn, p.n, p.bt, ROUND(p.up::numeric, 1) AS avg_up, ROUND(p.tp::numeric) AS avg_tp,
            ROUND(h.hup::numeric, 1) AS hist_up, h.hn, ROUND(((p.up / h.hup - 1) * 100)::numeric, 1) AS diff_pct
          FROM proj p LEFT JOIN h ON h.district = p.district AND h.pn = p.pn) c),
      'anchor', (SELECT json_agg(a ORDER BY a.up DESC, a.sn) FROM (
          SELECT serial_number AS sn, district, address, bt, floor, age, ROUND(ping::numeric, 1) AS ping,
            ROUND(up::numeric, 1) AS up, ROUND(tp::numeric) AS tp
          FROM s WHERE seg = 'new' AND bt IN ('住宅大樓', '華廈') ORDER BY s.up DESC, s.serial_number LIMIT 5) a),
      'rows', (SELECT json_agg(r ORDER BY r.d DESC, r.up DESC, r.id) FROM (
          SELECT serial_number AS id, seg, transaction_date::text AS d, district, pn, address, bt, floor, rooms, age,
            ${ZONE_ID_SQL} AS zone,
            -- 單價、總價多留幾位：分區頁由前端拿逐筆重算平均，先四捨五入會差 0.1
            ROUND(ping::numeric, 1) AS ping, ROUND(up::numeric, 3) AS up, ROUND(tp::numeric, 1) AS tp
          FROM s) r),
      'land', (SELECT COUNT(*)::int FROM land_transactions WHERE ${o.land}),
      'cancel', (SELECT COUNT(*)::int FROM presale_cancellations WHERE ${o.cancel})
    ) AS j
  `
}

/**
 * 分區基準逐筆合併。旬報：前 N 個一般批次（不含本批與補掃）；月報：前 3 個交易月。
 * dist：行政區 × 市場的筆數與平均；zrows：落在重劃區／生活圈的逐筆（單區頁的價格、型態、房數由前端算）。
 */
export function fetchAreaBase(run: Runner, base: { batches: string[] } | { months: string[] }): Promise<Row[]> {
  return run(`
    WITH ${'months' in base ? classifiedCte(monthSql(base.months), false) : classifiedCte(cdSql(base.batches), true)},
    s AS (
      SELECT *, CASE WHEN is_presale THEN 'pre' ELSE 'new' END AS seg, ${ZONE_ID_SQL} AS zone
      FROM x WHERE g IN ('pre_ok', 'new')
    )
    SELECT json_build_object(
      'dist', (SELECT json_agg(a ORDER BY a.district, a.seg) FROM (
          SELECT district, seg, COUNT(*)::int AS n,
            ROUND(AVG(up)::numeric, 3) AS avg_up, ROUND(AVG(tp)::numeric, 1) AS avg_tp
          FROM s GROUP BY 1, 2) a),
      'zrows', (SELECT json_agg(r ORDER BY r.zone, r.seg, r.id) FROM (
          SELECT zone, seg, serial_number AS id, district, pn, bt, rooms, ROUND(ping::numeric, 1) AS ping,
            ROUND(up::numeric, 3) AS up, ROUND(tp::numeric, 1) AS tp
          FROM s WHERE zone IS NOT NULL) r)
    ) AS j
  `)
}

/**
 * 本期土地的使用分區統計：全市（is_all = 1）與各行政區。
 * 分組沿用土地頁的 ZONE_CLASS_SQL，但丁種建築用地（工業性質）從非都市建地拆出來成 nind；
 * ok＝可比（LAND_SCOPE_SQL：排除持分、特殊關係、公設、政府標讓售、未滿 10 坪），單價與面積只算可比的。
 */
export function fetchLandStats(run: Runner, period: { batch: string } | { month: string }): Promise<Row[]> {
  const pct = (q: number, col: string, digits: number) =>
    `ROUND((percentile_cont(${q}) WITHIN GROUP (ORDER BY ${col}) FILTER (WHERE ok))::numeric, ${digits})`
  return run(`
    SELECT GROUPING(district)::int AS is_all, district, cls, COUNT(*)::int AS n,
      COUNT(*) FILTER (WHERE ok)::int AS ok,
      ${pct(0.25, 'up', 1)} AS p25, ${pct(0.5, 'up', 1)} AS p50, ${pct(0.75, 'up', 1)} AS p75,
      ${pct(0.5, 'ping', 0)} AS ping
    FROM (
      SELECT district,
        CASE (${ZONE_CLASS_SQL()})
          WHEN 'nbld' THEN CASE WHEN non_urban_category = '丁種建築用地' THEN 'nind' ELSE 'nbld' END
          WHEN 'uoth' THEN 'oth' WHEN 'noth' THEN 'oth' WHEN 'unk' THEN 'oth'
          ELSE (${ZONE_CLASS_SQL()}) END AS cls,
        ${LAND_SCOPE_SQL()} AS ok,
        unit_price_sqm * 3.3058 / 10000 AS up, land_area_sqm / 3.3058 AS ping
      FROM land_transactions
      WHERE ${'month' in period ? monthSql([period.month]) : cdSql([period.batch])}
    ) q
    GROUP BY GROUPING SETS ((cls), (district, cls))
    ORDER BY 1 DESC, 2, 3
  `)
}

/**
 * 月報走勢：各交易月 × 市場的筆數、平均與中位（bt = 'all' 全部住宅、'tower' 只看住宅大樓，後者較不受產品組成影響）。
 */
export function fetchTrend(run: Runner, months: string[]): Promise<Row[]> {
  return run(`
    WITH ${classifiedCte(monthSql(months), false)}
    SELECT to_char(transaction_date, 'YYYY-MM') AS tm, CASE WHEN is_presale THEN 'pre' ELSE 'new' END AS seg,
      CASE WHEN GROUPING(bt) = 1 THEN 'all' ELSE 'tower' END AS bt, COUNT(*)::int AS n,
      ROUND(AVG(up)::numeric, 1) AS avg_up, ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY up))::numeric, 1) AS med_up,
      ROUND(AVG(tp)::numeric) AS avg_tp
    FROM x WHERE g IN ('pre_ok', 'new')
    GROUP BY GROUPING SETS ((1, 2), (1, 2, bt))
    HAVING GROUPING(bt) = 1 OR bt = '住宅大樓'
    ORDER BY 1, 2, 3
  `)
}

/**
 * 各交易月的資料是哪一天寫入的（交易月 × 市場 × 寫入日）：用來估計「同一時點通常收到幾成」。
 * 2026-06-01 以前的資料是一次灌入的，早於 REPORT_START 的時點不能用，由呼叫端排除。
 */
export function fetchArrivals(run: Runner, months: string[]): Promise<Row[]> {
  return run(`
    WITH ${classifiedCte(monthSql(months), false)}
    SELECT to_char(transaction_date, 'YYYY-MM') AS tm, CASE WHEN is_presale THEN 'pre' ELSE 'new' END AS seg, cd::text,
      COUNT(*)::int AS n, ROUND(SUM(up)::numeric, 3) AS s_up, ROUND(SUM(tp)::numeric, 1) AS s_tp
    FROM x WHERE g IN ('pre_ok', 'new')
    GROUP BY 1, 2, cd ORDER BY 1, 2, 3
  `)
}

/** 各交易月的土地筆數（全部，不篩）：判斷這個月的土地是不是漏匯 */
export function fetchLandMonthly(run: Runner, months: string[]): Promise<Row[]> {
  return run(`
    SELECT to_char(transaction_date, 'YYYY-MM') AS tm, COUNT(*)::int AS n
    FROM land_transactions WHERE ${monthSql(months)} GROUP BY 1 ORDER BY 1
  `)
}

/**
 * 凍結存檔清單（data_reports，新版在前）。period 只接受 YYYY-MM-DD 或 YYYY-MM。
 * 網站走不快取的 runQuery：排程剛寫入的新版要馬上讀得到；表很小，查一次不到幾毫秒。
 */
export function fetchArchives(run: Runner, kind: 'batch' | 'month' | 'cumulative', period: string): Promise<Row[]> {
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(period)) throw new Error(`期別格式錯誤：${period}`)
  return run(`
    SELECT version, content_hash, json_path, pdf_path, drive_file_id,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
    FROM data_reports
    WHERE kind = '${kind}' AND period = '${period}'
    ORDER BY version DESC
  `)
}
