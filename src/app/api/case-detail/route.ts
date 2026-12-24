import { NextRequest, NextResponse } from 'next/server'
import { parseRocDateRange } from '@/lib/filters'
import { fetchCaseDetail } from '@/lib/queries/projects'
import { fetchCaseCancellations, fetchCancellationMeta, fetchCancellationStats } from '@/lib/queries/cancellations'
import { QUICK_CANCEL_DAYS, median, toCancelMeta, type CancelRow, type CancelSummary } from '@/lib/cancellation'

const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v))

/** 預售建案的解約清單＋摘要；解約率分母沿用全市統計（跟建案排行同一個數字） */
async function caseCancellations(district: string, name: string) {
  const [rows, stats, meta] = await Promise.all([
    fetchCaseCancellations(district, name),
    fetchCancellationStats(),
    fetchCancellationMeta(),
  ])
  const list: CancelRow[] = rows.map(r => ({
    serial_number:      String(r.serial_number),
    transaction_date:   String(r.transaction_date),
    cancel_date:        (r.cancel_date as string | null) ?? null,
    hold_days:          num(r.hold_days),
    unit_number:        (r.unit_number as string | null) ?? null,
    floor:              (r.floor as string | null) ?? null,
    total_floors:       num(r.total_floors),
    rooms:              Number(r.rooms ?? 0),
    area:               num(r.area),
    unit_price:         num(r.unit_price),
    total_price:        num(r.total_price),
    cancel_note:        (r.cancel_note as string | null) ?? null,
    resale_date:        (r.resale_date as string | null) ?? null,
    resale_unit_price:  num(r.resale_unit_price),
    resale_total_price: num(r.resale_total_price),
    resale_diff_pct:    num(r.resale_diff_pct),
  }))

  const key = name.trim().toLowerCase()
  const st = stats.find(s => String(s.pkey) === key)
  const soldUnits = Number(st?.sold_units ?? 0)
  // 同戶多次解約只算一戶（棟號＋樓層；棟號缺漏就用編號）
  const unitOf = (r: CancelRow) => r.unit_number ? `${r.unit_number.replace(/\s/g, '').toUpperCase()}|${r.floor ?? ''}` : r.serial_number
  // 戶數以資料庫的統計為準（跟建案排行同一個數字），查不到才用清單自己算
  const cancelUnits = st ? Number(st.cancel_units ?? 0) : new Set(list.map(unitOf)).size
  const summary: CancelSummary = {
    cancelUnits,
    soldUnits,
    rate:             soldUnits > 0 ? Math.round(cancelUnits / soldUnits * 1000) / 10 : null,
    hasPre:           !!st?.has_pre,
    resoldUnits:      new Set(list.filter(r => r.resale_date).map(unitOf)).size,
    medianResaleDiff: median(list.map(r => r.resale_diff_pct).filter((v): v is number => v != null)),
    medianHoldDays:   median(list.map(r => r.hold_days).filter((v): v is number => v != null)),
    quickCount:       list.filter(r => r.hold_days != null && r.hold_days <= QUICK_CANCEL_DAYS).length,
  }
  return { rows: list, summary, meta: toCancelMeta(meta[0]) }
}

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  const caseType = p.get('case_type') ?? 'presale'   // 'presale' | 'existing'
  // 長度上限：明細與解約查詢共用，避免超長字串打到資料庫
  const district = (p.get('district') ?? '').slice(0, 20)
  const name     = (p.get('name') ?? '').slice(0, 120)   // 成屋的 name 是去樓層地址，120 字足夠

  try {
    const [rows, cancellations] = await Promise.all([
      fetchCaseDetail({ caseType, district, name, dateRange: parseRocDateRange(p) }),
      caseType === 'presale' ? caseCancellations(district, name) : null,
    ])
    return NextResponse.json({ rows, cancellations })
  } catch (err) {
    console.error('[/api/case-detail]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
