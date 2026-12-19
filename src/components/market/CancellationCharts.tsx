'use client'

// 由 MarketCancellations 透過 dynamic({ ssr: false }) 載入，可直接 import recharts
import { useId, type ReactNode } from 'react'
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceArea,
} from 'recharts'
import { useCssPx } from '@/hooks/useCssPx'
import { quarterLabel } from '@/lib/quarterly'

/** 依解約日的一季 */
export interface CancelQuarterPoint {
  q: string
  /** 簽約後 30 天內就解約（疑似換約） */
  quick: number | null
  /** 其他解約 */
  other: number | null
  /** 這一季整季落在官方空窗裡（沒有資料，不畫成 0） */
  noData: boolean
  /** 本季還沒結束 */
  partial: boolean
}

/** 依簽約季的一季 */
export interface SignQuarterPoint {
  q: string
  signed: number
  cancels: number
  rate: number | null
  /** 解約率明顯偏低（空窗或還沒到解約高峰） */
  understated: boolean
  /** 畫線用：可信的季畫實線、偏低的季畫虛線（交界那一季兩條都有值，線才接得起來） */
  rateSolid: number | null
  rateDash: number | null
}

const tooltipBox = {
  background: 'var(--surface-card)', border: '1px solid var(--border-card)', borderRadius: 8,
  fontSize: 'var(--text-2xs)', color: 'var(--text-default)', padding: '8px 10px', lineHeight: 1.6,
  boxShadow: 'var(--shadow-pop)',
} as const

const QUICK_COLOR = 'color-mix(in srgb, var(--negative) 40%, transparent)'

interface TipProps { active?: boolean; payload?: readonly unknown[] }
function rowOf<T>(p: TipProps): T | null {
  if (!p.active || !p.payload?.length) return null
  return ((p.payload[0] as { payload?: T }).payload) ?? null
}

function Card({ title, sub, children, foot, legend }: { title: string; sub?: ReactNode; children: ReactNode; foot?: ReactNode; legend?: ReactNode }) {
  return (
    <div className="mc-card">
      <div>
        <div style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-strong)' }}>{title}</div>
        {sub && <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', marginTop: 2 }}>{sub}</div>}
      </div>
      {legend}
      {children}
      {foot && <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', lineHeight: 1.6 }}>{foot}</div>}
    </div>
  )
}

function Key({ color, label, dashed, hatch }: { color: string; label: string; dashed?: boolean; hatch?: boolean }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {dashed
        ? <i style={{ width: 14, borderTop: `2px dashed ${color}` }} />
        : <i style={{ width: 9, height: 9, borderRadius: 2, background: hatch ? `repeating-linear-gradient(45deg, ${color} 0 2px, transparent 2px 5px)` : color }} />}
      {label}
    </span>
  )
}

