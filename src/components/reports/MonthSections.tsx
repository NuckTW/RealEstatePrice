'use client'

/**
 * 月報專用區塊：近 13 個月走勢、總價帶、建案成交排行。
 * 還沒到齊的月份（新成屋最近兩三個月）一律標出來：均價畫空心點、筆數用虛線框畫出估計的最後筆數。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FEW_N } from '@/lib/reportAreas'
import {
  CHG_FLAG_PCT, SEG_META, SETTLED, fmt1, fmtInt,
  type DetailRow, type MonthReport, type ProjectRank, type Seg, type TrendPoint,
} from '@/lib/reports'

const SEGS: Seg[] = ['pre', 'new']
/** 走勢圖專用色：站上的市場色兩色太接近，畫成線會分不清，這裡同色系拉開明暗（亮／暗主題各一組，已用色弱驗證） */
const LINE: Record<Seg, string> = { pre: 'var(--rp-ln-pre)', new: 'var(--rp-ln-new)' }
const segName = (s: Seg) => (s === 'pre' ? '預售' : '新成屋')
const early = (p: TrendPoint | undefined) => p?.share != null && p.share < SETTLED
/** '2026-10' → '10'；一月與第一格帶年：'115/1' */
const tick = (m: string, first: boolean) => {
  const mm = Number(m.slice(5))
  return first || mm === 1 ? `${Number(m.slice(0, 4)) - 1911}/${mm}` : String(mm)
}

/* ───────── 走勢 ───────── */

/** 量容器寬度，圖以實際像素畫（手機上字才不會縮小） */
function useWidth(initial: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(initial)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

type At = (month: string, seg: Seg) => TrendPoint | undefined

function niceTicks(lo: number, hi: number, steps: number[]): number[] {
  const step = steps.find(s => Math.ceil(hi / s) - Math.floor(lo / s) <= 5) ?? steps[steps.length - 1]
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step
  return Array.from({ length: Math.round((b - a) / step) + 1 }, (_, i) => a + i * step)
}

const H = 222, PAD = { l: 34, r: 12, t: 12, b: 36 }

/** 圖框：格線、月份刻度、每月一條感應區（滑過或點一下顯示數字） */
function Frame({ title, months, ticks, y, w, hover, setHover, tip, label, children }: {
  title: string; months: string[]; ticks: number[]; y: (v: number) => number; w: number
  hover: number | null; setHover: (i: number | null) => void; tip: (m: string) => ReactNode; label: string; children: ReactNode
}) {
  const band = (w - PAD.l - PAD.r) / months.length
  const cx = (i: number) => PAD.l + band * (i + 0.5)
  return (
    <div style={{ position: 'relative', minWidth: 0 }} onMouseLeave={() => setHover(null)}>
      <span className="rp-pie-t">{title}</span>
      <svg viewBox={`0 0 ${w} ${H}`} style={{ display: 'block', width: '100%', height: 'auto' }} role="img" aria-label={label}>
        {ticks.map(t => (
          <g key={t}>
            <line x1={PAD.l} x2={w - PAD.r} y1={y(t)} y2={y(t)} stroke="var(--border-card)" />
            <text x={PAD.l - 6} y={y(t)} dy="0.35em" textAnchor="end" className="rp-tick">{t}</text>
          </g>
        ))}
        {months.map((m, i) => (
          // 月份一行、年度另起一行：手機上每格不到 25px，寫成 114/10 會疊字
          <g key={m} textAnchor="middle" className="rp-tick">
            <text x={cx(i)} y={H - 20}>{Number(m.slice(5))}</text>
            {(i === 0 || m.endsWith('-01')) && <text x={cx(i)} y={H - 6}>{Number(m.slice(0, 4)) - 1911} 年</text>}
          </g>
        ))}
        {hover != null && <line x1={cx(hover)} x2={cx(hover)} y1={PAD.t} y2={H - PAD.b} stroke="var(--border-strong)" />}
        {children}
        {months.map((m, i) => (
          <rect key={m} x={PAD.l + band * i} y={0} width={band} height={H} fill="transparent" onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
        ))}
      </svg>
      {hover != null && (
        <div className="rp-tip" style={{ top: 22, ...(hover < months.length / 2 ? { left: cx(hover) + 10 } : { right: w - cx(hover) + 10 }) }}>{tip(months[hover])}</div>
      )}
    </div>
  )
}

function PriceChart({ months, at, w, hover, setHover, tip }: { months: string[]; at: At; w: number; hover: number | null; setHover: (i: number | null) => void; tip: (m: string) => ReactNode }) {
  const vals = months.flatMap(m => SEGS.map(s => at(m, s)?.avgUp)).filter((v): v is number => v != null)
  if (!vals.length) return null
  const ticks = niceTicks(Math.min(...vals), Math.max(...vals), [2, 5, 10, 20])
  const lo = ticks[0], hi = ticks[ticks.length - 1]
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - (v - lo) / (hi - lo || 1))
  const band = (w - PAD.l - PAD.r) / months.length
  const cx = (i: number) => PAD.l + band * (i + 0.5)
  return (
    <Frame title="平均單價（萬/坪）" {...{ months, ticks, y, w, hover, setHover, tip }}
      label={`近 13 個月平均單價。${SEGS.map(s => `${segName(s)}：${months.map(m => `${tick(m, true)} ${fmt1(at(m, s)?.avgUp ?? null)}`).join('、')}`).join('。')}`}>
      {SEGS.map(s => {
        const pts = months.map((m, i) => ({ i, p: at(m, s) })).filter(x => x.p?.avgUp != null)
        return (
          <g key={s}>
            <polyline points={pts.map(x => `${cx(x.i)},${y(x.p!.avgUp!)}`).join(' ')} fill="none" stroke={LINE[s]} strokeWidth={2} strokeLinejoin="round" />
            {pts.map(x => (
              <circle key={x.i} cx={cx(x.i)} cy={y(x.p!.avgUp!)} r={4} strokeWidth={2}
                fill={early(x.p) ? 'var(--surface-card)' : LINE[s]} stroke={early(x.p) ? LINE[s] : 'var(--surface-card)'} />
            ))}
            {/* 線名放在起點，往上走的線放下方，才不會壓到線 */}
            {pts.length > 0 && (
              <text x={cx(pts[0].i) - 4} y={y(pts[0].p!.avgUp!) + (pts.length > 1 && pts[1].p!.avgUp! > pts[0].p!.avgUp! + 0.5 ? 19 : -11)} className="rp-lname">{segName(s)}</text>
            )}
          </g>
        )
      })}
    </Frame>
  )
}

