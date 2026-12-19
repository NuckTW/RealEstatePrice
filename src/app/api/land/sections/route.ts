import { NextRequest, NextResponse } from 'next/server'
import { fetchLandMeta, buildLandWhere, fetchLandSections } from '@/lib/queries/land'
import { parseLandWhere } from '@/lib/landParams'
import type { LandSectionRow, LandSectionsResponse } from '@/lib/land'

const LIMIT = 300

const numOrNull = (v: unknown) => (v == null ? null : Number(v))

export async function GET(req: NextRequest) {
  try {
    const meta = await fetchLandMeta()
    const lastDate = meta[0]?.last_date ? String(meta[0].last_date) : null
    if (!lastDate) return NextResponse.json({ error: '查無土地資料' }, { status: 500 })

    // 地段行情要同時算全部件數與行情件數，口徑在 SQL 裡用 FILTER 分開，這裡固定撈全部
    const w = parseLandWhere(req.nextUrl.searchParams, lastDate, 3)
    const where = buildLandWhere({ ...w, section: null, scope: 'all' })
    const rows = await fetchLandSections(where, LIMIT)

    const body: LandSectionsResponse = {
      from: w.from ?? '2020-01-01',
      rows: rows.map((r): LandSectionRow => ({
        section: String(r.section),
        district: String(r.district ?? ''),
        n: Number(r.n ?? 0),
        nAll: Number(r.n_all ?? 0),
        p25: numOrNull(r.p25), p50: numOrNull(r.p50), p75: numOrNull(r.p75),
        lastDate: r.last_date == null ? null : String(r.last_date),
        lastUnit: numOrNull(r.last_unit),
      })),
    }
    return NextResponse.json(body)
  } catch (err) {
    console.error('[/api/land/sections]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
