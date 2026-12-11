'use client'

// 由 LandMarket 透過 dynamic({ ssr: false }) 載入，可直接 import recharts
import { useId, useState } from 'react'
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceArea,
} from 'recharts'
import { useCssPx } from '@/hooks/useCssPx'
import { quarterLabel } from '@/lib/quarterly'
import { MARKET_ZONES, ZONE_META, type LandQuarterRow, type MarketZone } from '@/lib/land'
import { Card, Seg, fmtInt, fmtUnit } from './landUi'

/** 單季樣本低於這個值就不畫價格點（土地分區切細後很多季只有個位數） */
const MIN_DRAW_N = 10

const BUILD_ZONES: MarketZone[] = ['res', 'com', 'ind', 'nbld']
const FARM_ZONES: MarketZone[] = ['uagr', 'nagr']

const tooltipBox = {
  background: 'var(--surface-card)', border: '1px solid var(--border-card)', borderRadius: 8,
  fontSize: 'var(--text-2xs)', color: 'var(--text-default)', padding: '8px 10px', lineHeight: 1.6,
  boxShadow: 'var(--shadow-pop)',
} as const

function useChrome(rows: LandQuarterRow[]) {
  const axisFontSize = useCssPx('--text-3xs', 10)
  const axisStyle = { fontSize: axisFontSize, fill: 'var(--text-muted)', fontFamily: 'var(--font-sans)' }
  const hatchId = `ld-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const inc = rows.filter(r => r.incomplete)
  const incRange = inc.length ? { x1: inc[0].q, x2: inc[inc.length - 1].q } : null
  const defs = (
    <defs>
      <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="2.5" height="6" fill="var(--text-faint)" fillOpacity="0.28" />
      </pattern>
    </defs>
  )
  // Recharts 會攤平讀子元件，這些元素要直接放在 chart 底下
  const chrome = (yAxisId: string) => [
    <CartesianGrid key="grid" strokeDasharray="3 3" stroke="var(--border-card)" vertical={false} />,
    <XAxis key="x" dataKey="q" tickFormatter={q => quarterLabel(String(q))} tick={axisStyle}
      axisLine={false} tickLine={false} minTickGap={14} interval="preserveStartEnd" />,
    incRange && (
      <ReferenceArea key="inc" yAxisId={yAxisId} x1={incRange.x1} x2={incRange.x2} fill={`url(#${hatchId})`} fillOpacity={1}
        label={{ value: '申報中', position: 'insideTop', fill: 'var(--text-faint)', fontSize: axisFontSize }} />
    ),
  ]
  return { axisStyle, defs, chrome }
}

function Legend({ zones }: { zones: MarketZone[] }) {
  return (
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>
      {zones.map(z => (
        <span key={z}><i style={{ display: 'inline-block', width: 14, height: 0, marginRight: 4, verticalAlign: 'middle', borderTop: `2px solid ${ZONE_META[z].color}` }} />{ZONE_META[z].label}</span>
      ))}
    </div>
  )
}

