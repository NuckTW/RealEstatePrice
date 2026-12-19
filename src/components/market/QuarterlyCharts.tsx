'use client'

// 由 MarketQuarterly 透過 dynamic({ ssr: false }) 載入，可直接 import recharts
import { useId, useState, type ReactNode } from 'react'
import {
  ResponsiveContainer, ComposedChart, Bar, Line, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ReferenceArea, ReferenceLine,
} from 'recharts'
import { useCssPx } from '@/hooks/useCssPx'
import { quarterLabel, type QuarterRow, type QuarterlyResponse, type TypeGroup, type GapStat } from '@/lib/quarterly'

// ── 共用設定 ────────────────────────────────────────────────

/** 成屋／預售配色（與建案明細面板一致：預售藍、成屋青綠） */
export const SEG_COLOR = { ex: 'var(--series-6)', pre: 'var(--series-3)' } as const

/** 樣本數低於這個值就在圖上標「樣本少」 */
export const SMALL_N = 30
/** 價格走勢：單季樣本低於這個值就不畫 */
const MIN_DRAW_N = 10

/**
 * 政策事件：季圖的 X 軸是季別，同一季的事件併成一條線、用圈號標示，完整說明放圖下方。
 * （直接把文字畫在線上，手機寬度會疊在一起）
 */
export const POLICY_EVENTS = [
  { mark: '①', q: '2023Q3', items: ['2023/07 平均地權條例修正施行（禁止預售屋換約轉售）'] },
  { mark: '②', q: '2024Q3', items: ['2024/07 囤房稅 2.0 上路', '2024/09 央行第七波選擇性信用管制'] },
] as const

const TYPE_META: { key: TypeGroup; label: string; color: string }[] = [
  { key: 'tower', label: '住宅大樓', color: 'var(--series-1)' },
  { key: 'mid',   label: '華廈',     color: 'var(--series-8)' },
  { key: 'house', label: '透天厝',   color: 'var(--series-2)' },
  { key: 'apt',   label: '公寓',     color: 'var(--series-7)' },
  { key: 'other', label: '其他',     color: 'var(--text-faint)' },
]

const tooltipBox = {
  background: 'var(--surface-card)', border: '1px solid var(--border-card)', borderRadius: 8,
  fontSize: 'var(--text-2xs)', color: 'var(--text-default)', padding: '8px 10px', lineHeight: 1.6,
  boxShadow: 'var(--shadow-pop)',
} as const

const fmtInt = (v: number) => Math.round(v).toLocaleString()
const fmtPct = (v: number | null) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`)

interface TooltipPayloadItem { payload?: Record<string, unknown> }
type TooltipRender = (props: { active?: boolean; payload?: readonly unknown[]; label?: string | number }) => ReactNode

/** 把 Recharts tooltip props 轉成「這一季的原始資料列」 */
function rowFromTooltip(props: { active?: boolean; payload?: readonly unknown[] }): Record<string, unknown> | null {
  if (!props.active || !props.payload?.length) return null
  return ((props.payload[0] as TooltipPayloadItem).payload) ?? null
}

/** 共用：X 軸、格線、申報中斜線區、政策事件線 */
function useChartChrome(rows: QuarterRow[]) {
  const axisFontSize = useCssPx('--text-3xs', 10)
  const axisStyle = { fontSize: axisFontSize, fill: 'var(--text-muted)', fontFamily: 'var(--font-sans)' }
  const hatchId = `mq-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  const inc = rows.filter(r => r.incomplete)
  const incRange = inc.length ? { x1: inc[0].q, x2: inc[inc.length - 1].q } : null

  const defs = (
    <defs>
      <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="2.5" height="6" fill="var(--text-faint)" fillOpacity="0.28" />
      </pattern>
    </defs>
  )

  // Recharts 會把子元件攤平讀取，這些元素要直接放在 chart 底下，不能包成自訂元件
  // ReferenceArea 不設 ifOverflow="extendDomain"：沒給 y1/y2 時它會把 Y 軸撐到 0，價格圖就被壓扁
  const chrome = (yAxisId: string, withEvents = true) => [
    <CartesianGrid key="grid" strokeDasharray="3 3" stroke="var(--border-card)" vertical={false} />,
    <XAxis key="x" dataKey="q" tickFormatter={q => quarterLabel(String(q))} tick={axisStyle}
      axisLine={false} tickLine={false} minTickGap={14} interval="preserveStartEnd" />,
    incRange && (
      <ReferenceArea key="inc" yAxisId={yAxisId} x1={incRange.x1} x2={incRange.x2}
        fill={`url(#${hatchId})`} fillOpacity={1}
        label={{ value: '申報中', position: 'insideTop', fill: 'var(--text-faint)', fontSize: axisFontSize }} />
    ),
    ...POLICY_EVENTS.filter(e => withEvents && rows.some(r => r.q === e.q)).map(e => (
      <ReferenceLine key={e.q} yAxisId={yAxisId} x={e.q} stroke="var(--text-faint)" strokeDasharray="2 3"
        label={{ value: e.mark, position: 'insideTopLeft', fill: 'var(--text-muted)', fontSize: axisFontSize + 1 }} />
    )),
  ]

  return { axisStyle, axisFontSize, defs, chrome }
}

