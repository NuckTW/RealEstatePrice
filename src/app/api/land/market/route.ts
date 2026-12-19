import { NextRequest, NextResponse } from 'next/server'
import { fetchMeta } from '@/lib/queries/kpi'
import {
  fetchLandMeta, fetchLandQuarterly, fetchLandDistrictTable, fetchPresaleByDistrict, LAND_START,
} from '@/lib/queries/land'
import { backfillMonths, isIncompletePeriod } from '@/lib/backfill'
import { quarterOf, quarterLabel, quarterRange, quarterStartDate, shiftQuarter } from '@/lib/quarterly'
import {
  isLandDistrict, MARKET_ZONES, type MarketZone, type LandQuarterRow, type LandDistrictRow,
  type LandMarketResponse, type PresaleDistrictRow,
} from '@/lib/land'

type Row = Record<string, unknown>

/** 土地跟成屋一樣是過戶後才申報，最近 3 個月視為申報中（同市場頁總覽） */
const BACKFILL = 3

const num = (v: unknown) => (v == null ? 0 : Number(v) || 0)
const numOrNull = (v: unknown) => (v == null ? null : Number(v))

/** 最近 4 個完整季的 [起, 迄) 日期 */
function last4(lastDate: string) {
  const months = backfillMonths(lastDate, BACKFILL)
  const all = quarterRange('2019Q1', quarterOf(lastDate))
  const latest = [...all].reverse().find(q => !isIncompletePeriod(q, months)) ?? null
  if (!latest) return null
  const first = shiftQuarter(latest, -3)
  return { first, latest, from: quarterStartDate(first), to: quarterStartDate(shiftQuarter(latest, 1)) }
}

export async function GET(req: NextRequest) {
  try {
    const d = req.nextUrl.searchParams.get('district')
    const district = isLandDistrict(d) ? d : null

    const [landMeta, txMeta] = await Promise.all([fetchLandMeta(), fetchMeta()])
    const lastDate = landMeta[0]?.last_date ? String(landMeta[0].last_date) : null
    if (!lastDate) return NextResponse.json({ error: '查無土地資料' }, { status: 500 })

    const months = backfillMonths(lastDate, BACKFILL)
    const quarters = quarterRange(quarterOf(LAND_START), quarterOf(lastDate))
    const isInc = (q: string) => isIncompletePeriod(q, months)
    const latestComplete = [...quarters].reverse().find(q => !isInc(q)) ?? null

    const landWin = last4(lastDate)
    const txLast = txMeta[0]?.last_date ? String(txMeta[0].last_date) : null
    const preWin = txLast ? last4(txLast) : null

    const [qRows, dRows, pRows] = await Promise.all([
      fetchLandQuarterly(district),
      landWin ? fetchLandDistrictTable(landWin.from, landWin.to) : Promise.resolve([] as Row[]),
      preWin ? fetchPresaleByDistrict(preWin.from, preWin.to) : Promise.resolve([] as Row[]),
    ])

    // 各季組裝：全部件數加總所有分區；行情件數、金額只算口徑內
    const byQ = new Map<string, LandQuarterRow>(quarters.map(q => [q, {
      q, label: quarterLabel(q), incomplete: isInc(q), nAll: 0, n: 0, sales: 0, zones: {},
    }]))
    for (const r of qRows) {
      const e = byQ.get(String(r.q))
      if (!e) continue
      e.nAll += num(r.n_all)
      e.n += num(r.n)
      e.sales += num(r.sales)
      const zc = String(r.zc) as MarketZone
      if ((MARKET_ZONES as readonly string[]).includes(zc) && num(r.n) > 0) {
        e.zones[zc] = { n: num(r.n), p25: numOrNull(r.p25), p50: numOrNull(r.p50), p75: numOrNull(r.p75), areaMed: numOrNull(r.area_med) }
      }
    }
    for (const e of byQ.values()) e.sales = Math.round(e.sales * 100) / 100

    const dMap = new Map<string, LandDistrictRow>()
    for (const r of dRows) {
      const zc = String(r.zc) as MarketZone
      if (!(MARKET_ZONES as readonly string[]).includes(zc)) continue
      const k = String(r.district)
      if (!dMap.has(k)) dMap.set(k, { district: k, zones: {} })
      dMap.get(k)!.zones[zc] = { n: num(r.n), p50: numOrNull(r.p50) }
    }

    const body: LandMarketResponse = {
      lastDate,
      backfillMonths: BACKFILL,
      latestComplete,
      district,
      quarters: quarters.map(q => byQ.get(q)!),
      districtTable: landWin ? {
        from: quarterLabel(landWin.first), to: quarterLabel(landWin.latest),
        rows: [...dMap.values()].sort((a, b) => (b.zones.res?.n ?? 0) - (a.zones.res?.n ?? 0)),
      } : null,
      presale: preWin ? {
        from: quarterLabel(preWin.first), to: quarterLabel(preWin.latest),
        rows: pRows.map((r): PresaleDistrictRow => ({ district: String(r.district), n: num(r.n), p50: numOrNull(r.p50) })),
      } : null,
    }
    return NextResponse.json(body)
  } catch (err) {
    console.error('[/api/land/market]', err)
    return NextResponse.json({ error: '資料查詢失敗' }, { status: 500 })
  }
}