/** 各分區中位地坪單價（季） */
function PriceChart({ rows }: { rows: LandQuarterRow[] }) {
  const [mode, setMode] = useState<'build' | 'farm'>('build')
  const zones = mode === 'build' ? BUILD_ZONES : FARM_ZONES
  const { axisStyle, defs, chrome } = useChrome(rows)
  const data = rows.map(r => {
    const o: Record<string, unknown> = { q: r.q, _row: r }
    for (const z of zones) {
      const s = r.zones[z]
      o[z] = s && s.n >= MIN_DRAW_N ? s.p50 : null
    }
    return o
  })

  return (
    <Card
      title="中位地坪單價"
      sub={`萬/坪・行情交易・單季少於 ${MIN_DRAW_N} 筆不畫`}
      right={<Seg label="分區類別" value={mode} onChange={setMode} options={[{ id: 'build', label: '建地' }, { id: 'farm', label: '農地' }]} />}
      foot="建地與農地單價差兩個數量級，分開畫。都市住宅區混了重劃區與舊市區，看單一行政區比較準（上方可切行政區）。"
    >
      <Legend zones={zones} />
      <div style={{ height: 260 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
            {defs}
            {chrome('p')}
            <YAxis yAxisId="p" tick={axisStyle} axisLine={false} tickLine={false} width={44}
              tickFormatter={v => (Number(v) >= 10 ? String(Math.round(Number(v))) : Number(v).toFixed(1))} />
            <Tooltip cursor={{ stroke: 'var(--border-strong, var(--text-faint))' }} content={(props) => {
              const row = props.active && props.payload?.length ? ((props.payload[0] as { payload?: { _row?: LandQuarterRow } }).payload?._row) : null
              if (!row) return null
              return (
                <div style={tooltipBox}>
                  <div style={{ fontWeight: 600 }}>{row.label}{row.incomplete && '（申報中）'}</div>
                  {zones.map(z => {
                    const s = row.zones[z]
                    return (
                      <div key={z} style={{ color: s ? 'inherit' : 'var(--text-faint)' }}>
                        <span style={{ color: ZONE_META[z].color }}>●</span> {ZONE_META[z].short}：
                        {s ? <>{fmtUnit(s.p50)}（{fmtUnit(s.p25)}–{fmtUnit(s.p75)}）n={s.n}</> : '—'}
                      </div>
                    )
                  })}
                </div>
              )
            }} />
            {zones.map(z => (
              <Line key={z} yAxisId="p" type="monotone" dataKey={z} stroke={ZONE_META[z].color} strokeWidth={2}
                dot={{ r: 2 }} activeDot={{ r: 4 }} connectNulls={false} isAnimationActive={false} />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

/** 行情交易件數（依分區堆疊）＋全部土地件數 */
function VolumeChart({ rows }: { rows: LandQuarterRow[] }) {
  const { axisStyle, defs, chrome } = useChrome(rows)
  const data = rows.map(r => {
    const o: Record<string, unknown> = { q: r.q, nAll: r.nAll, _row: r }
    for (const z of MARKET_ZONES) o[z] = r.zones[z]?.n ?? 0
    return o
  })
  return (
    <Card
      title="成交件數"
      sub="長條＝行情交易（依分區）・折線＝全部土地交易（含持分、道路、協議價購等）"
      foot="行情交易約只占全部土地交易的 3–4 成，差額大多是持分移轉、道路用地與政府協議價購。"
    >
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>
        {MARKET_ZONES.map(z => (
          <span key={z}><i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: ZONE_META[z].color, marginRight: 4, verticalAlign: -1 }} />{ZONE_META[z].short}</span>
        ))}
        <span><i style={{ display: 'inline-block', width: 14, height: 0, marginRight: 4, verticalAlign: 'middle', borderTop: '2px dashed var(--text-muted)' }} />全部土地</span>
      </div>
      <div style={{ height: 260 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
            {defs}
            {chrome('n')}
            <YAxis yAxisId="n" tick={axisStyle} axisLine={false} tickLine={false} width={44} tickFormatter={v => fmtInt(Number(v))} />
            <Tooltip cursor={{ fill: 'var(--surface-hover)' }} content={(props) => {
              const row = props.active && props.payload?.length ? ((props.payload[0] as { payload?: { _row?: LandQuarterRow } }).payload?._row) : null
              if (!row) return null
              return (
                <div style={tooltipBox}>
                  <div style={{ fontWeight: 600 }}>{row.label}{row.incomplete && '（申報中）'}</div>
                  <div>全部土地 {fmtInt(row.nAll)} 件・行情交易 {fmtInt(row.n)} 件</div>
                  {MARKET_ZONES.filter(z => row.zones[z]).map(z => (
                    <div key={z}><span style={{ color: ZONE_META[z].color }}>■</span> {ZONE_META[z].short} {fmtInt(row.zones[z]!.n)}</div>
                  ))}
                </div>
              )
            }} />
            {MARKET_ZONES.map(z => (
              <Bar key={z} yAxisId="n" dataKey={z} stackId="n" fill={ZONE_META[z].color} fillOpacity={0.85} isAnimationActive={false} />
            ))}
            <Line yAxisId="n" type="monotone" dataKey="nAll" stroke="var(--text-muted)" strokeDasharray="4 3" strokeWidth={1.5} dot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

export default function LandCharts({ rows }: { rows: LandQuarterRow[] }) {
  return (
    <div className="ld-grid">
      <PriceChart rows={rows} />
      <VolumeChart rows={rows} />
    </div>
  )
}
