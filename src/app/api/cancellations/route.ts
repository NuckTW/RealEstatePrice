import { NextResponse } from 'next/server'
import { fetchCancellationList, fetchCancellationMeta, fetchSignedByDistrictQuarter } from '@/lib/queries/cancellations'
import { toCancelListRow, toCancelMeta, type CancellationsResponse, type SignedCell } from '@/lib/cancellation'

/**
 * 全部預售解約件（解約名單總表、市場頁「預售解約」段落共用）。
 * 不吃篩選列：資料量小（數百筆），篩選、排序、彙總都在前端做。
 */
export async function GET() {
  try {
    const [rows, signed, meta] = await Promise.all([
      fetchCancellationList(), fetchSignedByDistrictQuarter(), fetchCancellationMeta(),
    ])
    const cells: SignedCell[] = signed.map(r => ({
      district: String(r.district ?? ''),
      q:        String(r.q),
      signed:   Number(r.signed),
      cancels:  Number(r.cancels),
    }))
    const dataTo = signed.reduce<string | null>((m, r) => {
      const d = (r.last_date as string | null) ?? null
      return d && (!m || d > m) ? d : m
    }, null)
    const body: CancellationsResponse = { rows: rows.map(toCancelListRow), signed: cells, meta: toCancelMeta(meta[0]), dataTo }
    return NextResponse.json(body)
  } catch (err) {
    console.error('[/api/cancellations]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
