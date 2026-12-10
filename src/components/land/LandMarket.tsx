'use client'

import dynamic from 'next/dynamic'
import { quarterLabel, quarterMonths, shiftQuarter } from '@/lib/quarterly'
import { MARKET_ZONES, ZONE_META, type LandMarketResponse } from '@/lib/land'
import { Card, NBadge, Select, YoyChip, ZoneDot, DISTRICT_OPTIONS, fmtInt, fmtUnit, yoy } from './landUi'

const LandCharts = dynamic(() => import('./LandCharts'), {
  ssr: false,
  loading: () => <div className="ld-skeleton" style={{ height: 330 }} />,
})

/**
 * 土地行情：最近完整季 KPI、各分區季走勢、各區 × 分區中位地坪單價
 */
export default function LandMarket({ data, district, onDistrict }: {
  data: LandMarketResponse | null; district: string; onDistrict: (d: string) => void
}) {
  if (!data) return <div role="status" aria-label="載入中" className="ld-skeleton" style={{ height: 420 }} />

  const cur = data.quarters.find(r => r.q === data.latestComplete)
  const prev = cur ? data.quarters.find(r => r.q === shiftQuarter(cur.q, -4)) : undefined
  const incomplete = data.quarters.filter(r => r.incomplete).map(r => quarterLabel(r.q))
  const scopeLabel = district || '全市'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="ld-filters">
        <Select label="行政區" value={district} onChange={onDistrict} options={DISTRICT_OPTIONS} allLabel="全市" />
        <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
          土地資料更新至 {data.lastDate ? data.lastDate.split('-').map((v, i) => (i === 0 ? Number(v) - 1911 : Number(v))).join('/') : '—'}
          {incomplete.length > 0 && `；${incomplete.join('、')} 仍在申報，KPI 取最近完整季`}
        </span>
      </div>

      {cur && (
        <div className="ld-card" style={{ position: 'relative', overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--text-base)', fontWeight: 'var(--weight-bold)', color: 'var(--text-strong)' }}>
              {scopeLabel}土地
              <span style={{ marginLeft: 8, fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-medium)', color: 'var(--text-muted)' }}>
                {quarterLabel(cur.q)}（{quarterMonths(cur.q)}）
              </span>
            </span>
            <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>年增率對比 {prev ? quarterLabel(prev.q) : '—'}</span>
          </div>

          <div className="ld-kpi-top">
            <Metric label="行情交易" value={fmtInt(cur.n)} unit="件" y={yoy(cur.n, prev?.n)} />
            <Metric label="行情交易金額" value={cur.sales.toFixed(cur.sales >= 100 ? 0 : 1)} unit="億" y={yoy(cur.sales, prev?.sales)} />
            <Metric label="全部土地交易" value={fmtInt(cur.nAll)} unit="件" y={yoy(cur.nAll, prev?.nAll)} />
          </div>

          <div className="ld-zone-grid">
            {MARKET_ZONES.map(z => {
              const s = cur.zones[z]
              const p = prev?.zones[z]
              return (
                <div key={z} className="ld-zone">
                  <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}><ZoneDot zone={z} />{ZONE_META[z].label}</span>
                  <span style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
                    <span className="ld-big">{fmtUnit(s?.p50)}</span>
                    <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>萬/坪</span>
                  </span>
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <YoyChip v={yoy(s?.p50, p?.p50)} />
                    <NBadge n={s?.n ?? 0} />
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <LandCharts rows={data.quarters} />

      {data.districtTable && (
        <Card
          title="各區行情"
          sub={`${data.districtTable.from}–${data.districtTable.to}（最近 4 個完整季）・中位地坪單價 萬/坪・括號為筆數・點行政區切換上方圖表`}
          foot="少於 5 筆的格子不顯示中位數。"
        >
          <div className="ld-scroll">
            <table className="ld-table">
              <thead>
                <tr>
                  <th className="l">行政區</th>
                  {MARKET_ZONES.map(z => <th key={z}><ZoneDot zone={z} />{ZONE_META[z].short}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.districtTable.rows.map(r => (
                  <tr key={r.district} style={district === r.district ? { background: 'var(--accent-wash)' } : undefined}>
                    <td className="l">
                      <button type="button" className="ld-link" onClick={() => onDistrict(district === r.district ? '' : r.district)}>{r.district}</button>
                    </td>
                    {MARKET_ZONES.map(z => {
                      const s = r.zones[z]
                      if (!s) return <td key={z} className="num" style={{ color: 'var(--text-faint)' }}>—</td>
                      return (
                        <td key={z} className="num">
                          {s.n >= 5 ? fmtUnit(s.p50) : <span style={{ color: 'var(--text-faint)' }}>·</span>}
                          <span style={{ marginLeft: 3, fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>({s.n})</span>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  )
}

function Metric({ label, value, unit, y }: { label: string; value: string; unit: string; y: number | null }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>{label}</span>
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
        <span className="ld-big">{value}</span>
        <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-faint)' }}>{unit}</span>
      </span>
      <YoyChip v={y} />
    </div>
  )
}
