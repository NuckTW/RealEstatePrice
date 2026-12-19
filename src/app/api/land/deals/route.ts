import { NextRequest, NextResponse } from 'next/server'
import { fetchLandMeta, buildLandWhere, fetchLandDeals, countLandDeals, DEAL_SORTS, type DealSort } from '@/lib/queries/land'
import { parseLandWhere } from '@/lib/landParams'
import type { LandDealRow, LandDealsResponse, ZoneClass } from '@/lib/land'

const LIMIT = 50
const MAX_OFFSET = 5000   // 深層 OFFSET 會拖慢查詢，超過請縮小條件

const numOrNull = (v: unknown) => (v == null ? null : Number(v))

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  const rawOffset = parseInt(p.get('offset') ?? '0')
  const offset = Math.max(Number.isFinite(rawOffset) ? rawOffset : 0, 0)
  if (offset > MAX_OFFSET) {
    return NextResponse.json({ error: `分頁太深（超過 ${MAX_OFFSET} 筆），請縮小條件` }, { status: 400 })
  }
  const sortRaw = p.get('sort') ?? 'date'
  const sort: DealSort = Object.hasOwn(DEAL_SORTS, sortRaw) ? (sortRaw as DealSort) : 'date'
  const desc = p.get('dir') !== 'asc'

  try {
    const meta = await fetchLandMeta()
    const lastDate = meta[0]?.last_date ? String(meta[0].last_date) : null
    if (!lastDate) return NextResponse.json({ error: '查無土地資料' }, { status: 500 })

    const where = buildLandWhere(parseLandWhere(p, lastDate))
    const [rows, cnt] = await Promise.all([
      fetchLandDeals(where, sort, desc, LIMIT, offset),
      countLandDeals(where),
    ])

    const body: LandDealsResponse = {
      rows: rows.map((r): LandDealRow => ({
        serial: String(r.serial),
        date: String(r.date),
        district: String(r.district ?? ''),
        location: r.location == null ? null : String(r.location),
        section: r.section == null ? null : String(r.section),
        zone: String(r.zc) as ZoneClass,
        zoneText: r.zone_text == null ? null : String(r.zone_text),
        areaPing: numOrNull(r.area_ping),
        totalWan: numOrNull(r.total_wan),
        unitWan: numOrNull(r.unit_wan),
        parcelCount: numOrNull(r.parcel_count),
        shareType: r.share_type == null ? null : String(r.share_type),
        notes: r.notes == null ? null : String(r.notes),
        inScope: r.in_scope === true,
        parcels: Array.isArray(r.parcels) ? (r.parcels as [string | null, string | null][]) : null,
      })),
      total: Number(cnt[0]?.n ?? 0),
      limit: LIMIT,
      offset,
    }
    return NextResponse.json(body)
  } catch (err) {
    console.error('[/api/land/deals]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
