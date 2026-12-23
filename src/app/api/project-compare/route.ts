import { NextRequest, NextResponse } from 'next/server'
import { buildWhere } from '@/lib/filters'
import { fetchProjectStats } from '@/lib/queries/projectCompare'
import { fetchCancellationMeta, fetchCancellationStats } from '@/lib/queries/cancellations'
import { toCancelMeta } from '@/lib/cancellation'

/** 低於此筆數的中位數等同少數幾筆的算術結果，前端會標示為僅供參考 */
export const MIN_RELIABLE_TX = 10

export interface ProjectPoint {
  key: string
  name: string
  district: string
  buildingType: string
  roomsMode: number | null
  txCount: number
  txPresale: number
  reliable: boolean
  priceMedian: number
  priceP25: number | null
  priceP75: number | null
  areaMedian: number
  totalMedian: number
  firstTx: string
  lastTx: string
  /** 預售才有（成屋為 null）：解約戶數、2023-11 以後成交戶數、解約率（%）、是否更早就開賣 */
  cancelUnits: number | null
  soldUnits: number | null
  cancelRate: number | null
  cancelHasPre: boolean
}

/** 預售建案的解約欄位；2023-11 以後沒有成交（看不出解約）或不是預售就給 null */
function cancelFields(c: Record<string, unknown> | undefined) {
  const sold = Number(c?.sold_units ?? 0)
  if (!c || sold <= 0) return { cancelUnits: null, soldUnits: null, cancelRate: null, cancelHasPre: false }
  const units = Number(c.cancel_units ?? 0)
  return { cancelUnits: units, soldUnits: sold, cancelRate: Math.round(units / sold * 1000) / 10, cancelHasPre: !!c.has_pre }
}

export async function GET(req: NextRequest) {
  try {
    // skipDate=true：建案比較看的是完整銷售期，不套用預設的 110/1～115/12 區間
    const where = buildWhere(req.nextUrl.searchParams, '', true)
    // 解約統計不受篩選列影響（看各案完整的解約情形），以建案名稱對應
    const [rows, cstats, cmeta] = await Promise.all([
      fetchProjectStats(where), fetchCancellationStats(), fetchCancellationMeta(),
    ])
    const cancelByKey = new Map(cstats.map(c => [String(c.pkey), c]))

    const projects: ProjectPoint[] = rows
      .map(r => ({
        key:          String(r.key),
        name:         String(r.name),
        district:     String(r.district ?? ''),
        buildingType: String(r.building_type ?? ''),
        roomsMode:    r.rooms_mode != null ? Number(r.rooms_mode) : null,
        txCount:      Number(r.tx_count),
        txPresale:    Number(r.tx_presale ?? 0),
        reliable:     Number(r.tx_count) >= MIN_RELIABLE_TX,
        priceMedian:  Number(r.price_median),
        priceP25:     r.price_p25 != null ? Number(r.price_p25) : null,
        priceP75:     r.price_p75 != null ? Number(r.price_p75) : null,
        areaMedian:   Number(r.area_median),
        totalMedian:  Number(r.total_median),
        firstTx:      String(r.first_tx ?? ''),
        lastTx:       String(r.last_tx ?? ''),
        ...cancelFields(Number(r.tx_presale ?? 0) > 0 ? cancelByKey.get(String(r.key)) : undefined),
      }))
      // 面積或單價缺失者無法定位，直接排除而非畫在原點誤導
      .filter(p => p.areaMedian > 0 && p.priceMedian > 0)
      .sort((a, b) => b.txCount - a.txCount)

    const districts = [...new Set(projects.map(p => p.district).filter(Boolean))].sort()

    return NextResponse.json({ projects, districts, minReliableTx: MIN_RELIABLE_TX, cancelMeta: toCancelMeta(cmeta[0]) })
  } catch (err) {
    console.error('[/api/project-compare]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