/** 圖卡外框 */
function Card({ title, sub, right, children, foot }: {
  title: string; sub?: ReactNode; right?: ReactNode; children: ReactNode; foot?: ReactNode
}) {
  return (
    <div className="mq-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-strong)' }}>{title}</div>
          {sub && <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', marginTop: 2 }}>{sub}</div>}
        </div>
        {right}
      </div>
      {children}
      {foot && <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', lineHeight: 1.6 }}>{foot}</div>}
    </div>
  )
}

/** 小型切換鈕群 */
function Seg<T extends string>({ value, options, onChange, label }: {
  value: T; options: readonly { id: T; label: string }[]; onChange: (v: T) => void; label: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className="mq-seg">
      {options.map(o => (
        <button key={o.id} role="radio" aria-checked={value === o.id} data-on={value === o.id || undefined} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Swatch({ color, dashed, box }: { color: string; dashed?: boolean; box?: boolean }) {
  if (box) return <i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: color, marginRight: 4, verticalAlign: -1 }} />
  return (
    <i style={{
      display: 'inline-block', width: 14, height: 0, marginRight: 4, verticalAlign: 'middle',
      borderTop: `2px ${dashed ? 'dashed' : 'solid'} ${color}`,
    }} />
  )
}

function Legend({ items }: { items: { label: string; color: string; dashed?: boolean; box?: boolean }[] }) {
  return (
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>
      {items.map(it => <span key={it.label}><Swatch color={it.color} dashed={it.dashed} box={it.box} />{it.label}</span>)}
    </div>
  )
}

/** 政策事件圖說 */
function EventNote() {
  return (
    <span>
      {POLICY_EVENTS.map(e => <span key={e.q} style={{ marginRight: 10 }}>{e.mark} {e.items.join('；')}</span>)}
    </span>
  )
}

/**
 * 把一條序列拆成「完整季」與「申報中尾段」兩條：
 * 尾段從最後一個完整季接起，畫成虛線，避免把還沒登完的數字跟前面連成實線。
 */
function splitTail(rows: QuarterRow[], get: (r: QuarterRow) => number | null): { main: (number | null)[]; tail: (number | null)[] } {
  const lastComplete = rows.findLastIndex(r => !r.incomplete)
  return {
    main: rows.map(r => (r.incomplete ? null : get(r))),
    tail: rows.map((r, i) => (r.incomplete || i === lastComplete ? get(r) : null)),
  }
}

// ── 1. 中位單價季走勢 ────────────────────────────────────────

type PriceMode = 'condo' | 'house' | 'apt'
const PRICE_MODES = [
  { id: 'condo', label: '大樓＋華廈' },
  { id: 'house', label: '透天厝（總價）' },
  { id: 'apt',   label: '公寓' },
] as const

export function PriceTrendChart({ rows }: { rows: QuarterRow[] }) {
  const [mode, setMode] = useState<PriceMode>('condo')
  const { axisStyle, defs, chrome } = useChartChrome(rows)
  const isTotal = mode === 'house'
  const unit = isTotal ? '萬' : '萬/坪'

  // 不到 MIN_DRAW_N 筆的季不畫（例如預售公寓每季只有零星幾筆），tooltip 也不列
  const pick = (r: QuarterRow, seg: 'ex' | 'pre') => {
    const s = r[seg].price[mode]
    return s && s.n >= MIN_DRAW_N ? s : undefined
  }
  const mid = (r: QuarterRow, seg: 'ex' | 'pre') => {
    const s = pick(r, seg)
    return s ? (isTotal ? s.tp50 : s.up50) : null
  }
  const ex = splitTail(rows, r => mid(r, 'ex'))
  const pre = splitTail(rows, r => mid(r, 'pre'))
  const data = rows.map((r, i) => {
    const e = pick(r, 'ex'), p = pick(r, 'pre')
    return {
      q: r.q, row: r,
      ex: ex.main[i], exT: ex.tail[i],
      pre: pre.main[i], preT: pre.tail[i],
      exBand: e ? (isTotal ? [e.tp25, e.tp75] : [e.up25, e.up75]) : null,
      preBand: p ? (isTotal ? [p.tp25, p.tp75] : [p.up25, p.up75]) : null,
    }
  })
  const hasPre = rows.some(r => pick(r, 'pre'))

  // Y 軸上下界自己算：range Area 會讓 Recharts 把 0 算進值域，線就被壓在上半部
  // 刻度也自己給：固定值域時 Recharts 會切出 10／25／40／60 這種不整齊的刻度
  const bandVals = data.flatMap(d => [...(d.exBand ?? []), ...(d.preBand ?? [])]).filter(v => v > 0)
  let yDomain: [number, number] | ['auto', 'auto'] = ['auto', 'auto']
  let yTicks: number[] | undefined
  if (bandVals.length) {
    const lo = Math.min(...bandVals), hi = Math.max(...bandVals)
    const steps = isTotal ? [100, 200, 250, 500, 1000] : [2, 5, 10, 20]
    const step = steps.find(s => (Math.ceil(hi / s) - Math.floor(lo / s)) <= 6) ?? steps[steps.length - 1]
    yDomain = [Math.max(0, Math.floor(lo / step) * step), Math.ceil(hi / step) * step]
    yTicks = []
    for (let v = yDomain[0]; v <= yDomain[1]; v += step) yTicks.push(v)
  }

  const renderTooltip: TooltipRender = props => {
    const d = rowFromTooltip(props)
    if (!d) return null
    const r = d.row as QuarterRow
    const line = (seg: 'ex' | 'pre', name: string) => {
      const s = pick(r, seg)
      if (!s) return null
      const [a, m, b] = isTotal ? [s.tp25, s.tp50, s.tp75] : [s.up25, s.up50, s.up75]
      return (
        <div><span style={{ color: SEG_COLOR[seg] }}>●</span> {name} 中位 <b>{isTotal ? fmtInt(m) : m}</b> {unit}
          <span style={{ color: 'var(--text-faint)' }}>（P25–P75 {isTotal ? fmtInt(a) : a}–{isTotal ? fmtInt(b) : b}・n={fmtInt(s.n)}{s.n < SMALL_N ? '・樣本少' : ''}）</span>
        </div>
      )
    }
    return (
      <div style={tooltipBox}>
        <div style={{ fontWeight: 600 }}>{quarterLabel(r.q)}{r.incomplete ? '（申報中）' : ''}</div>
        {line('pre', '預售')}
        {line('ex', '成屋')}
      </div>
    )
  }

  return (
    <Card
      title="中位價格季走勢"
      sub={isTotal ? '透天單價含土地、跟大樓不能比，改看中位總價（萬）' : '中位單價（萬/坪），色帶為 P25–P75'}
      right={<Seg label="建物型態" value={mode} options={PRICE_MODES} onChange={setMode} />}
      foot={<>
        {mode === 'apt' && '預售幾乎沒有公寓，只畫成屋。'}
        {`單季不到 ${MIN_DRAW_N} 筆不畫。`}
        {mode === 'house' && '預售透天每季樣本多在 100 筆以下，波動大。'}
        {' '}<EventNote />
      </>}
    >
      <Legend items={[
        ...(hasPre ? [{ label: '預售', color: SEG_COLOR.pre }] : []),
        { label: '成屋', color: SEG_COLOR.ex },
        { label: '申報中（虛線）', color: 'var(--text-faint)', dashed: true },
      ]} />
      <ResponsiveContainer width="100%" height={240}>
        <ComposedChart data={data} margin={{ top: 14, right: 6, left: 0, bottom: 0 }}>
          {defs}
          {chrome('v')}
          <YAxis yAxisId="v" tick={axisStyle} axisLine={false} tickLine={false} width={isTotal ? 44 : 34}
            domain={yDomain} ticks={yTicks} allowDataOverflow tickFormatter={v => fmtInt(Number(v))} />
          <Tooltip content={renderTooltip} />
          <Area yAxisId="v" dataKey="exBand" stroke="none" fill={SEG_COLOR.ex} fillOpacity={0.14} isAnimationActive={false} connectNulls activeDot={false} />
          {hasPre && <Area yAxisId="v" dataKey="preBand" stroke="none" fill={SEG_COLOR.pre} fillOpacity={0.14} isAnimationActive={false} connectNulls activeDot={false} />}
          <Line yAxisId="v" dataKey="ex" stroke={SEG_COLOR.ex} strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line yAxisId="v" dataKey="exT" stroke={SEG_COLOR.ex} strokeWidth={2} strokeDasharray="4 3" dot={false} isAnimationActive={false} legendType="none" />
          {hasPre && <Line yAxisId="v" dataKey="pre" stroke={SEG_COLOR.pre} strokeWidth={2} dot={false} isAnimationActive={false} />}
          {hasPre && <Line yAxisId="v" dataKey="preT" stroke={SEG_COLOR.pre} strokeWidth={2} strokeDasharray="4 3" dot={false} isAnimationActive={false} legendType="none" />}
        </ComposedChart>
      </ResponsiveContainer>
    </Card>
  )
}

// ── 2. 季交易量與金額 ────────────────────────────────────────

export function VolumeChart({ rows }: { rows: QuarterRow[] }) {
  const { axisStyle, defs, chrome } = useChartChrome(rows)
  const sales = splitTail(rows, r => Math.round((r.ex.sales + r.pre.sales) * 10) / 10)
  // 申報中的季另外一組 key，柱子畫淡色，提醒數字還會增加
  const data = rows.map((r, i) => ({
    q: r.q, row: r,
    ex: r.incomplete ? null : r.ex.n, pre: r.incomplete ? null : r.pre.n,
    exI: r.incomplete ? r.ex.n : null, preI: r.incomplete ? r.pre.n : null,
    sales: sales.main[i], salesT: sales.tail[i],
  }))

  const renderTooltip: TooltipRender = props => {
    const d = rowFromTooltip(props)
    if (!d) return null
    const r = d.row as QuarterRow
    return (
      <div style={tooltipBox}>
        <div style={{ fontWeight: 600 }}>{quarterLabel(r.q)}{r.incomplete ? '（申報中，數字還會增加）' : ''}</div>
        <div><span style={{ color: SEG_COLOR.pre }}>■</span> 預售 {fmtInt(r.pre.n)} 件・{r.pre.sales.toFixed(1)} 億</div>
        <div><span style={{ color: SEG_COLOR.ex }}>■</span> 成屋 {fmtInt(r.ex.n)} 件・{r.ex.sales.toFixed(1)} 億</div>
        <div style={{ color: 'var(--text-muted)' }}>合計 {fmtInt(r.ex.n + r.pre.n)} 件・{(r.ex.sales + r.pre.sales).toFixed(1)} 億</div>
      </div>
    )
  }

  return (
    <Card title="季交易量與金額" sub="柱＝件數（成屋＋預售堆疊），線＝總金額（億，右軸）" foot={<EventNote />}>
      <Legend items={[
        { label: '預售件數', color: SEG_COLOR.pre, box: true },
        { label: '成屋件數', color: SEG_COLOR.ex, box: true },
        { label: '總金額', color: 'var(--clay-400)' },
      ]} />
      <ResponsiveContainer width="100%" height={240}>
        <ComposedChart data={data} margin={{ top: 14, right: 0, left: 0, bottom: 0 }}>
          {defs}
          {chrome('n')}
          <YAxis yAxisId="n" tick={axisStyle} axisLine={false} tickLine={false} width={40} tickFormatter={v => fmtInt(Number(v))} />
          <YAxis yAxisId="s" orientation="right" tick={axisStyle} axisLine={false} tickLine={false} width={36} tickFormatter={v => fmtInt(Number(v))} />
          <Tooltip content={renderTooltip} cursor={{ fill: 'var(--surface-hover)', fillOpacity: 0.5 }} />
          <Bar yAxisId="n" dataKey="ex" stackId="n" fill={SEG_COLOR.ex} fillOpacity={0.8} maxBarSize={22} isAnimationActive={false} />
          <Bar yAxisId="n" dataKey="pre" stackId="n" fill={SEG_COLOR.pre} fillOpacity={0.8} radius={[2, 2, 0, 0]} maxBarSize={22} isAnimationActive={false} />
          <Bar yAxisId="n" dataKey="exI" stackId="n" fill={SEG_COLOR.ex} fillOpacity={0.3} maxBarSize={22} isAnimationActive={false} />
          <Bar yAxisId="n" dataKey="preI" stackId="n" fill={SEG_COLOR.pre} fillOpacity={0.3} radius={[2, 2, 0, 0]} maxBarSize={22} isAnimationActive={false} />
          <Line yAxisId="s" dataKey="sales" stroke="var(--clay-400)" strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line yAxisId="s" dataKey="salesT" stroke="var(--clay-400)" strokeWidth={2} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </Card>
  )
}

// ── 3. 預售 vs 成屋同口徑價差 ────────────────────────────────

/** 成屋比較組樣本少於這個數，該季的點畫空心 */
const GAP_SMALL_EX_N = 100

function gapDot(color: string, key: 'gapNew' | 'gapAll') {
  return function GapDot(props: { cx?: number; cy?: number; payload?: { row?: QuarterRow } }) {
    const { cx, cy, payload } = props
    const g = payload?.row?.[key]
    if (cx == null || cy == null || !g || g.pct == null) return <g />
    const small = g.exN < GAP_SMALL_EX_N
    return <circle cx={cx} cy={cy} r={small ? 3 : 2.5} fill={small ? 'var(--surface-card)' : color} stroke={color} strokeWidth={1.5} />
  }
}

export function GapChart({ data: resp }: { data: QuarterlyResponse }) {
  const rows = resp.quarters
  const { axisStyle, defs, chrome } = useChartChrome(rows)
  const NEW_C = 'var(--series-1)'
  const ALL_C = 'var(--text-muted)'
  // 成屋樣本不到 SMALL_N 筆的季不畫點（多半是剛開始申報的季，一兩格就決定結果），tooltip 仍列出數字
  const drawable = (g: GapStat) => (g.pct != null && g.exN >= SMALL_N ? g.pct : null)
  const gNew = splitTail(rows, r => drawable(r.gapNew))
  const gAll = splitTail(rows, r => drawable(r.gapAll))
  const data = rows.map((r, i) => ({
    q: r.q, row: r,
    gNew: gNew.main[i], gNewT: gNew.tail[i],
    gAll: gAll.main[i], gAllT: gAll.tail[i],
  }))

  const renderTooltip: TooltipRender = props => {
    const d = rowFromTooltip(props)
    if (!d) return null
    const r = d.row as QuarterRow
    const line = (g: GapStat, name: string, color: string) => (
      <div><span style={{ color }}>●</span> {name} <b>{fmtPct(g.pct)}</b>
        <span style={{ color: 'var(--text-faint)' }}>（預售 {fmtInt(g.preN)}／成屋 {fmtInt(g.exN)} 筆{g.pct == null ? '' : g.exN < SMALL_N ? '・樣本太少未畫' : g.exN < GAP_SMALL_EX_N ? '・樣本少' : ''}）</span>
      </div>
    )
    return (
      <div style={tooltipBox}>
        <div style={{ fontWeight: 600 }}>{quarterLabel(r.q)}{r.incomplete ? '（申報中）' : ''}</div>
        {line(r.gapNew, '對屋齡 10 年內成屋', NEW_C)}
        {line(r.gapAll, '對全部屋齡成屋', ALL_C)}
      </div>
    )
  }

  return (
    <Card
      title="預售 vs 成屋 同口徑價差"
      sub="預售中位單價比成屋貴幾 %；只比同行政區、住宅大樓＋華廈、同坪數帶"
      foot={<>
        口徑：每格（季 × 行政區 × 坪數帶，坪數扣車位：25／35／45／60 坪分段）兩邊各 ≥ {resp.minCellN} 筆才納入，以預售件數加權。
        成屋已排除預售交屋過戶，以及屋齡 0–2 年且門牌屬預售建案（project_address_map）的件。
        空心點＝成屋樣本不到 {GAP_SMALL_EX_N} 筆。 <EventNote />
      </>}
    >
      <Legend items={[
        { label: '對屋齡 10 年內成屋', color: NEW_C },
        { label: '對全部屋齡成屋（含老屋，參考）', color: ALL_C },
      ]} />
      <ResponsiveContainer width="100%" height={220}>
        <ComposedChart data={data} margin={{ top: 14, right: 6, left: 0, bottom: 0 }}>
          {defs}
          {chrome('p')}
          <YAxis yAxisId="p" tick={axisStyle} axisLine={false} tickLine={false} width={40} domain={[0, 'auto']} tickFormatter={v => `${v}%`} />
          <Tooltip content={renderTooltip} />
          <Line yAxisId="p" dataKey="gAll" stroke={ALL_C} strokeWidth={1.5} dot={false} isAnimationActive={false} />
          <Line yAxisId="p" dataKey="gAllT" stroke={ALL_C} strokeWidth={1.5} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
          <Line yAxisId="p" dataKey="gNew" stroke={NEW_C} strokeWidth={2.2} dot={gapDot(NEW_C, 'gapNew')} isAnimationActive={false} />
          <Line yAxisId="p" dataKey="gNewT" stroke={NEW_C} strokeWidth={2.2} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </Card>
  )
}

/** 各行政區同口徑價差（最近四個完整季合併）：桌機佔滿整列，長條示意價差大小 */
export function DistrictGapTable({ data: resp }: { data: QuarterlyResponse }) {
  const dg = resp.districtGap
  if (!dg || !dg.rows.length) return null
  const NEW_C = 'var(--series-1)'
  const maxPct = Math.max(1, ...dg.rows.map(r => r.gapAll.pct ?? 0), ...dg.rows.map(r => r.gapNew.pct ?? 0))
  const bar = (pct: number | null, color: string) => pct == null ? null : (
    <span className="mq-bar"><i style={{ width: `${Math.max(0, pct) / maxPct * 100}%`, background: color }} /></span>
  )
  return (
    <Card
      title={`各行政區 預售 vs 成屋 同口徑價差（${dg.from}–${dg.to} 四季合併）`}
      sub="單季的行政區樣本太薄，合併最近四個完整季計算；口徑同上圖"
      foot="只列期間內大樓＋華廈預售 ≥ 20 筆的行政區；「—」＝沒有同坪數帶的 10 年內成屋可比。樣本少＝預售或成屋任一邊不到 30 筆。"
    >
      <div style={{ overflowX: 'auto' }}>
        <table className="mq-table">
          <thead>
            <tr>
              <th>行政區</th>
              <th>對 10 年內成屋</th>
              <th className="mq-bar-col" aria-hidden />
              <th>樣本 預售／成屋</th>
              <th>對全部成屋</th>
              <th className="mq-bar-col" aria-hidden />
            </tr>
          </thead>
          <tbody>
            {dg.rows.map(r => (
              <tr key={r.district}>
                <td>{r.district}</td>
                <td className="num" style={{ color: r.gapNew.pct == null ? 'var(--text-faint)' : 'var(--text-strong)' }}>
                  {r.gapNew.pct != null && Math.min(r.gapNew.preN, r.gapNew.exN) < SMALL_N && <span className="mq-flag">樣本少</span>}
                  {fmtPct(r.gapNew.pct)}
                </td>
                <td className="mq-bar-col">{bar(r.gapNew.pct, NEW_C)}</td>
                <td className="num" style={{ color: 'var(--text-faint)' }}>
                  {r.gapNew.pct == null ? `${fmtInt(r.preTotal)}／—` : `${fmtInt(r.gapNew.preN)}／${fmtInt(r.gapNew.exN)}`}
                </td>
                <td className="num" style={{ color: 'var(--text-muted)' }}>{fmtPct(r.gapAll.pct)}</td>
                <td className="mq-bar-col">{bar(r.gapAll.pct, 'var(--text-faint)')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

// ── 4. 建物型態組成 ──────────────────────────────────────────

type CompSeg = 'all' | 'ex' | 'pre'
type CompMode = 'share' | 'count'
const COMP_SEGS = [{ id: 'all', label: '全部' }, { id: 'ex', label: '成屋' }, { id: 'pre', label: '預售' }] as const
const COMP_MODES = [{ id: 'share', label: '占比' }, { id: 'count', label: '件數' }] as const

export function CompositionChart({ rows }: { rows: QuarterRow[] }) {
  const [seg, setSeg] = useState<CompSeg>('all')
  const [mode, setMode] = useState<CompMode>('share')
  const { axisStyle, defs, chrome } = useChartChrome(rows)

  const data = rows.map(r => {
    const out: Record<string, unknown> = { q: r.q, row: r }
    for (const t of TYPE_META) {
      out[t.key] = seg === 'all' ? r.ex.types[t.key] + r.pre.types[t.key] : r[seg].types[t.key]
    }
    return out
  })

  const renderTooltip: TooltipRender = props => {
    const d = rowFromTooltip(props)
    if (!d) return null
    const r = d.row as QuarterRow
    const total = TYPE_META.reduce((s, t) => s + Number(d[t.key] ?? 0), 0)
    return (
      <div style={tooltipBox}>
        <div style={{ fontWeight: 600 }}>{quarterLabel(r.q)}{r.incomplete ? '（申報中）' : ''}・{fmtInt(total)} 件</div>
        {[...TYPE_META].reverse().map(t => {
          const v = Number(d[t.key] ?? 0)
          return (
            <div key={t.key}><span style={{ color: t.color }}>■</span> {t.label} {fmtInt(v)} 件
              <span style={{ color: 'var(--text-faint)' }}>（{total ? Math.round(v / total * 100) : 0}%）</span>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <Card
      title="建物型態組成"
      sub={mode === 'share' ? '各季成交件數占比' : '各季成交件數'}
      right={
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Seg label="成屋或預售" value={seg} options={COMP_SEGS} onChange={setSeg} />
          <Seg label="顯示方式" value={mode} options={COMP_MODES} onChange={setMode} />
        </div>
      }
      foot="型態組成會影響「全部」的中位單價：透天比重變高時，大樓單價沒變、混算中位數也會跳動，所以價格走勢一律分型態看。"
    >
      <Legend items={TYPE_META.map(t => ({ label: t.label, color: t.color, box: true }))} />
      <ResponsiveContainer width="100%" height={220}>
        <ComposedChart data={data} margin={{ top: 14, right: 6, left: 0, bottom: 0 }} stackOffset={mode === 'share' ? 'expand' : 'none'}>
          {defs}
          {/* 組成圖不畫政策線：堆疊柱會蓋住圈號，政策影響看走勢圖與量圖 */}
          {chrome('c', false)}
          <YAxis yAxisId="c" tick={axisStyle} axisLine={false} tickLine={false} width={mode === 'share' ? 34 : 40}
            tickFormatter={v => (mode === 'share' ? `${Math.round(Number(v) * 100)}%` : fmtInt(Number(v)))} />
          <Tooltip content={renderTooltip} cursor={{ fill: 'var(--surface-hover)', fillOpacity: 0.5 }} />
          {TYPE_META.map((t, i) => (
            <Bar key={t.key} yAxisId="c" dataKey={t.key} stackId="c" fill={t.color} fillOpacity={0.85} maxBarSize={22}
              radius={i === TYPE_META.length - 1 ? [2, 2, 0, 0] : undefined} isAnimationActive={false} />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
    </Card>
  )
}

/** 四張圖的排版（寬螢幕兩欄、窄螢幕一欄） */
export default function QuarterlyCharts({ data }: { data: QuarterlyResponse }) {
  return (
    <div className="mq-grid">
      <PriceTrendChart rows={data.quarters} />
      <VolumeChart rows={data.quarters} />
      <GapChart data={data} />
      <CompositionChart rows={data.quarters} />
      <div className="mq-wide"><DistrictGapTable data={data} /></div>
      <style>{`
        .mq-wide { grid-column: 1 / -1; min-width: 0; display: flex; flex-direction: column; }
        .mq-bar-col { width: 22%; }
        .mq-bar { display: block; height: 6px; border-radius: 3px; background: var(--surface-control); overflow: hidden; }
        .mq-bar i { display: block; height: 100%; border-radius: 3px; opacity: 0.85; }
        @media (max-width: 640px) { .mq-bar-col { display: none; } }
        .mq-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 520px), 1fr)); gap: 12px; }
        .mq-card { min-width: 0; display: flex; flex-direction: column; gap: 8px; padding: 12px 12px 10px;
          border-radius: var(--radius-lg); border: 1px solid var(--border-card); background: var(--surface-card); box-shadow: var(--shadow-card); }
        .mq-seg { display: inline-flex; padding: 2px; gap: 2px; border-radius: 999px; background: var(--surface-control); border: 1px solid var(--border-control); }
        .mq-seg button { height: 24px; padding: 0 10px; border: 0; border-radius: 999px; background: transparent; cursor: pointer;
          font-size: var(--text-3xs); font-weight: var(--weight-semibold); font-family: var(--font-sans); color: var(--text-muted); white-space: nowrap; }
        .mq-seg button[data-on] { background: var(--accent-wash); color: var(--accent-tint); }
        .mq-table { width: 100%; border-collapse: collapse; font-size: var(--text-2xs); }
        .mq-table th { text-align: right; font-weight: var(--weight-medium); color: var(--text-faint); padding: 4px 6px; border-bottom: 1px solid var(--border-card); white-space: nowrap; }
        .mq-table th:first-child, .mq-table td:first-child { text-align: left; }
        .mq-table td { padding: 4px 6px; border-bottom: 1px solid var(--border-card); color: var(--text-default); white-space: nowrap; }
        .mq-table td.num { text-align: right; font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
        .mq-flag { margin-right: 4px; padding: 0 4px; border-radius: 4px; font-size: var(--text-3xs); font-family: var(--font-sans);
          color: var(--warning); background: color-mix(in srgb, var(--warning) 14%, transparent); }
      `}</style>
    </div>
  )
}