export default function CancellationCharts({ byCancel, bySign, recentFrom, gapNoteText }: {
  byCancel: CancelQuarterPoint[]
  bySign: SignQuarterPoint[]
  /** 最近一段連續「明顯偏低」的簽約季從哪一季開始 */
  recentFrom: string | null
  gapNoteText: string | null
}) {
  const fs = useCssPx('--text-3xs', 10)
  const axis = { fontSize: fs, fill: 'var(--text-muted)', fontFamily: 'var(--font-sans)' }
  const hatchId = `mc-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  // 空窗：把整季沒資料的季連成一段灰底
  const gapQs = byCancel.filter(r => r.noData).map(r => r.q)
  const gapArea = gapQs.length ? { x1: gapQs[0], x2: gapQs[gapQs.length - 1] } : null
  const partialQ = byCancel.find(r => r.partial)?.q

  return (
    <div className="mc-grid">
      <Card
        title="每季解約件數（依解約日）"
        sub="哪一季發生的解約；淺色為簽約 30 天內就解約（多半是換約、換名，不一定是退戶）"
        legend={
          <div className="mc-legend">
            <Key color="var(--negative)" label="解約" />
            <Key color={QUICK_COLOR} label="30 天內解約" />
            {gapArea && <Key color="var(--text-faint)" label="官方無解約資料" hatch />}
          </div>
        }
        foot={<>
          {gapNoteText && <>⚠ {gapNoteText}</>}
          {partialQ && <>{gapNoteText ? ' ' : ''}{quarterLabel(partialQ)} 還沒結束。</>}
        </>}
      >
        <div style={{ height: 240 }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={byCancel} margin={{ top: 14, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="2.5" height="6" fill="var(--text-faint)" fillOpacity="0.3" />
                </pattern>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-card)" vertical={false} />
              <XAxis dataKey="q" tickFormatter={q => quarterLabel(String(q))} tick={axis} axisLine={false} tickLine={false} minTickGap={10} />
              <YAxis yAxisId="n" tick={axis} axisLine={false} tickLine={false} width={32} allowDecimals={false} />
              {gapArea && (
                <ReferenceArea yAxisId="n" x1={gapArea.x1} x2={gapArea.x2} fill={`url(#${hatchId})`} fillOpacity={1}
                  label={{ value: '無資料', position: 'insideTop', fill: 'var(--text-faint)', fontSize: fs }} />
              )}
              <Tooltip cursor={{ fill: 'var(--surface-hover)' }} content={(p: TipProps) => {
                const r = rowOf<CancelQuarterPoint>(p)
                if (!r) return null
                return (
                  <div style={tooltipBox}>
                    <b>{quarterLabel(r.q)}</b>{r.partial && '（進行中）'}
                    {r.noData
                      ? <div style={{ color: 'var(--text-faint)' }}>官方這段期間沒有任何解約紀錄</div>
                      : <>
                          <div>解約 <b>{(r.quick ?? 0) + (r.other ?? 0)}</b> 件</div>
                          <div style={{ color: 'var(--text-muted)' }}>其中 30 天內解約 {r.quick ?? 0} 件</div>
                        </>}
                  </div>
                )
              }} />
              <Bar yAxisId="n" dataKey="other" stackId="c" fill="var(--negative)" maxBarSize={28} isAnimationActive={false} />
              <Bar yAxisId="n" dataKey="quick" stackId="c" fill={QUICK_COLOR} radius={[3, 3, 0, 0]} maxBarSize={28} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </Card>

      <Card
        title="解約率（依簽約季）"
        sub="該季簽的預售合約，後來解約的比例（件數；灰色長條為該季簽約件數）"
        legend={
          <div className="mc-legend">
            <Key color="var(--negative)" label="解約率" />
            <Key color="var(--negative)" label="明顯偏低（還會再增加）" dashed />
            <Key color="color-mix(in srgb, var(--text-faint) 35%, transparent)" label="簽約件數" />
          </div>
        }
        foot={<>
          解約率是下限：官方舊季檔的解約紀錄大多停在 114/09，之後才發生的解約可能不會補揭露。
          {recentFrom && <> {quarterLabel(recentFrom)} 以後簽約的合約，約半年後的解約高峰落在官方空窗或還沒到，畫虛線。</>}
          112Q4 只含 11/11 以後簽約的合約，數字也偏低，同樣畫虛線。
        </>}
      >
        <div style={{ height: 240 }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={bySign} margin={{ top: 14, right: 0, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-card)" vertical={false} />
              <XAxis dataKey="q" tickFormatter={q => quarterLabel(String(q))} tick={axis} axisLine={false} tickLine={false} minTickGap={10} />
              <YAxis yAxisId="r" tick={axis} axisLine={false} tickLine={false} width={36} domain={[0, 'auto']} tickFormatter={v => `${v}%`} />
              <YAxis yAxisId="s" orientation="right" tick={axis} axisLine={false} tickLine={false} width={40}
                tickFormatter={v => Number(v).toLocaleString()} />
              <Tooltip cursor={{ fill: 'var(--surface-hover)' }} content={(p: TipProps) => {
                const r = rowOf<SignQuarterPoint>(p)
                if (!r) return null
                return (
                  <div style={tooltipBox}>
                    <b>{quarterLabel(r.q)} 簽約</b>
                    <div>解約率 <b style={{ color: 'var(--negative)' }}>{r.rate == null ? '—' : `${r.rate.toFixed(2)}%`}</b></div>
                    <div style={{ color: 'var(--text-muted)' }}>簽約 {r.signed.toLocaleString()} 件，後來解約 {r.cancels} 件</div>
                    {r.understated && <div style={{ color: 'var(--warning)' }}>明顯偏低，之後還會增加</div>}
                  </div>
                )
              }} />
              <Bar yAxisId="s" dataKey="signed" fill="var(--text-faint)" fillOpacity={0.22} maxBarSize={28} isAnimationActive={false} />
              <Line yAxisId="r" dataKey="rateSolid" stroke="var(--negative)" strokeWidth={2} dot={{ r: 3, fill: 'var(--negative)' }}
                connectNulls={false} isAnimationActive={false} />
              <Line yAxisId="r" dataKey="rateDash" stroke="var(--negative)" strokeWidth={2} strokeDasharray="5 4"
                dot={{ r: 3, fill: 'var(--surface-card)', stroke: 'var(--negative)' }} connectNulls={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </Card>

      <style>{`
        .mc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 480px), 1fr)); gap: 12px; }
        .mc-card { min-width: 0; display: flex; flex-direction: column; gap: 8px; padding: 12px 12px 10px;
          border-radius: var(--radius-lg); border: 1px solid var(--border-card); background: var(--surface-card); box-shadow: var(--shadow-card); }
        .mc-legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: var(--text-3xs); color: var(--text-muted); }
      `}</style>
    </div>
  )
}
