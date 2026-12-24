import { unstable_cache } from 'next/cache'
import { supabaseAdmin } from '@/lib/supabase'

export type Row = Record<string, unknown>

/** 執行唯讀 SQL（失敗時丟出例外） */
export async function runQuery(sql: string): Promise<Row[]> {
  const { data, error } = await supabaseAdmin.rpc('execute_query', { query_text: sql.trim() })
  if (error) throw error
  return (data as Row[]) ?? []
}

/**
 * AI 問答專用：執行 LLM 產生的 SQL，回傳 { rows, error } 而不丟例外（錯誤訊息要回報給使用者）
 * 走 chat_query 而不是 execute_query：DB 端以唯讀 chat_reader 身分執行、只能讀 transactions 與統計 view、
 * 8 秒逾時、最多回 10001 筆（見 supabase/migrations/20261029_chat_query_readonly.sql）
 * ⚠️ LLM 或使用者輸入產生的 SQL 一律走這裡，不要用 runQuery / cachedQuery
 */
export async function runChatQuery(sql: string): Promise<{ rows: Row[]; error: { message: string } | null }> {
  const { data, error } = await supabaseAdmin.rpc('chat_query', { query_text: sql })
  const rows = Array.isArray(data) ? (data as Row[]) : data ? [data as Row] : []
  return { rows, error }
}

/**
 * 所有 cachedQuery 共用的快取標籤（ISR 頁面用到 cachedQuery 時也會一併掛上這個標籤）。
 * 資料寫入後由 /api/revalidate 對這個標籤呼叫 revalidateTag，讓網站立即讀到新資料。
 */
export const TRANSACTIONS_CACHE_TAG = 'transactions'

/**
 * 帶快取的唯讀查詢：以 SQL 字串為快取 key。
 * 爬蟲寫完資料會打 /api/revalidate 讓快取立即失效（見 scripts/revalidate_cache.py）；
 * revalidate: 3600 只是保底（例如手動在 SQL Editor 改資料、忘了清快取時，最多 1 小時後自動更新）。
 */
export const cachedQuery = unstable_cache(
  (sql: string) => runQuery(sql),
  ['execute-query'],
  { revalidate: 3600, tags: [TRANSACTIONS_CACHE_TAG] }
)
