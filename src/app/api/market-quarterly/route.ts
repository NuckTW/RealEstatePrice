import { NextResponse } from 'next/server'
import { fetchMeta } from '@/lib/queries/kpi'
import {
  fetchQuarterlyByType, fetchQuarterlyPrice, fetchQuarterlyGap, fetchDistrictGap,
  QUARTERLY_START, GAP_MIN_CELL_N,
} from '@/lib/queries/marketQuarterly'
import { backfillMonths, isIncompletePeriod } from '@/lib/backfill'
import {
  quarterOf, quarterLabel, quarterRange, quarterStartDate, shiftQuarter,
  type QuarterRow, type SegQuarter, type TypeGroup, type PriceGroup, type GapStat,
  type DistrictGapRow, type QuarterlyResponse,
} from '@/lib/quarterly'

type Row = Record<string, unknown>

/**
 * 季資料視為「申報中」的月數。比月圖用的 BACKFILL_MONTHS（2）多一個月：
 * 成屋是過戶後 30 日內申報，交易日卻記簽約日，簽約到過戶常隔 1–2 個月。
 * 2026-12 實測（資料最新到 11 月）：9 月成屋只有 583 筆，7、8 月是 905、816 筆，明顯還沒登完。
 */
const QUARTER_BACKFILL_MONTHS = 3

const TYPE_GROUPS: TypeGroup[] = ['tower', 'mid', 'house', 'apt', 'other']
const PRICE_GROUPS: PriceGroup[] = ['condo', 'house', 'apt']

function emptySeg(): SegQuarter {
  return { n: 0, sales: 0, types: { tower: 0, mid: 0, house: 0, apt: 0, other: 0 }, price: {} }
}

const num = (v: unknown) => (v == null ? 0 : Number(v) || 0)

function gapStat(r: Row | undefined, k: 'new' | 'all'): GapStat {
  return {
    pct: r?.[`gap_${k}`] != null ? Number(r[`gap_${k}`]) : null,
    preN: num(r?.[`${k}_pre_n`]),
    exN: num(r?.[`${k}_ex_n`]),
    cells: num(r?.[`${k}_cells`]),
  }
}

export async function GET() {
  try {
    const meta = await fetchMeta()
    const lastDate = meta[0]?.last_date ? String(meta[0].last_date) : null
    if (!lastDate) return NextResponse.json({ error: '查無資料' }, { status: 500 })

    // 申報中的季：包含資料最新 3 個月任一個月的季
    const months = backfillMonths(lastDate, QUARTER_BACKFILL_MONTHS)
    const allQuarters = quarterRange(quarterOf(QUARTERLY_START), quarterOf(lastDate))
    const isIncomplete = (q: string) => isIncompletePeriod(q, months)
    const latestComplete = [...allQuarters].reverse().find(q => !isIncomplete(q)) ?? null

    // 行政區價差：最近 4 個完整季合併（單季的行政區樣本太薄）
    const gapTo = latestComplete
    const gapFrom = latestComplete ? shiftQuarter(latestComplete, -3) : null

    const [typeRows, priceRows, gapRows, districtRows] = await Promise.all([
      fetchQuarterlyByType(),
      fetchQuarterlyPrice(),
      fetchQuarterlyGap(),
      gapFrom && gapTo
        ? fetchDistrictGap(quarterStartDate(gapFrom), quarterStartDate(shiftQuarter(gapTo, 1)))
        : Promise.resolve([] as Row[]),
    ])

    // 依季別組裝
    const byQ = new Map<string, { ex: SegQuarter; pre: SegQuarter }>(
      allQuarters.map(q => [q, { ex: emptySeg(), pre: emptySeg() }]),
    )
    for (const r of typeRows) {
      const e = byQ.get(String(r.q))
      if (!e) continue
      const seg = r.is_presale ? e.pre : e.ex
      const tg = String(r.tg) as TypeGroup
      if (!TYPE_GROUPS.includes(tg)) continue
      seg.types[tg] += num(r.n)
      seg.n += num(r.n)
      seg.sales += num(r.sales)
    }
    for (const r of priceRows) {
      const e = byQ.get(String(r.q))
      if (!e) continue
      const pg = String(r.pg) as PriceGroup
      if (!PRICE_GROUPS.includes(pg)) continue
      ;(r.is_presale ? e.pre : e.ex).price[pg] = {
        n: num(r.n),
        up25: num(r.up25), up50: num(r.up50), up75: num(r.up75),
        tp25: num(r.tp25), tp50: num(r.tp50), tp75: num(r.tp75),
      }
    }
    const gapByQ = new Map(gapRows.map(r => [String(r.q), r]))

    const quarters: QuarterRow[] = allQuarters.map(q => {
      const e = byQ.get(q)!
      e.ex.sales = Math.round(e.ex.sales * 100) / 100
      e.pre.sales = Math.round(e.pre.sales * 100) / 100
      const g = gapByQ.get(q)
      return {
        q, label: quarterLabel(q), incomplete: isIncomplete(q),
        ex: e.ex, pre: e.pre,
        gapNew: gapStat(g, 'new'), gapAll: gapStat(g, 'all'),
      }
    })

    const districtGap = gapFrom && gapTo
      ? {
          from: quarterLabel(gapFrom),
          to: quarterLabel(gapTo),
          rows: districtRows.map((r): DistrictGapRow => ({
            district: String(r.district),
            preTotal: num(r.pre_total),
            gapNew: gapStat(r, 'new'),
            gapAll: gapStat(r, 'all'),
          })),
        }
      : null

    const body: QuarterlyResponse = {
      lastDate,
      backfillMonths: QUARTER_BACKFILL_MONTHS,
      latestComplete,
      minCellN: GAP_MIN_CELL_N,
      quarters,
      districtGap,
    }
    return NextResponse.json(body)
  } catch (err) {
    console.error('[/api/market-quarterly]', err)
    return NextResponse.json({ error: '資料查詢失敗' }, { status: 500 })
  }
}
