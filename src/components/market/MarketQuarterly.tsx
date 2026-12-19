'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'
import { quarterLabel, quarterMonths, shiftQuarter, type QuarterlyResponse, type QuarterRow, type PriceStat } from '@/lib/quarterly'

const QuarterlyCharts = dynamic(() => import('./QuarterlyCharts'), {
  ssr: false,
  loading: () => <div style={{ height: 520, borderRadius: 'var(--radius-lg)', background: 'var(--surface-card)', opacity: 0.5 }} />,
})

/** 與 QuarterlyCharts 同步（那邊是 dynamic 載入，這裡不 import 它以免把 recharts 拉進主 bundle） */
const SEG_COLOR = { ex: 'var(--series-6)', pre: 'var(--series-3)' } as const
const SMALL_N = 30

const fmtInt = (v: number) => Math.round(v).toLocaleString()

/** 年增率（%），任一邊缺值或為 0 時回 null */
function yoy(cur: number | null | undefined, prev: number | null | undefined): number | null {
  if (cur == null || prev == null || prev === 0) return null
  return Math.round((cur / prev - 1) * 1000) / 10
}

function YoyChip({ v }: { v: number | null }) {
  if (v == null) return <span className="mq-yoy" style={{ color: 'var(--text-faint)' }}>年增 —</span>
  const color = v > 0 ? 'var(--positive)' : v < 0 ? 'var(--negative)' : 'var(--text-muted)'
  return <span className="mq-yoy" style={{ color }}>年增 {v > 0 ? '▲' : v < 0 ? '▼' : ''}{Math.abs(v).toFixed(1)}%</span>
}

interface MetricProps {
  label: string
  value: string
  unit: string
  yoy: number | null
  n?: number
  color: string
}

function Metric({ label, value, unit, yoy: y, n, color }: MetricProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>{label}</span>
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 4, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color, lineHeight: 1.1 }}>{value}</span>
        <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-faint)' }}>{unit}</span>
      </span>
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <YoyChip v={y} />
        {n != null && (
          <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>
            n={fmtInt(n)}{n < SMALL_N && <span style={{ color: 'var(--warning)' }}>・樣本少</span>}
          </span>
        )}
      </span>
    </div>
  )
}

/** 成屋或預售的 KPI 卡：最近完整季 vs 去年同季 */
function KpiCard({ seg, cur, prev }: { seg: 'ex' | 'pre'; cur: QuarterRow; prev: QuarterRow | undefined }) {
  const c = cur[seg], p = prev?.[seg]
  const color = SEG_COLOR[seg]
  const condo: PriceStat | undefined = c.price.condo
  const house: PriceStat | undefined = c.price.house
  return (
    <div className="mq-kpi">
      <span style={{ position: 'absolute', left: 0, top: 10, bottom: 10, width: 3, borderRadius: '0 3px 3px 0', background: color }} />
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 'var(--text-base)', fontWeight: 'var(--weight-bold)', color: 'var(--text-strong)' }}>
          {seg === 'ex' ? '成屋' : '預售'}
          <span style={{ marginLeft: 8, fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-medium)', color: 'var(--text-muted)' }}>
            {quarterLabel(cur.q)}（{quarterMonths(cur.q)}）
          </span>
        </span>
        <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>年增率對比 {prev ? quarterLabel(prev.q) : '—'}</span>
      </div>
      <div className="mq-kpi-grid">
        <Metric label="成交件數" value={fmtInt(c.n)} unit="件" yoy={yoy(c.n, p?.n)} color={color} />
        <Metric label="成交金額" value={c.sales.toFixed(c.sales >= 100 ? 0 : 1)} unit="億" yoy={yoy(c.sales, p?.sales)} color={color} />
        <Metric label="中位單價（大樓＋華廈）" value={condo ? String(condo.up50) : '—'} unit="萬/坪"
          yoy={yoy(condo?.up50, p?.price.condo?.up50)} n={condo?.n ?? 0} color={color} />
        <Metric label="透天中位總價" value={house ? fmtInt(house.tp50) : '—'} unit="萬"
          yoy={yoy(house?.tp50, p?.price.house?.tp50)} n={house?.n ?? 0} color={color} />
      </div>
    </div>
  )
}