function VolumeChart({ months, at, w, hover, setHover, tip }: { months: string[]; at: At; w: number; hover: number | null; setHover: (i: number | null) => void; tip: (m: string) => ReactNode }) {
  const full = (p: TrendPoint | undefined) => (p && early(p) ? p.n / p.share! : p?.n ?? 0)
  const ticks = niceTicks(0, Math.max(1, ...months.flatMap(m => SEGS.map(s => full(at(m, s))))), [10, 20, 50, 100, 200, 500])
  const hi = ticks[ticks.length - 1]
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / hi)
  const band = (w - PAD.l - PAD.r) / months.length
  const bw = Math.max(4, Math.min(14, (band - 8) / 2))
  return (
    <Frame title="成交筆數" {...{ months, ticks, y, w, hover, setHover, tip }}
      label={`近 13 個月成交筆數。${SEGS.map(s => `${segName(s)}：${months.map(m => `${tick(m, true)} ${at(m, s)?.n ?? 0}`).join('、')}`).join('。')}`}>
      {months.map((m, i) => SEGS.map((s, k) => {
        const p = at(m, s)
        if (!p) return null
        const x = PAD.l + band * (i + 0.5) + (k === 0 ? -bw - 1 : 1)
        return (
          <g key={`${m}${s}`}>
            {early(p) && (
              <rect x={x + 0.5} y={y(full(p)) + 0.5} width={bw - 1} height={Math.max(0, y(p.n) - y(full(p)))} fill="none" stroke={LINE[s]} strokeDasharray="3 2" />
            )}
            <rect x={x} y={y(p.n)} width={bw} height={Math.max(0, y(0) - y(p.n))} rx={early(p) ? 0 : 2} fill={LINE[s]} />
          </g>
        )
      }))}
    </Frame>
  )
}

