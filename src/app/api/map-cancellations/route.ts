import { NextRequest, NextResponse } from 'next/server'
import { buildWhere } from '@/lib/filters'
import { fetchCancelMarkers, fetchCancellationMeta } from '@/lib/queries/cancellations'
import { toCancelMeta } from '@/lib/cancellation'

/**
 * 地圖的解約標記（依建案彙總）。全站篩選照樣套用，期間指「簽約日」；
 * 只看成屋時沒有解約資料（解約情形是預售獨有的欄位）。
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  if ((p.get('presale') ?? 'all') === 'false') return NextResponse.json({ markers: [], cancelMeta: null })

  try {
    const [rows, meta] = await Promise.all([fetchCancelMarkers(buildWhere(p, 'c')), fetchCancellationMeta()])
    const markers = rows.map(r => ({
      location_key:      String(r.location_key),
      district:          String(r.district ?? ''),
      cancel_count:      Number(r.cancel_count),
      cancel_unit_price: r.cancel_unit_price != null ? Number(r.cancel_unit_price) : null,
      cancel_avg_total:  r.cancel_avg_total != null ? Number(r.cancel_avg_total) : null,
      last_cancel_date:  (r.last_cancel_date as string | null) ?? null,
      lat:               Number(r.lat),
      lon:               Number(r.lon),
    }))
    return NextResponse.json({ markers, cancelMeta: toCancelMeta(meta[0]) })
  } catch (err) {
    console.error('[/api/map-cancellations]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
