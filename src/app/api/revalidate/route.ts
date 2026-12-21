import { createHmac, timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { TRANSACTIONS_CACHE_TAG } from '@/lib/queries/client'

/**
 * 資料更新後清快取（爬蟲寫完 Supabase 後呼叫）
 *
 * 呼叫端：
 * - GitHub Actions：scraper.yml、tnh-opendata.yml 最後一步跑 scripts/revalidate_cache.py
 * - 本機手動跑爬蟲後：python scripts/revalidate_cache.py
 *
 * 驗證：不另設密鑰，沿用 Vercel、GitHub secrets、本機 .env.local 本來就有的 SUPABASE_SERVICE_ROLE_KEY。
 * 呼叫端不送出金鑰本身，而是送「時間戳＋HMAC 簽章」：
 *   X-Revalidate-Timestamp: <Unix 秒>
 *   X-Revalidate-Signature: hex(HMAC-SHA256(SUPABASE_SERVICE_ROLE_KEY, "revalidate:<Unix 秒>"))
 * 這裡用自己那把重算比對；時間差超過 5 分鐘就拒絕，舊簽章不能拿來重放。
 * 金鑰輪替時照原本的三處同步（見 docs/ARCHITECTURE.md），不需要多管一把。
 *
 * 為什麼用 { expire: 0 } 而不是文件推薦的 'max'：
 * 'max' 是 stale-while-revalidate，標記過期後「下一個」請求仍拿到舊資料、背景才重查。
 * 每個篩選組合（SQL 字串）是各自的快取 key，等於每種查法都會有一位使用者先看到舊資料
 * （2026-12-21 地圖查 115/11 預售回 0 個點就是這種情況）。
 * 資料每月只更新 3 次、重查只是一次 SQL，正確性比快一點重要，所以讓下一個請求直接重查。
 */
export const dynamic = 'force-dynamic'

/** 簽章有效時間（秒）：容許呼叫端與 Vercel 的時鐘誤差 */
const MAX_SKEW_SEC = 300

/** 驗證時間戳與 HMAC 簽章；用固定時間比對，避免從回應時間猜出簽章 */
function isAuthorized(req: NextRequest, key: string): boolean {
  const ts = req.headers.get('x-revalidate-timestamp') ?? ''
  const sig = req.headers.get('x-revalidate-signature') ?? ''
  if (!/^\d{9,12}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) return false
  if (Math.abs(Date.now() / 1000 - Number(ts)) > MAX_SKEW_SEC) return false

  const expected = createHmac('sha256', key).update(`revalidate:${ts}`).digest()
  return timingSafeEqual(Buffer.from(sig, 'hex'), expected)
}

export async function POST(req: NextRequest) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) {
    return NextResponse.json({ error: 'SUPABASE_SERVICE_ROLE_KEY 未設定' }, { status: 503 })
  }
  if (!isAuthorized(req, key)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  // 同一標籤也掛在用到 cachedQuery 的 ISR 頁面上（layout 的資料最新日），頁面會一起重產
  revalidateTag(TRANSACTIONS_CACHE_TAG, { expire: 0 })

  return NextResponse.json({
    revalidated: [TRANSACTIONS_CACHE_TAG],
    at: new Date().toISOString(),
  })
}
