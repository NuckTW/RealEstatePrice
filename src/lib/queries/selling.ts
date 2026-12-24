/**
 * 在售建案查詢與人工確認寫入（/api/selling）
 * 資料表：supabase/migrations/20261224_sales_projects.sql
 */
import { supabaseAdmin } from '@/lib/supabase'
import { mergeReview, type ReviewRow, type ReviewStatus, type SalesProjectRow, type SellingProject } from '@/lib/selling'
import { cachedQuery } from './client'

/** 程式算的部分每旬才變，走快取；人工確認要馬上看得到，每次直接讀 */
export async function fetchSelling(): Promise<{ projects: SellingProject[]; updatedAt: string | null }> {
  const [rows, reviews] = await Promise.all([
    cachedQuery(`
      SELECT project_key, project_name, tx_name, district, address, builder, building_type,
             auto_status, auto_confidence, auto_reason, total_units, sold_presale, cancel_count,
             last_presale_date, first_sales_after, last_first_sale, unit_price::float AS unit_price,
             declare_date, selling_period, build_status, permit_nos, permit_date, started_on, first_reg_date,
             land_lots, lat::float AS lat, lon::float AS lon, loc_precision, updated_at
      FROM sales_projects
      ORDER BY project_key
    `),
    supabaseAdmin.from('sales_project_reviews').select('project_key, status, lat, lon, checked_at').limit(5000),
  ])
  if (reviews.error) throw reviews.error
  const byKey = new Map((reviews.data as ReviewRow[]).map(r => [r.project_key, r]))
  const now = Date.now()
  const list = rows as unknown as (SalesProjectRow & { updated_at: string })[]
  return {
    // 完工逾 2 年的不放上地圖，除非有人工確認過
    projects: list
      .filter(p => p.auto_status !== 'closed' || byKey.get(p.project_key)?.status)
      .map(p => {
        const { updated_at: _omit, ...rest } = p
        void _omit
        return mergeReview(rest, byKey.get(p.project_key), now)
      }),
    updatedAt: list.reduce<string | null>((m, p) => (!m || p.updated_at > m ? p.updated_at : m), null),
  }
}

/** 讀備註（內部筆記，呼叫端要先檢查密碼） */
export async function fetchReviewNote(projectKey: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.from('sales_project_reviews').select('note').eq('project_key', projectKey).maybeSingle()
  if (error) throw error
  return data?.note ?? null
}

export interface ReviewPatch {
  /** 有帶才改；null＝清除人工確認，回到程式判斷 */
  status?: ReviewStatus | null
  note?: string | null
  /** 有帶才改；null＝清除人工位置 */
  position?: { lat: number; lon: number } | null
}

/** 寫入人工確認；回傳 false＝沒有這個案子 */
export async function saveReview(projectKey: string, patch: ReviewPatch): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from('sales_projects').select('project_key').eq('project_key', projectKey).maybeSingle()
  if (error) throw error
  if (!data) return false

  const now = new Date().toISOString()
  const row: Record<string, unknown> = { project_key: projectKey, updated_at: now }
  if (patch.status !== undefined) { row.status = patch.status; row.checked_at = patch.status ? now : null }
  if (patch.note !== undefined) row.note = patch.note
  if (patch.position !== undefined) { row.lat = patch.position?.lat ?? null; row.lon = patch.position?.lon ?? null }
  // upsert 只會更新有帶的欄位：改位置不會動到狀態，反之亦然
  const res = await supabaseAdmin.from('sales_project_reviews').upsert(row, { onConflict: 'project_key' })
  if (res.error) throw res.error
  return true
}
