/**
 * 報告腳本共用：環境變數、Supabase（service role）、唯讀 SQL 執行。
 * 一律在專案根目錄執行（npx tsx scripts/reports/…）；本機自動讀 .env.local，Actions 由 secrets 帶入。
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Row, Runner } from '../../src/lib/queries/reports'

export const ROOT = process.cwd()
if (!existsSync(resolve(ROOT, 'package.json')) || !existsSync(resolve(ROOT, 'scripts/reports'))) {
  throw new Error('請在專案根目錄執行（npx tsx scripts/reports/…）')
}

/** 本機：讀 .env.local（不覆寫已存在的環境變數）；Actions 沒有這個檔，直接用 secrets */
const envFile = resolve(ROOT, '.env.local')
if (existsSync(envFile)) process.loadEnvFile(envFile)

export function need(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`缺少環境變數 ${name}`)
  return v
}

export function supabaseAdmin(): SupabaseClient {
  return createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

/**
 * 與網站 runQuery 相同：走 execute_query RPC（只能 SELECT）。
 * 資料庫冷啟動時第一次大查詢常超過 statement timeout，第二次（快取熱了）就快了 → 逾時最多重試 3 次
 */
export function runner(sb: SupabaseClient): Runner {
  return async (sql: string) => {
    for (let attempt = 1; ; attempt++) {
      const t0 = Date.now()
      const { data, error } = await sb.rpc('execute_query', { query_text: sql.trim() })
      if (!error) return (data as Row[]) ?? []
      if (attempt < 4 && /statement timeout/i.test(error.message)) {
        console.log(`[reports] 查詢逾時（${((Date.now() - t0) / 1000).toFixed(1)} 秒），第 ${attempt} 次重試`)
        await new Promise(r => setTimeout(r, 3000))
        continue
      }
      throw new Error(`SQL 失敗：${error.message}`)
    }
  }
}
