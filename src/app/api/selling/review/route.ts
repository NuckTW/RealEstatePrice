import { NextRequest, NextResponse } from 'next/server'
import { checkAccess } from '@/lib/aiGuard'
import { fetchReviewNote, saveReview, type ReviewPatch } from '@/lib/queries/selling'
import { REVIEW_META, TAINAN_BOUNDS, type ReviewStatus } from '@/lib/selling'

/**
 * 人工確認（需密碼，與 AI 問答同一組）
 *   GET  ?key=                               讀備註（內部筆記，公開的 /api/selling 不會帶）
 *   POST { key, status?, note?, position? }  有帶的欄位才改；帶 null 代表清除
 * 只存自己的判斷：status、短註、位置；不收外部網站的內容。
 */
const NOTE_MAX = 200

export async function GET(req: NextRequest) {
  const access = checkAccess(req)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })
  const key = req.nextUrl.searchParams.get('key')
  if (!key || key.length > 200) return NextResponse.json({ error: '缺少建案代號' }, { status: 400 })
  try {
    return NextResponse.json({ note: await fetchReviewNote(key) }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error('[/api/selling/review]', err)
    return NextResponse.json({ error: '讀取備註失敗' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const access = checkAccess(req)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

  let body: Record<string, unknown>
  try { body = (await req.json()) as Record<string, unknown> } catch { return NextResponse.json({ error: '格式錯誤' }, { status: 400 }) }
  const bad = (msg: string) => NextResponse.json({ error: msg }, { status: 400 })
  if (!body || typeof body.key !== 'string' || !body.key || body.key.length > 200) return bad('缺少建案代號')

  const patch: ReviewPatch = {}
  if ('status' in body) {
    if (body.status !== null && !(typeof body.status === 'string' && Object.hasOwn(REVIEW_META, body.status))) return bad('狀態不正確')
    patch.status = body.status as ReviewStatus | null
  }
  if ('note' in body) {
    if (body.note !== null && typeof body.note !== 'string') return bad('備註格式不正確')
    const note = body.note?.trim() ?? ''
    if (note.length > NOTE_MAX) return bad(`備註最多 ${NOTE_MAX} 字`)
    patch.note = note || null
  }
  if ('position' in body) {
    if (body.position === null) patch.position = null
    else {
      const { lat, lon } = (body.position ?? {}) as { lat?: unknown; lon?: unknown }
      const b = TAINAN_BOUNDS
      if (typeof lat !== 'number' || typeof lon !== 'number' || !(lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east)) return bad('位置不在台南範圍內')
      patch.position = { lat, lon }
    }
  }
  if (!Object.keys(patch).length) return bad('沒有要更新的內容')

  try {
    if (!(await saveReview(body.key, patch))) return NextResponse.json({ error: '查無這個建案' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[/api/selling/review]', err)
    return NextResponse.json({ error: '儲存失敗，請稍後再試' }, { status: 500 })
  }
}