/**
 * 市場頁「總覽」：全市住宅、季粒度，一頁看完成屋＋預售。
 * 不吃篩選列（篩選列的期間、行政區給「概況」以下的段落用）。
 */
export default function MarketQuarterly() {
  const [data, setData] = useState<QuarterlyResponse | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    fetch('/api/market-quarterly')
      .then(r => r.json())
      .then(j => { if (!alive) return; if (j.error) setFailed(true); else setData(j) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [])

  if (failed) return <div style={{ padding: 24, color: 'var(--text-faint)' }}>資料載入失敗，請稍後再試</div>
  if (!data) return <div role="status" aria-label="載入中" style={{ height: 180, borderRadius: 'var(--radius-lg)', background: 'var(--surface-card)', opacity: 0.5 }} />

  const cur = data.quarters.find(r => r.q === data.latestComplete)
  const prev = cur ? data.quarters.find(r => r.q === shiftQuarter(cur.q, -4)) : undefined
  const incomplete = data.quarters.filter(r => r.incomplete).map(r => quarterLabel(r.q))
  const [ly, lm, ld] = (data.lastDate ?? '').split('-').map(Number)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {cur && (
        <div className="mq-kpis">
          <KpiCard seg="ex" cur={cur} prev={prev} />
          <KpiCard seg="pre" cur={cur} prev={prev} />
        </div>
      )}

      <p style={{ margin: 0, fontSize: 'var(--text-2xs)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
        資料更新至 {ly ? `${ly - 1911}/${lm}/${ld}` : '—'}。
        {incomplete.length > 0 && <>{incomplete.join('、')} 仍在申報（成屋過戶後才申報，最近 {data.backfillMonths} 個月的件數偏低），圖上畫虛線／淡色，KPI 取最近一個完整季。</>}
      </p>

      <QuarterlyCharts data={data} />

      <details className="mq-notes">
        <summary>統計口徑</summary>
        <ul>
          <li>全市住宅：主要用途限住家用、住商用（預售含「見其他登記事項」），排除商業、辦公、工業、農業等用途：南科廠房常被標成透天或華廈，單筆上百億，不排除會把金額灌爆。</li>
          <li>排除備註含「特殊關係」的交易。</li>
          <li>成屋排除預售交屋過戶的重複申報（備註「預售屋、或土地及建物分件登記」，以及交易年早於完工年的件）：這些件沿用當年簽約日、價格是舊約，會跟預售那筆重複計算。</li>
          <li>從 110Q3 起算：2021/7 實價登錄 2.0 上路後預售才全面申報，之前的預售件數不完整。</li>
          <li>單價＝每坪（萬），中位數與 P25／P75 用 percentile_cont。透天厝單價含土地，不跟大樓、華廈混算，改看中位總價。</li>
          <li>預售為簽約當下的價格與件數，不含已解約的件（解約件另外存放，見本頁「預售解約」段落）。官方 114/09～115/04 之間沒有揭露任何解約，這段期間若有解約、可能仍算在預售件數裡。</li>
        </ul>
      </details>

      <style>{`
        .mq-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr)); gap: 12px; }
        .mq-kpi { position: relative; overflow: hidden; display: flex; flex-direction: column; gap: 10px; padding: 12px 14px;
          border-radius: var(--radius-lg); border: 1px solid var(--border-card); background: var(--surface-card); box-shadow: var(--shadow-card); }
        .mq-kpi-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
        .mq-yoy { font-size: var(--text-3xs); font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
        .mq-notes { font-size: var(--text-2xs); color: var(--text-muted); }
        .mq-notes summary { cursor: pointer; color: var(--text-default); font-weight: var(--weight-semibold); }
        .mq-notes ul { margin: 6px 0 0; padding-left: 18px; line-height: 1.7; }
      `}</style>
    </div>
  )
}
