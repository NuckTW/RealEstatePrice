import { NextResponse } from 'next/server'
import { fetchSelling } from '@/lib/queries/selling'

/** 在售建案清單（公開）：程式判斷＋人工確認合併後的結果 */
export const dynamic = 'force-dynamic'   // 人工確認後要馬上反映，不能預先產生

export async function GET() {
  try {
    return NextResponse.json(await fetchSelling())
  } catch (err) {
    console.error('[/api/selling]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