export function TrendCard({ r, print }: { r: MonthReport; print: boolean }) {
  const [bt, setBt] = useState<'all' | 'tower'>('all')
  const [hover, setHover] = useState<number | null>(null)
  const [ref, width] = useWidth(1180)
  const months = [...new Set(r.trend.map(t => t.month))].sort()
  const at: At = (m, s) => r.trend.find(t => t.month === m && t.seg === s && t.bt === bt)
  const w = width >= 860 ? Math.floor((width - 24) / 2) : width
  const tip = (m: string) => (
    <>
      <b>{Number(m.slice(0, 4)) - 1911} 年 {Number(m.slice(5))} 月</b>
      {SEGS.map(s => {
        const p = at(m, s)
        return (
          <span key={s}><i style={{ background: LINE[s] }} />{segName(s)}{' '}
            {p ? <>平均 {fmt1(p.avgUp)}・中位 {fmt1(p.medUp)}・{p.n} 筆{early(p) && `（約收到 ${Math.round(p.share! * 100)}%）`}</> : '沒有成交'}
          </span>
        )
      })}
    </>
  )
  const anyEarly = months.some(m => SEGS.some(s => early(at(m, s))))
  return (
    <section id="trend" aria-labelledby="trend-h" className="rp-card rp-jump">
      <div className="rp-headrow">
        <h2 id="trend-h" className="rp-h2">近 13 個月走勢{print && <span className="rp-sub">全部住宅</span>}</h2>
        {!print && (
          <div role="radiogroup" aria-label="走勢範圍" className="rp-seg">
            {(['all', 'tower'] as const).map(k => (
              <button key={k} type="button" role="radio" aria-checked={bt === k} data-on={bt === k || undefined} onClick={() => setBt(k)}>
                {k === 'all' ? '全部住宅' : '只看住宅大樓'}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="rp-key">
        {SEGS.map(s => <span key={s}><i style={{ background: LINE[s] }} />{s === 'pre' ? '預售' : '新成屋（屋齡 0–5 年）'}</span>)}
        {anyEarly && <span><i data-hollow />空心點、虛線框：還沒收齊，虛線是估計的最後筆數</span>}
      </div>
      <div ref={ref} className="rp-charts" data-wide={width >= 860 || undefined}>
        <PriceChart {...{ months, at, w, hover, setHover, tip }} />
        <VolumeChart {...{ months, at, w, hover, setHover, tip }} />
      </div>
      <div className="rp-scroll">
        <table className="rp-table rp-pin rp-tight" style={{ minWidth: print ? undefined : 760 }}>
          <thead><tr><th className="l">月份</th>{months.map((m, i) => <th key={m}>{tick(m, i === 0)}</th>)}</tr></thead>
          <tbody>
            {SEGS.flatMap(s => [
              <tr key={`${s}u`}><td className="l" style={{ color: SEG_META[s].tint }}>{segName(s)} 均價</td>{months.map(m => <td key={m} className="rp-n">{fmt1(at(m, s)?.avgUp ?? null)}{early(at(m, s)) && <small>*</small>}</td>)}</tr>,
              <tr key={`${s}n`}><td className="l">{segName(s)} 筆數</td>{months.map(m => <td key={m} className="rp-n">{at(m, s)?.n ?? 0}{early(at(m, s)) && <small>*</small>}</td>)}</tr>,
            ])}
          </tbody>
        </table>
      </div>
      <p className="rp-foot">
        {anyEarly && '* 還沒收齊。'}均價是平均數，某個高價案集中簽約的月份會被拉高{!print && bt === 'all' && '，可切到「只看住宅大樓」對照'}。
      </p>
    </section>
  )
}

/* ───────── 總價帶 ───────── */

const TP_EDGES = [800, 1000, 1200, 1500, 2000, 3000]
const TP_BANDS = [...TP_EDGES.map((hi, i) => ({ lo: i ? TP_EDGES[i - 1] : 0, hi })), { lo: TP_EDGES[TP_EDGES.length - 1], hi: Infinity }]
const bandName = (b: { lo: number; hi: number }) => (b.lo === 0 ? `未滿 ${fmtInt(b.hi)}` : b.hi === Infinity ? `${fmtInt(b.lo)} 以上` : `${fmtInt(b.lo)}–${fmtInt(b.hi)}`)
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null)

export function BandCard({ rows, title, print }: { rows: DetailRow[]; title: string; print: boolean }) {
  const stat = SEGS.map(s => {
    const all = rows.filter(r => r.seg === s)
    const cells = TP_BANDS.map(b => {
      const v = all.filter(r => r.tp >= b.lo && r.tp < b.hi)
      return { n: v.length, share: all.length ? v.length / all.length : 0, ping: mean(v.map(r => r.ping).filter((x): x is number => x != null)), up: mean(v.map(r => r.up)) }
    })
    return { s, n: all.length, cells, max: Math.max(...cells.map(c => c.share)) }
  })
  return (
    <section id="bands" aria-labelledby="bands-h" className="rp-card rp-jump">
      <h2 id="bands-h" className="rp-h2">總價帶<span className="rp-sub">{title}各總價帶成交幾筆、買到多大</span></h2>
      <div className="rp-scroll">
        <table className={`rp-table rp-pin${print ? ' rp-tight' : ''}`} style={{ minWidth: 760 }}>
          <thead><tr>
            <th className="l">總價（萬）</th>
            {stat.flatMap(({ s }) => [
              <th key={`${s}n`} style={{ color: SEG_META[s].tint }}>{segName(s)} 筆數</th>,
              <th key={`${s}p`} className="l" style={{ color: SEG_META[s].tint, width: '18%' }}>占比</th>,
              <th key={`${s}g`}>平均坪數</th>, <th key={`${s}u`}>平均單價</th>,
            ])}
          </tr></thead>
          <tbody>
            {TP_BANDS.map((b, i) => (
              <tr key={b.lo}>
                <td className="l rp-n">{bandName(b)}</td>
                {stat.flatMap(({ s, cells, max }) => {
                  const c = cells[i]
                  return [
                    <td key={`${s}n`} className="rp-n">{c.n}</td>,
                    <td key={`${s}p`} className="l"><span className="rp-share rp-n"><b>{(c.share * 100).toFixed(1)}%</b><span><i style={{ width: `${max ? (c.share / max) * 100 : 0}%`, background: LINE[s] }} /></span></span></td>,
                    <td key={`${s}g`} className="rp-n">{c.n < FEW_N ? '—' : fmt1(c.ping)}</td>,
                    <td key={`${s}u`} className="rp-n">{c.n < FEW_N ? '—' : fmt1(c.up)}</td>,
                  ]
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="rp-foot">單價：萬/坪；坪數已扣車位。不到 {FEW_N} 筆不列平均。</p>
    </section>
  )
}

/* ───────── 建案成交排行 ───────── */

const TOP = 15

export function ProjectTable({ projects, name, period }: { projects: ProjectRank[]; name: string; period: string }) {
  const shown = projects.slice(0, TOP)
  if (!shown.length) return <p className="rp-empty">{name}{period}沒有預售建案成交</p>
  return (
    <>
      <div className="rp-scroll">
        <table className="rp-table" style={{ minWidth: 560 }}>
          <thead><tr>
            <th className="l">建案</th><th className="l">行政區</th><th>{period}戶數</th><th>平均單價</th><th>平均總價</th><th>本案過去均價（戶）</th><th>差異</th>
          </tr></thead>
          <tbody>
            {shown.map(p => {
              const flag = p.diffPct != null && Math.abs(p.diffPct) >= CHG_FLAG_PCT
              return (
                <tr key={`${p.district}-${p.name}`}>
                  <td className="l">{p.name}{p.histUp == null && <span className="rp-new">新案</span>}</td><td className="l">{p.district}</td>
                  <td className="rp-n"><b>{p.n}</b></td><td className="rp-n">{fmt1(p.avgUp)}</td><td className="rp-n">{fmtInt(p.avgTp)}</td>
                  <td className="rp-n" style={{ color: 'var(--text-muted)' }}>{p.histUp == null ? '—' : `${fmt1(p.histUp)}（${p.histN}）`}</td>
                  <td className="rp-n" style={flag ? { color: 'var(--warning)', fontWeight: 600 } : undefined}>
                    {p.diffPct == null ? '—' : `${flag ? '⚑ ' : ''}${p.diffPct > 0 ? '+' : ''}${p.diffPct.toFixed(1)}%`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="rp-foot">
        {projects.length > TOP && `共 ${projects.length} 案，列前 ${TOP}。`}單價：萬/坪；總價：萬。過去均價不含{period}；差異 ±{CHG_FLAG_PCT}% 以上標 ⚑，過去戶數少的參考性較低。▢＝原始資料遺失的罕用字。
      </p>
    </>
  )
}
