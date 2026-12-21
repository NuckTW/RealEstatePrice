import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { TRANSACTIONS_CACHE_TAG } from '@/lib/queries/client'

/**
 * 資料更新後清快取（爬蟲寫完 Supabase 後呼叫）
 *
 * 呼叫端：
 * - GitHub Actions：scraper.yml、tnh-opendata.yml 最後一步跑 scripts/revalidate_cache.py
 * - 本機手動跑爬蟲後：python scripts/revalidate_cache.py（讀 .env.local 的 REVALIDATE_SECRET）
 *
 * 驗證：Authorization: Bearer <REVALIDATE_SECRET>。
 * 和 keepalive 不同，沒設定密鑰時整支關閉（回 503），避免任何人都能讓快取全部失效、灌爆資料庫。
 *
 * 為什麼用 { expire: 0 } 而不是文件推薦的 'max'：
 * 'max' 是 stale-while-revalidate，標記過期後「下一個」請求仍拿到舊資料、背景才重查。
 * 每個篩選組合（SQL 字串）是各自的快取 key，等於每種查法都會有一位使用者先看到舊資料
 * （2026-12-21 地圖查 115/11 預售回 0 個點就是這種情況）。
 * 資料每月只更新 3 次、重查只是一次 SQL，正確性比快一點重要，所以讓下一個請求直接重查。
 */
export const dynamic = 'force-dynamic'

/** 用固定時間比對，避免從回應時間猜出密鑰 */
function isAuthorized(req: NextRequest, secret: string): boolean {
  const got = Buffer.from(req.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${secret}`)
  return got.length === expected.length && timingSafeEqual(got, expected)
}

export async function POST(req: NextRequest) {
  const secret = process.env.REVALIDATE_SECRET
  if (!secret) {
    return NextResponse.json({ error: 'REVALIDATE_SECRET 未設定' }, { status: 503 })
  }
  if (!isAuthorized(req, secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  // 同一標籤也掛在用到 cachedQuery 的 ISR 頁面上（layout 的資料最新日），頁面會一起重產
  revalidateTag(TRANSACTIONS_CACHE_TAG, { expire: 0 })

  return NextResponse.json({
    revalidated: [TRANSACTIONS_CACHE_TAG],
    at: new Date().toISOString(),
  })
}
