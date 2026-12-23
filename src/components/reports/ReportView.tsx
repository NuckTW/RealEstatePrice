'use client'

/**
 * 報告頁 A 版「雙軌對照」：預售（brass）與新成屋 0–5 年（clay）左右並排。
 * 版面順序（使用者指定）：價格 → 圓餅 → 分區比較 → 各分析區塊 → 逐筆明細。
 * 單區切換（?district=、?zone=）：用同一份內容的逐筆在前端重算（lib/reportAreas.ts）；PDF 一律全市版。
 * 有凍結存檔（排程每批產生）就顯示存檔版並可下載 PDF，沒有才即時計算；月報、累計戰情是下一階段。
 * ?print=1：PDF 列印版（scripts/reports/run.ts 用瀏覽器開這個網址印成 PDF）：藏控制項、明細全列。
 */
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import Donut, { type Slice } from './Donut'
import DetailTable from './DetailTable'
import BuildButton from './BuildButton'
import { AreaBar, DistrictTable, LandTable, ZoneTable, landGap } from './AreaTables'
import { BandCard, ProjectTable, TrendCard } from './MonthSections'
import { areaFromQuery, areaKey, areaToQuery, baseLabel, buildAreaView, curLabel, FEW_N, type Area, type AreaView } from '@/lib/reportAreas'
import {
  CHG_FLAG_PCT, ROOM_META, ROOM_ORDER, SEG_META, SKEW_FLAG, SMALL_N, TYPE_META,
  addMonths, fmt1, fmtFloor, fmtInt, isEarly, rocDate, rocDateTime, rocMonth, shortAddress, skew,
  type AnchorRow, type AnyReport, type ReportKind, type RoomStat, type Seg, type SegSummary,
} from '@/lib/reports'

/* ───────── 資料載入 ───────── */

/** 看哪一份：旬報（批次寫入日）或月報（交易月份）；id 為 null＝最新一期 */
interface Period { kind: ReportKind; id: string | null }

function periodFromQuery(q: URLSearchParams): Period {
  const m = q.get('month'), d = q.get('date')
  if (m) return { kind: 'month', id: /^\d{4}-\d{2}$/.test(m) ? m : null }
  return { kind: 'batch', id: d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null }
}
function periodToQuery(q: URLSearchParams, p: Period) {
  q.delete('date'); q.delete('month'); q.delete('v')
  if (p.kind === 'month') q.set('month', p.id ?? 'latest')
  else if (p.id) q.set('date', p.id)
}

/** period：undefined＝還沒讀網址（先不抓）；version：指定凍結版本（列印用） */
function useReport(period: Period | undefined, version: number | null, nonce: number) {
  const [res, setRes] = useState<{ key: string; data: AnyReport | null; error: string | null } | null>(null)
  const kind = period?.kind, id = period?.id ?? null
  const key = `${kind}|${id ?? 'latest'}|${version ?? ''}|${nonce}`
  useEffect(() => {
    if (!kind) return
    let alive = true
    const q = new URLSearchParams()
    if (kind === 'month') q.set('month', id ?? 'latest')
    else if (id) q.set('date', id)
    if (version) q.set('v', String(version))
    fetch(`/api/reports${q.size ? `?${q}` : ''}`)
      .then(r => r.json())
      .then(j => { if (alive) setRes({ key, data: j.error ? null : (j as AnyReport), error: j.error ?? null }) })
      .catch(() => { if (alive) setRes({ key, data: null, error: '資料載入失敗，請稍後再試' }) })
    return () => { alive = false }
  }, [kind, id, version, nonce, key])
  const loading = res?.key !== key
  return { data: loading ? null : res?.data ?? null, error: loading ? null : res?.error ?? null, loading }
}

/* ───────── 小元件 ───────── */

const SECTIONS = [
  { id: 'price', label: '價格' },
  { id: 'mix', label: '產品結構' },
  { id: 'trend', label: '走勢' },
  { id: 'bands', label: '總價帶' },
  { id: 'area', label: '分區' },
  { id: 'radar', label: '建案雷達' },
  { id: 'anchor', label: '新成屋錨點' },
  { id: 'status', label: '建地・解約' },
  { id: 'funnel', label: '口徑' },
  { id: 'rows', label: '逐筆明細' },
] as const

function Section({ id, title, sub, right, children, style }: {
  id: string; title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; style?: CSSProperties
}) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="rp-card" style={{ scrollMarginTop: 'calc(var(--nav-h) + 60px)', ...style }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
        <h2 id={`${id}-h`} className="rp-h2">{title}{sub && <span className="rp-sub">{sub}</span>}</h2>
        {right}
      </div>
      {children}
    </section>
  )
}

/** 資料條：半透明條＋前緣 2px 刻線（設計系統的招牌表格格子） */
function Bar({ value, max, color, children }: { value: number; max: number; color: string; children: ReactNode }) {
  const w = max > 0 ? Math.max(Math.min(value / max, 1), 0) * 100 : 0
  return (
    <span style={{ position: 'relative', display: 'block', padding: '1px 5px' }}>
      <span aria-hidden style={{
        position: 'absolute', right: 0, top: 0, bottom: 0, width: `${w}%`, borderRadius: 4,
        background: `color-mix(in srgb, ${color} 20%, transparent)`, borderLeft: `2px solid color-mix(in srgb, ${color} 75%, transparent)`,
      }} />
      <span style={{ position: 'relative' }}>{children}</span>
    </span>
  )
}

/** vs：跟誰比（「較上批」「較上月」「較上月同進度」） */
function Delta({ cur, prev, digits = 1, vs }: { cur: number | null; prev: number | null | undefined; digits?: number; vs: string }) {
  if (cur == null || prev == null) return <>{vs} —</>
  const d = Math.round((cur - prev) * 10 ** digits) / 10 ** digits
  const s = d === 0 ? '持平' : `${d > 0 ? '▲' : '▼'} ${digits ? Math.abs(d).toFixed(digits) : Math.abs(d).toLocaleString()}`
  return <>{s} {vs}</>
}

const signed = (v: number) => (v > 0 ? `+${v.toFixed(1)}` : v < 0 ? `−${Math.abs(v).toFixed(1)}` : '0')

function Swatch({ color }: { color: string }) {
  return <i aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: color, marginRight: 5, flex: 'none' }} />
}

/* ───────── 第一排：價格 ───────── */

/** 單區頁的對照文字：行政區比前 N 批與全市，重劃區（主數字是前 N 批）比本期與全市 */
function areaLines(r: AnyReport, v: AreaView, seg: Seg, k: 'up' | 'tp'): string[] {
  const f = k === 'up' ? fmt1 : fmtInt
  const city = seg === 'pre' ? r.pre : r.neu
  const now = curLabel(r)
  const cityLine = `全市${now} ${f(k === 'up' ? city.avgUp : city.avgTp)}`
  if (v.useBase) {
    const cur = v.rows.filter(x => x.seg === seg)
    const vals = cur.map(x => x[k])
    const lo = Math.min(...vals), hi = Math.max(...vals)
    return [
      !cur.length ? `${now} 0 筆`
        : cur.length < FEW_N ? `${now} ${cur.length} 筆：${f(lo) === f(hi) ? f(lo) : `${f(lo)}–${f(hi)}`}`
        : `${now} ${cur.length} 筆，平均 ${f(vals.reduce((a, b) => a + b, 0) / cur.length)}`,
      cityLine,
    ]
  }
  const base = baseLabel(r)
  const b = v.area.kind === 'district' ? r.areas?.district[v.district]?.[seg] : undefined
  if (!base) return [cityLine]
  return [
    b && b.n >= FEW_N ? `${base} ${f(k === 'up' ? b.avgUp : b.avgTp)}${k === 'up' ? `（${b.n} 筆）` : ''}` : `${base}只有 ${b?.n ?? 0} 筆`,
    cityLine,
  ]
}

/** 全市價格卡的比較對象：月報新成屋還沒收齊時，改跟「上個月在同一時點」比，不然會變成假跌 */
function compareTo(r: AnyReport, seg: Seg, s: SegSummary) {
  if (!('month' in r)) return { vs: '較上批', prev: s.prev, early: null, yoy: null, prevLabel: '' }
  const p = r.progress[seg]
  const early = isEarly(p) ? p : null
  return {
    vs: early ? '較上月同進度' : '較上月', prev: early ? p.prevThen : s.prev, early,
    yoy: r.trend.find(t => t.month === addMonths(r.month, -12) && t.seg === seg && t.bt === 'all') ?? null,
    prevLabel: early ? '上月同進度' : '上月',
  }
}

function PriceCard({ seg, s, r, view }: { seg: Seg; s: SegSummary; r: AnyReport; view: AreaView | null }) {
  const meta = SEG_META[seg]
  const { vs, prev, early, yoy, prevLabel } = compareTo(r, seg, s)
  const few = view?.few[seg]
  // 樣本太少時平均與中位數的差沒有意義，不標「高價案拉動」
  const sk = view && s.n < SMALL_N ? null : skew(s.avgUp, s.medUp)
  const suffix = view?.useBase ? `（${view.period}）` : ''
  const bigRows = s.byType.filter(t => t.n >= SMALL_N)
  const maxUp = Math.max(0, ...bigRows.map(t => t.avgUp ?? 0))
  return (
    <div className="rp-card" style={{ borderLeft: `4px solid ${meta.color}`, borderRadius: '0 var(--radius-xl) var(--radius-xl) 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontSize: 'var(--text-base)', fontWeight: 600, color: meta.tint }}>
          {seg === 'pre' ? '預售' : '新成屋（屋齡 0–5 年）'}
          {early && <span className="rp-early">初估・約收到 {Math.round(early.share! * 100)}%</span>}
        </span>
        <span className="rp-n" style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>{view?.useBase && `${view.period} `}n={s.n}{!view && prevLabel && prev && `（${prevLabel} ${prev.n}）`}{s.n > 0 && `・平均 ${fmt1(s.avgPing)} 坪`}{view && s.n > 0 && s.n < SMALL_N && '・樣本少'}</span>
      </div>
      {s.n === 0 ? (
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 'var(--text-sm)' }}>
          {view ? `${view.name}${view.period}沒有${meta.label}成交。${areaLines(r, view, seg, 'up').join('；')}（萬/坪）` : `${'month' in r ? curLabel(r) : '本批'}沒有符合條件的成交`}
        </p>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
            <div className="rp-kpi">
              <span className="rp-kpi-l">{few ? '單價（實際價格）' : `平均單價${suffix}`}</span>
              <span className="rp-kpi-v rp-n">{few?.up ?? fmt1(s.avgUp)}<small> 萬/坪</small></span>
              {view
                ? areaLines(r, view, seg, 'up').map(t => <span key={t} className="rp-kpi-s rp-n">{t}</span>)
                : <span className="rp-kpi-s rp-n"><Delta cur={s.avgUp} prev={prev?.avgUp} vs={vs} />・中位 {fmt1(s.medUp)}</span>}
              {!view && yoy && <span className="rp-kpi-s rp-n">去年同月 {fmt1(yoy.avgUp)}</span>}
              {sk != null && sk > SKEW_FLAG && (
                <span className="rp-flag" title="平均數明顯高於中位數，代表這期有少數高單價成交把平均拉高，看行情請同時參考中位數">
                  高價案拉動 +{Math.round(sk * 100)}%
                </span>
              )}
            </div>
            <div className="rp-kpi">
              <span className="rp-kpi-l">{few ? '總價（實際價格）' : `平均總價${suffix}`}</span>
              <span className="rp-kpi-v rp-n">{few?.tp ?? fmtInt(s.avgTp)}<small> 萬</small></span>
              {view
                ? areaLines(r, view, seg, 'tp').map(t => <span key={t} className="rp-kpi-s rp-n">{t}</span>)
                : <span className="rp-kpi-s rp-n"><Delta cur={s.avgTp} prev={prev?.avgTp} digits={0} vs={vs} />・中位 {fmtInt(s.medTp)}</span>}
              {!view && yoy && <span className="rp-kpi-s rp-n">去年同月 {fmtInt(yoy.avgTp)}</span>}
            </div>
          </div>
          <table className="rp-table">
            <thead>
              <tr><th className="l" style={{ width: '34%' }}>型態</th><th style={{ width: '14%' }}>筆數</th><th style={{ width: '28%' }}>平均單價</th><th style={{ width: '24%' }}>平均總價</th></tr>
            </thead>
            <tbody>
              {s.byType.map(t => {
                const small = t.n < SMALL_N
                return (
                  <tr key={t.bt} data-small={small || undefined}>
                    <td className="l">{t.bt}{small && <span className="rp-small">樣本少</span>}</td>
                    <td className="rp-n">{t.n}</td>
                    <td className="rp-n">{small ? fmt1(t.avgUp) : <Bar value={t.avgUp ?? 0} max={maxUp} color={meta.color}>{fmt1(t.avgUp)}</Bar>}</td>
                    <td className="rp-n">{fmtInt(t.avgTp)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}

/** strict：單區頁兩邊都要滿 10 筆才比（全市維持原本算法） */
function GapPill({ pre, neu, strict }: { pre: SegSummary; neu: SegSummary; strict: boolean }) {
  const pct = (a: number | null, b: number | null) => (a != null && b ? (a / b - 1) * 100 : null)
  const enough = !strict || (pre.n >= SMALL_N && neu.n >= SMALL_N)
  const all = enough ? pct(pre.avgUp, neu.avgUp) : null
  const tPre = pre.byType.find(t => t.bt === '住宅大樓')
  const tNew = neu.byType.find(t => t.bt === '住宅大樓')
  const sameOk = tPre && tNew && tPre.n >= SMALL_N && tNew.n >= SMALL_N
  const tower = sameOk ? pct(tPre.avgUp, tNew.avgUp) : null
  const sign = (v: number) => (v > 0 ? '+' : '')
  if (!enough) return (
    <div className="rp-gap">
      <span className="rp-gap-l">預售比新成屋</span>
      <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-strong)' }}>樣本不足</span>
      <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>兩邊都滿 {SMALL_N} 筆才比</span>
    </div>
  )
  return (
    <div className="rp-gap">
      <span className="rp-gap-l">預售比新成屋</span>
      {all == null ? <span className="rp-gap-v">—</span> : (
        <>
          <span className="rp-gap-v rp-n">{sign(all)}{all.toFixed(1)}%</span>
          <span className="rp-n" style={{ fontSize: 'var(--text-xs)' }}>{sign(all)}{fmt1((pre.avgUp ?? 0) - (neu.avgUp ?? 0))} 萬/坪</span>
        </>
      )}
      <span aria-hidden style={{ width: '60%', height: 1, background: 'var(--border-control)' }} />
      <span className="rp-gap-l">同為住宅大樓</span>
      <span className="rp-n" style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--text-strong)' }}>
        {tower == null ? '樣本不足' : `${sign(tower)}${tower.toFixed(1)}%`}
      </span>
      <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>型態組成不同，看同型態較準</span>
    </div>
  )
}

/* ───────── 第二排：圓餅 ───────── */

function Legend({ items }: { items: { color: string; label: string; value: string; muted?: boolean }[] }) {
  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 3, fontSize: 'var(--text-2xs)' }}>
      {items.map(it => (
        <div key={it.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: it.muted ? 'var(--text-muted)' : undefined }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}><Swatch color={it.color} />{it.label}</span>
          <span className="rp-n" style={{ textAlign: 'right' }}>{it.value}</span>
        </div>
      ))}
    </div>
  )
}

function TypePie({ seg, s }: { seg: Seg; s: SegSummary }) {
  const slices: Slice[] = s.byType.map(t => ({ key: t.bt, label: t.bt, value: t.n, color: TYPE_META[t.bt].color, note: `平均 ${fmt1(t.avgUp)} 萬/坪` }))
  return (
    <div className="rp-pie">
      <span className="rp-pie-t">房屋類型</span>
      {s.n < SMALL_N ? <SmallSample slices={slices} /> : (
        <Donut slices={slices} center={String(s.n)} sub="筆" label={`${SEG_META[seg].label}房屋類型：${slices.map(x => `${x.label} ${x.value} 筆`).join('、')}`} />
      )}
      <Legend items={s.byType.map(t => ({
        color: TYPE_META[t.bt].color, label: `${TYPE_META[t.bt].short} ${t.n}`,
        value: `${s.n ? ((t.n / s.n) * 100).toFixed(1) : '0'}%・${fmt1(t.avgUp)}`,
      }))} />
    </div>
  )
}

/** 不到 10 筆不畫圓餅，改成一條橫向件數條（件數與價格仍在下方圖例） */
function SmallSample({ slices }: { slices: Slice[] }) {
  const n = slices.reduce((a, s) => a + s.value, 0)
  if (!n) return <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>沒有成交</span>
  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div aria-hidden style={{ display: 'flex', gap: 2, height: 12 }}>
        {slices.map(s => <span key={s.key} style={{ flex: `${s.value} 1 0`, background: s.color, borderRadius: 3 }} />)}
      </div>
      <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)', textAlign: 'center' }}>只有 {n} 筆，不畫圓餅</span>
    </div>
  )
}

function RoomPie({ seg, bt, stats }: { seg: Seg; bt: '住宅大樓' | '華廈'; stats: RoomStat[] | undefined }) {
  const list = ROOM_ORDER.map(rb => stats?.find(s => s.rb === rb)).filter((s): s is RoomStat => !!s && s.n > 0)
  const labeled = list.filter(s => s.rb !== '0')
  const n = labeled.reduce((a, s) => a + s.n, 0)
  const unlabeled = list.find(s => s.rb === '0')?.n ?? 0
  const two3 = labeled.filter(s => s.rb === '2' || s.rb === '3').reduce((a, s) => a + s.n, 0)
  const title = `${bt === '住宅大樓' ? '住宅大樓' : '華廈'} 房數`
  const slices: Slice[] = labeled.map(s => ({ key: s.rb, label: ROOM_META[s.rb].label, value: s.n, color: ROOM_META[s.rb].color, note: `平均 ${fmt1(s.avgUp)} 萬/坪、${fmtInt(s.avgTp)} 萬` }))
  return (
    <div className="rp-pie">
      <span className="rp-pie-t">{title}</span>
      {n < SMALL_N ? <SmallSample slices={slices} /> : (
        <Donut
          slices={slices}
          center={`${((two3 / n) * 100).toFixed(1)}%`} sub="2＋3 房"
          label={`${SEG_META[seg].label}${title}：${labeled.map(s => `${ROOM_META[s.rb].label} ${s.n} 筆`).join('、')}`}
        />
      )}
      <Legend items={[
        ...labeled.map(s => ({
          color: ROOM_META[s.rb].color, label: `${ROOM_META[s.rb].label} ${s.n}`,
          value: `${fmt1(s.avgUp)}｜${fmtInt(s.avgTp)}`, muted: s.rb !== '2' && s.rb !== '3',
        })),
        ...(unlabeled ? [{ color: ROOM_META['0'].color, label: `未標示 ${unlabeled}`, value: '不計入', muted: true }] : []),
      ]} />
    </div>
  )
}

function MixCard({ seg, r, view }: { seg: Seg; r: AnyReport; view: AreaView | null }) {
  const src = view ?? r
  const s = seg === 'pre' ? src.pre : src.neu
  return (
    <div className="rp-card">
      <h3 className="rp-h3"><Swatch color={SEG_META[seg].color} />{seg === 'pre' ? '預售產品結構' : '新成屋（0–5 年）產品結構'}{view?.useBase && `・${view.period}`}</h3>
      <div className="rp-donuts">
        <TypePie seg={seg} s={s} />
        <RoomPie seg={seg} bt="住宅大樓" stats={src.rooms[seg]['住宅大樓']} />
        <RoomPie seg={seg} bt="華廈" stats={src.rooms[seg]['華廈']} />
      </div>
      <p className="rp-foot">類型：占比・平均單價（萬/坪）；房數：平均單價（萬/坪）｜平均總價（萬）。2＋3 房占比不含未標示房數的成交。</p>
    </div>
  )
}

/* ───────── 主元件 ───────── */

export default function ReportView() {
  const [period, setPeriod] = useState<Period | undefined>(undefined)
  const [opts, setOpts] = useState<{ print: boolean; version: number | null }>({ print: false, version: null })

  const [area, setArea] = useState<Area>(null)

  // 網址 ?date= 旬報期別、?month= 月報月份、?v= 版本、?print=1 列印版、?district= / ?zone= 單區（不用 useSearchParams，免包 Suspense）
  useEffect(() => {
    const read = () => {
      const q = new URLSearchParams(window.location.search)
      const v = q.get('v')
      setOpts({ print: q.get('print') === '1', version: v && /^\d{1,4}$/.test(v) ? Number(v) : null })
      setPeriod(periodFromQuery(q))
      setArea(areaFromQuery(q))
    }
    read()
    // 切換分區、旬報／月報會留瀏覽紀錄：按上一頁回到前一個畫面
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [])

  // nonce：「建立報表」完成後 +1，重新讀取（改讀剛產生的凍結版）
  const [nonce, setNonce] = useState(0)
  const { data: r, error, loading } = useReport(period, opts.version, nonce)
  const print = opts.print

  /** 換期別不留瀏覽紀錄；換旬報／月報才留 */
  const pickPeriod = (p: Period, push = false) => {
    setOpts(o => ({ ...o, version: null }))
    setPeriod(p)
    const u = new URL(window.location.href)
    periodToQuery(u.searchParams, p)
    window.history[push ? 'pushState' : 'replaceState'](null, '', u)
  }
  const kind = period?.kind ?? 'batch'

  const pickArea = (a: Area) => {
    if (areaKey(a) === areaKey(area)) return
    setArea(a)
    const u = new URL(window.location.href)
    areaToQuery(u.searchParams, a)
    window.history.pushState(null, '', u)
    window.scrollTo(0, 0)
  }

  const ar = r?.archive ?? null
  // PDF 一律全市版；存檔沒有分區資料時 view 是 null（顯示全市）
  const view = useMemo(() => (r && !print ? buildAreaView(r, area) : null), [r, area, print])
  const shown = view ?? r
  const cityOnly = view ? '全市' : ''
  // 旬報原本的用語（本批）不動，月報直接寫月份（10 月）
  const cur = r && 'month' in r ? curLabel(r) : '本批'
  const month = r && 'month' in r ? r : null
  return (
    <div className="rp" data-ready={r ? 'true' : undefined} data-print={print || undefined} data-archive-version={ar?.version}>
      <style>{CSS}</style>

      <header className="rp-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: 'var(--text-xl)', fontWeight: 700, color: 'var(--text-strong)' }}>
            實價登錄{kind === 'month' ? '月報' : '旬報'}{r && <span className="rp-n">｜{'month' in r ? rocMonth(r.month) : `${rocDate(r.batch.date)} 批次`}</span>}
          </h1>
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
            {kind === 'month'
              ? <>依交易月份統計，每月 21 日那批資料進來後出一份{month && <>，資料收到 <span className="rp-n">{rocDate(month.asOf)}</span></>}。</>
              : '每次匯入（每月 1、11、21 日）一份分析。'}
            {r && (ar
              ? <>凍結存檔第 <span className="rp-n">{ar.version}</span> 版・產生於 <span className="rp-n">{rocDateTime(ar.generatedAt)}</span>{ar.versions.length > 1 && `（共 ${ar.versions.length} 版，顯示最新）`}</>
              : '即時計算（這期還沒凍結存檔）')}
          </span>
        </div>
        <div className="rp-controls">
          <div className="rp-tabs" role="tablist" aria-label="報告類型">
            {(['batch', 'month'] as const).map(k => (
              <button key={k} type="button" role="tab" aria-selected={kind === k} data-on={kind === k || undefined}
                onClick={() => kind !== k && pickPeriod({ kind: k, id: null }, true)}>{k === 'month' ? '月報' : '旬報'}</button>
            ))}
            <button type="button" role="tab" aria-selected={false} aria-disabled disabled>累計戰情<small> 規劃中</small></button>
          </div>
          {month && (
            <select aria-label="月份" className="rp-select" value={month.month} onChange={e => pickPeriod({ kind: 'month', id: e.target.value })}>
              {month.months.map((m, i) => <option key={m} value={m}>{rocMonth(m)}{i === 0 ? '（最新）' : ''}</option>)}
            </select>
          )}
          {r && 'batch' in r && (
            <select aria-label="期別" className="rp-select" value={r.batch.date} onChange={e => pickPeriod({ kind: 'batch', id: e.target.value })}>
              {r.batches.map((b, i) => (
                <option key={b.date} value={b.date}>
                  {rocDate(b.date)}{i === 0 ? '（最新）' : ''}{b.rescan ? '（補掃舊資料）' : ''}
                </option>
              ))}
            </select>
          )}
          {ar?.pdfUrl
            ? <a className="rp-btn" href={ar.pdfUrl}>{view ? '下載全市版 PDF' : '下載 PDF'}</a>
            : <button type="button" className="rp-btn" disabled>下載 PDF<small>（{ar ? 'PDF 產生中' : '尚未存檔'}）</small></button>}
          {r && <BuildButton kind={kind} period={'month' in r ? r.month : r.batch.date} archived={!!ar} onDone={() => setNonce(n => n + 1)} />}
        </div>
      </header>

      {error && <div className="rp-card" style={{ color: 'var(--negative)' }}>{error}</div>}
      {loading && !error && <div className="rp-card" style={{ color: 'var(--text-faint)', minHeight: 200 }}>報告計算中…（第一次開會花十幾秒）</div>}

      {r && shown && (
        <>
          {!print && (r.areas
            ? <AreaBar r={r} view={view} onPick={pickArea} />
            : ar && <p className="rp-empty">這一版存檔時還沒有分區比較，按「重新產生」就會加上。</p>)}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 'var(--text-xs)' }}>
            <span className="rp-pill">{cityOnly}{month ? `${cur}成交` : '本批收到'}　成屋 <b className="rp-n">{r.recv.ex}</b>・預售 <b className="rp-n">{r.recv.pre}</b></span>
            {r.recv.land === 0
              ? <span className="rp-pill" data-bad>● 土地 0 筆：疑似這批未匯入，不代表沒有成交</span>
 : <span className="rp-pill" data-warn={landGap(r) ? true : undefined}>土地 <b className="rp-n">{fmtInt(r.recv.land)}</b> 筆{landGap(r) && '（偏少，可能漏匯）'}</span>}
            <span className="rp-pill">解約 <b className="rp-n">{r.recv.cancel}</b> 筆（{month && '依解約日；'}開放資料常漏標，只能當下限）</span>
            {month && isEarly(month.progress.new) && (
              <span className="rp-pill" data-warn>
                新成屋是初估：過去同一時點只收到 {Math.round(month.progress.new.lo! * 100)}–{Math.round(month.progress.new.hi! * 100)}%，當時均價和最後差 {signed(month.progress.new.errLo!)}～{signed(month.progress.new.errHi!)} 萬/坪
              </span>
            )}
            {'batch' in r && r.batch.rescan && <span className="rp-pill" data-warn>這批是補掃舊資料，多為補登件</span>}
            {'batch' in r && r.prevDate && !view && <span className="rp-pill">「較上批」比的是 {rocDate(r.prevDate)}</span>}
          </div>

          <nav aria-label="區塊導覽" className="rp-anchors">
            {SECTIONS.filter(s => (s.id === 'area' ? r.areas && !view : s.id === 'trend' ? month && !view : s.id === 'bands' ? !!month : true)).map(s => <a key={s.id} href={`#${s.id}`}>{s.label}</a>)}
          </nav>

          {/* 第一排：價格 */}
          <section id="price" aria-label="價格" className="rp-price" style={{ scrollMarginTop: 'calc(var(--nav-h) + 60px)' }}>
            <PriceCard seg="pre" s={shown.pre} r={r} view={view} />
            <GapPill pre={shown.pre} neu={shown.neu} strict={!!view} />
            <PriceCard seg="new" s={shown.neu} r={r} view={view} />
          </section>

          {/* 第二排：圓餅 */}
          <section id="mix" aria-label="產品結構" className="rp-pies" style={{ scrollMarginTop: 'calc(var(--nav-h) + 60px)' }}>
            <MixCard seg="pre" r={r} view={view} />
            <MixCard seg="new" r={r} view={view} />
          </section>

          {/* 月報：走勢（全市）、總價帶（單區頁也跟著算那一區） */}
          {month && !view && <TrendCard r={month} print={print} />}
          {month && <BandCard rows={shown.rows} title={view ? `${view.name}${cur}` : cur} print={print} />}

          {/* 分區比較：單區頁收起行政區表，只留該區裡的重劃區；列印時重劃區與土地表並排成一頁 */}
          {r.areas && !view && <DistrictTable r={r} onPick={pickArea} print={print} />}
          {r.areas && print && (
            <div className="rp-two rp-keep">
              <ZoneTable r={r} view={null} onPick={pickArea} print />
              <LandTable r={r} view={null} print />
            </div>
          )}
          {r.areas && !print && view?.area.kind !== 'zone' && <ZoneTable r={r} view={view} onPick={pickArea} print={false} />}

          {/* 列印時錨點提前：前一頁兩張分區表下方剛好放得下，不留半頁空白 */}
          {print && <AnchorCard anchors={shown.anchors} name="" cur={cur} />}

          {/* 建案雷達：新案＋既有建案異動 */}
          <div id="radar" className="rp-split" style={{ scrollMarginTop: 'calc(var(--nav-h) + 60px)' }}>
            <Section id="radar-new" title="新案雷達" sub={`${cur}${month ? '首次成交' : '首次揭露'} ${shown.newProjects.length} 案`}>
              {shown.newProjects.length === 0 && <p className="rp-empty">{view?.name}{cur}沒有首次出現的預售建案</p>}
              {shown.newProjects.slice(0, 6).map(p => (
                <div key={`${p.district}-${p.name}`} className="rp-newp">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                    <span style={{ fontSize: 'var(--text-base)', fontWeight: 600, color: 'var(--text-strong)' }}>{p.name}</span>
                    <span style={{ fontSize: 'var(--text-xs)', color: 'var(--brass-400)' }}>{p.district}</span>
                  </div>
                  <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                    {p.bt}・{cur} {p.n} 戶・{p.pmin === p.pmax ? `${p.pmin}` : `${p.pmin}–${p.pmax}`} 坪
                  </span>
                  <div style={{ display: 'flex', gap: 18 }}>
                    <span className="rp-n" style={{ color: 'var(--text-strong)' }}>{fmt1(p.avgUp)} <small className="rp-unit">萬/坪</small></span>
                    <span className="rp-n" style={{ color: 'var(--text-strong)' }}>{fmtInt(p.avgTp)} <small className="rp-unit">萬</small></span>
                  </div>
                </div>
              ))}
              {shown.newProjects.length > 6 && <p className="rp-empty">另有 {shown.newProjects.length - 6} 案，見下方明細</p>}
              <p className="rp-foot">{month ? `首次成交＝${cur}以前` : '首次揭露＝這批之前'}從未出現過的「行政區＋建案名」。</p>
            </Section>

            {month && (
              <Section id="radar-rank" title="建案成交排行" sub={`${view?.name ?? ''}${cur}預售 ${shown.pre.n && !view ? `${r.pre.n} 筆、` : ''}${(view ?? month).projects.length} 案`}>
                <ProjectTable projects={(view ?? month).projects} name={view?.name ?? ''} period={cur} />
              </Section>
            )}
            {!month && <Section id="radar-chg" title="既有建案異動" sub={`本批 ≥3 戶的 ${shown.changes.length} 案`}
              right={<span className="rp-sub" style={{ marginLeft: 0 }}>本批均價偏離本案歷史 ±{CHG_FLAG_PCT}% 才標示{shown.changes.some(c => Math.abs(c.diffPct) >= CHG_FLAG_PCT) ? '' : '（本批無）'}</span>}>
              {shown.changes.length === 0 ? <p className="rp-empty">{view?.name}本批沒有 3 戶以上的既有建案</p> : (
                <div className="rp-scroll">
                  <table className="rp-table" style={{ minWidth: 520 }}>
                    <thead><tr>
                      <th className="l" style={{ width: '28%' }}>建案</th><th className="l" style={{ width: '12%' }}>行政區</th>
                      <th style={{ width: '12%' }}>本批戶數</th><th style={{ width: '16%' }}>本批均價</th>
                      <th style={{ width: '18%' }}>本案歷史（戶）</th><th style={{ width: '14%' }}>差異</th>
                    </tr></thead>
                    <tbody>
                      {shown.changes.map(c => {
                        const flag = Math.abs(c.diffPct) >= CHG_FLAG_PCT
                        return (
                          <tr key={`${c.district}-${c.name}`}>
                            <td className="l">{c.name}</td><td className="l">{c.district}</td>
                            <td className="rp-n">{c.n}</td><td className="rp-n">{fmt1(c.avgUp)}</td>
                            <td className="rp-n" style={{ color: 'var(--text-muted)' }}>{fmt1(c.histUp)}（{c.histN}）</td>
                            <td className="rp-n" style={flag ? { color: 'var(--warning)', fontWeight: 600 } : undefined}>
                              {flag && '⚑ '}{c.diffPct > 0 ? '+' : ''}{c.diffPct.toFixed(1)}%
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="rp-foot">單位：萬/坪。▢＝原始資料遺失的罕用字。歷史戶數少的建案（剛開賣）差異參考性較低。</p>
            </Section>}
          </div>

          {!print && <AnchorCard anchors={shown.anchors} name={view?.name ?? ''} cur={cur} />}

          <div id="status" className={r.areas && r.recv.land > 0 && !print ? 'rp-stack rp-jump' : 'rp-two rp-jump'}>
            {r.areas && r.recv.land > 0 && !print ? (
              <LandTable r={r} view={view} print={false} right={<span className="rp-sub">逐筆見 <a href="/land">土地頁</a></span>} />
            ) : r.recv.land === 0 ? (
              <div className="rp-card" data-bad>
                <h2 className="rp-h2" style={{ color: 'var(--negative)' }}>建地雷達：這批沒有土地資料</h2>
                <span style={{ fontSize: 'var(--text-xs)', lineHeight: 1.6 }}>每批通常都有土地成交，0 筆多半是匯入失敗（例如排程連不上內政部網站），不是全市零成交。補匯後本期會重算。</span>
              </div>
            ) : (
              <div className="rp-card">
                <h2 className="rp-h2">建地雷達：{cur}土地 <span className="rp-n">{r.recv.land}</span> 筆</h2>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
                  {r.areas ? '各使用分區的單價見前面的「土地使用分區」表；' : ''}逐筆與分區行情見 <a href="/land">土地頁</a>。
                </span>
              </div>
            )}
            <div className="rp-card">
              <h2 className="rp-h2">解約：{cityOnly}{cur} <span className="rp-n">{r.recv.cancel}</span> 筆</h2>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
                開放資料常漏標解約，數字只能當下限；各建案解約見 <a href="/projects/cancellations">解約頁</a>。
              </span>
            </div>
          </div>

          <Funnel r={r} view={view} />

          <Section id="rows" title="逐筆明細" sub={`${view ? `${view.name}${curLabel(r)} ` : ''}${shown.rows.length} 筆（新成屋 0–5 年＋預售）`}>
            {/* key：換區時重設篩選與頁碼 */}
            <DetailTable key={areaKey(view?.area ?? null)} rows={shown.rows} file={'month' in r ? `月報明細_${rocDate(r.month).replace('/', '')}` : `旬報明細_${rocDate(r.batch.date).replace(/\//g, '')}`} dense={!!month} printAll={print} area={view?.name} />
          </Section>

          <p style={{ margin: 0, fontSize: 'var(--text-2xs)', color: 'var(--text-faint)' }}>
            資料來源：內政部不動產交易實價查詢服務網｜資料僅供參考，不構成投資建議
          </p>
        </>
      )}
    </div>
  )
}

/* ───────── 新成屋錨點 ───────── */

function AnchorCard({ anchors, name, cur }: { anchors: AnchorRow[]; name: string; cur: string }) {
  return (
    <Section id="anchor" title="新成屋錨點" sub={`${name}屋齡 0–5 年大樓／華廈，${cur}單價前 5 名（預售定價參考）`}>
      {anchors.length === 0 ? <p className="rp-empty">{name}{cur}沒有屋齡 0–5 年的大樓或華廈成交</p> : (
        <div className="rp-scroll">
          <table className="rp-table" style={{ minWidth: 620 }}>
            <thead><tr>
              <th className="l" style={{ width: '36%' }}>門牌</th><th className="l" style={{ width: '10%' }}>型態</th>
              <th className="l" style={{ width: '8%' }}>樓層</th><th style={{ width: '8%' }}>屋齡</th><th style={{ width: '10%' }}>坪數</th>
              <th style={{ width: '16%' }}>單價（萬/坪）</th><th style={{ width: '12%' }}>總價（萬）</th>
            </tr></thead>
            <tbody>
              {anchors.map((a, i) => (
                <tr key={i}>
                  <td className="l">{a.district}{shortAddress(a.address, a.district)}</td><td className="l">{a.bt}</td>
                  <td className="l">{fmtFloor(a.floor)}</td><td className="rp-n">{a.age ?? '—'}</td><td className="rp-n">{fmt1(a.ping)}</td>
                  <td className="rp-n"><Bar value={a.up} max={anchors[0].up} color={SEG_META.new.color}>{fmt1(a.up)}</Bar></td>
                  <td className="rp-n">{fmtInt(a.tp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  )
}

function Funnel({ r, view }: { r: AnyReport; view: AreaView | null }) {
  const f = r.funnel
  const g = (k: string) => f[k] ?? 0
  const older = g('mid') + g('old') + g('unk')
  const steps: { label: string; v: string; hi?: boolean }[] = [
    { label: 'month' in r ? `${curLabel(r)}成屋` : '本批收到成屋', v: String(r.recv.ex) },
    { label: '預售交屋二次申報', v: `−${g('dup')}` },
    { label: '特殊關係', v: `−${g('special')}` },
    { label: '非住宅或無價格', v: `−${g('nonres')}` },
    // 月報依交易月歸類，補登件已回到原本的月份
    ...('month' in r ? [] : [{ label: '補登舊件（交易日 3 個月前）', v: `−${g('late')}` }]),
    { label: '屋齡 6 年以上或不明', v: `−${older}` },
    { label: '新成屋 0–5 年', v: String(g('new')), hi: true },
  ]
  const preOut = g('pre_special') + g('pre_nonres')
  const b = r.bands
  const bandText = [
    b.mid && `屋齡 6–10 年 ${b.mid.n} 筆、平均 ${fmt1(b.mid.avgUp)} 萬/坪`,
    b.old && `11 年以上 ${b.old.n} 筆、平均 ${fmt1(b.old.avgUp)} 萬/坪`,
    b.late && `補登舊件 ${b.late.n} 筆、平均 ${fmt1(b.late.avgUp)} 萬/坪`,
  ].filter(Boolean).join('；')
  return (
    <Section id="funnel" title={`${view ? '全市' : ''}成屋怎麼篩到 ${g('new')} 筆`}
      sub={view ? `其中${view.name} ${view.rows.filter(x => x.seg === 'new').length} 筆` : '每一筆只算進第一個符合的原因'}>
      <div className="rp-funnel">
        {steps.map(s => (
          <div key={s.label} data-hi={s.hi || undefined}>
            <span>{s.label}</span><b className="rp-n">{s.v}</b>
          </div>
        ))}
      </div>
      <p className="rp-foot">
        預售：收到 {r.recv.pre} 筆，扣掉特殊關係與非住宅 {preOut} 筆，納入 {g('pre_ok')} 筆。
        {bandText && <> 參考（未納入）：{bandText}。</>}
        <br />住宅＝主要用途住家用、住商用、見其他登記事項，且型態為住宅大樓、華廈、透天厝、公寓、套房；屋齡＝交易年 − 建築完成年；平均數容易被少數高價成交拉高，請一併看中位數。
      </p>
    </Section>
  )
}

const CSS = `
  .rp { width: 100%; max-width: 1280px; margin: 0 auto; box-sizing: border-box; padding: 16px 20px 40px; display: flex; flex-direction: column; gap: 16px; }
  .rp-n { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
  .rp-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .rp-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--border-control); }
  .rp-card { min-width: 0; box-sizing: border-box; display: flex; flex-direction: column; gap: 12px; padding: 16px 18px;
    border-radius: var(--radius-xl); border: 1px solid var(--border-card); background: var(--surface-card); box-shadow: var(--shadow-card); }
  .rp-card[data-bad] { background: color-mix(in srgb, var(--negative) 8%, var(--surface-card)); border-color: color-mix(in srgb, var(--negative) 40%, transparent); }
  .rp-h2 { margin: 0; font-size: var(--text-base); font-weight: var(--weight-semibold); color: var(--text-strong); }
  .rp-h3 { margin: 0; display: flex; align-items: center; font-size: var(--text-sm); font-weight: var(--weight-semibold); color: var(--text-strong); }
  .rp-sub { margin-left: 8px; font-size: var(--text-2xs); font-weight: 400; color: var(--text-muted); }
  .rp-foot { margin: 0; font-size: var(--text-2xs); color: var(--text-faint); line-height: 1.7; }
  .rp-empty { margin: 0; font-size: var(--text-xs); color: var(--text-muted); }
  .rp-unit { font-size: var(--text-3xs); color: var(--text-muted); }
  .rp-pill { padding: 4px 10px; border-radius: 999px; background: var(--surface-card); border: 1px solid var(--border-control); color: var(--text-default); }
  .rp-pill b { color: var(--text-strong); font-weight: 600; }
  .rp-pill[data-bad] { background: color-mix(in srgb, var(--negative) 14%, transparent); border-color: color-mix(in srgb, var(--negative) 45%, transparent); color: var(--negative); }
  .rp-pill[data-warn] { background: color-mix(in srgb, var(--warning) 14%, transparent); border-color: color-mix(in srgb, var(--warning) 45%, transparent); color: var(--warning); }
  .rp-tabs { display: inline-flex; gap: 2px; padding: 3px; border-radius: 999px; background: var(--bg-sunken); border: 1px solid var(--border-control); }
  .rp-tabs button { border: 0; border-radius: 999px; padding: 5px 14px; font-size: var(--text-sm); font-family: var(--font-sans); background: transparent; color: var(--text-muted); cursor: pointer; }
  .rp-tabs button[data-on] { background: var(--accent); color: var(--on-accent); font-weight: 600; }
  .rp-tabs button:disabled { cursor: default; opacity: 0.55; }
  .rp-tabs small, .rp-btn small { font-size: var(--text-3xs); }
  .rp-select { height: 32px; padding: 0 10px; border-radius: var(--radius-md); border: 1px solid var(--border-control); background: var(--surface-control); color: var(--text-default); font-size: var(--text-xs); font-family: var(--font-sans); }
  .rp-btn { height: 32px; padding: 0 14px; border-radius: var(--radius-md); border: 1px solid var(--accent-wash-border); background: var(--accent-wash); color: var(--accent-tint); font-size: var(--text-xs); font-family: var(--font-sans); cursor: pointer; white-space: nowrap; }
  .rp-btn:disabled { opacity: 0.45; cursor: default; }
  a.rp-btn { display: inline-flex; align-items: center; text-decoration: none; }
  .rp-build { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .rp-build-msg { font-size: var(--text-2xs); color: var(--text-muted); }
  .rp-build-msg[data-bad] { color: var(--negative); }
  .rp-seg { display: inline-flex; gap: 2px; padding: 3px; border-radius: var(--radius-md); background: var(--bg-sunken); border: 1px solid var(--border-control); }
  .rp-seg button { border: 0; border-radius: 6px; padding: 4px 10px; font-size: var(--text-xs); font-family: var(--font-sans); background: transparent; color: var(--text-muted); cursor: pointer; }
  .rp-seg button[data-on] { background: var(--surface-hover); color: var(--text-strong); }
  .rp-anchors { position: sticky; top: var(--nav-h); z-index: 5; display: flex; flex-wrap: wrap; gap: 4px; padding: 6px 8px;
    border-radius: var(--radius-lg); border: 1px solid var(--border-control); background: var(--chrome-bg); backdrop-filter: blur(8px); font-size: var(--text-xs); }
  .rp-anchors a { padding: 4px 10px; border-radius: 999px; color: var(--text-default); text-decoration: none; }
  .rp-anchors a:hover { background: var(--accent-wash); color: var(--accent-tint); }
  .rp-price { display: grid; grid-template-columns: minmax(0, 1fr) 150px minmax(0, 1fr); gap: 14px; align-items: stretch; }
  .rp-kpi { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .rp-kpi-l { font-size: var(--text-xs); color: var(--text-muted); }
  .rp-kpi-v { font-size: var(--text-3xl); font-weight: 600; color: var(--text-strong); letter-spacing: var(--tracking-tight); line-height: var(--leading-tight); }
  .rp-kpi-v small { font-size: var(--text-sm); font-weight: 400; color: var(--text-muted); letter-spacing: 0; }
  .rp-kpi-s { font-size: var(--text-2xs); color: var(--text-muted); }
  .rp-flag { align-self: flex-start; font-size: var(--text-2xs); padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--warning) 14%, transparent); color: var(--warning); cursor: help; }
  .rp-small { margin-left: 6px; font-size: var(--text-3xs); color: var(--text-muted); }
  .rp-gap { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; text-align: center; padding: 8px 0; }
  .rp-gap-l { font-size: var(--text-2xs); color: var(--text-muted); }
  .rp-gap-v { font-size: var(--text-2xl); font-weight: 600; color: var(--text-strong); }
  .rp-pies { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .rp-donuts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
  .rp-pie { display: flex; flex-direction: column; align-items: center; gap: 8px; min-width: 0; }
  .rp-pie-t { font-size: var(--text-xs); color: var(--text-muted); }
  .rp-split { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: 14px; align-items: start; }
  .rp-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .rp-newp { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border-radius: var(--radius-lg); border: 1px solid var(--accent-wash-border); background: var(--accent-wash); }
  .rp-funnel { display: flex; flex-wrap: wrap; gap: 8px; }
  .rp-funnel div { flex: 1 1 110px; box-sizing: border-box; display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border-radius: var(--radius-md); background: var(--bg-sunken); font-size: var(--text-xs); color: var(--text-muted); }
  .rp-funnel b { font-size: var(--text-lg); font-weight: 600; color: var(--text-strong); }
  .rp-funnel div[data-hi] { background: color-mix(in srgb, var(--clay-500) 16%, transparent); border: 1px solid color-mix(in srgb, var(--clay-400) 50%, transparent); color: var(--clay-400); }
  .rp-early { margin-left: 8px; padding: 2px 8px; border-radius: 999px; font-size: var(--text-2xs); font-weight: 400; background: color-mix(in srgb, var(--warning) 14%, transparent); color: var(--warning); }
  .rp-new { margin-left: 6px; padding: 1px 6px; border-radius: 999px; font-size: var(--text-3xs); background: var(--accent-wash); color: var(--accent-tint); }
  .rp-warn { margin: 0; padding: 8px 12px; border-radius: var(--radius-md); font-size: var(--text-xs); background: color-mix(in srgb, var(--warning) 12%, transparent); color: var(--text-default); }
  .rp-charts { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px 24px; }
  .rp-charts[data-wide] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rp { --rp-ln-pre: #d08a24; --rp-ln-new: #a8502f; }
  :root[data-theme="light"] .rp { --rp-ln-pre: #c9821f; --rp-ln-new: #8a3f24; }
  .rp-lname { font-size: 12px; fill: var(--text-default); paint-order: stroke; stroke: var(--surface-card); stroke-width: 4px; stroke-linejoin: round; }
  .rp-share { display: flex; align-items: center; gap: 8px; }
  .rp-share b { width: 46px; text-align: right; font-weight: 400; flex: none; }
  .rp-share > span { flex: 1; min-width: 40px; height: 12px; }
  .rp-share i { display: block; height: 100%; min-width: 2px; border-radius: 0 3px 3px 0; }
  .rp-tick { font-family: var(--font-mono); font-size: 11px; fill: var(--text-muted); }
  .rp-key { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: var(--text-2xs); color: var(--text-default); }
  .rp-key span, .rp-tip span { display: inline-flex; align-items: center; gap: 6px; }
  .rp-key i, .rp-tip i { width: 10px; height: 10px; border-radius: 3px; flex: none; }
  .rp-key i[data-hollow] { box-sizing: border-box; border: 1.5px dashed var(--text-muted); }
  .rp-tip { position: absolute; z-index: 3; pointer-events: none; display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; white-space: nowrap;
    border-radius: var(--radius-md); border: 1px solid var(--border-control); background: var(--surface-card); box-shadow: var(--shadow-card); font-size: var(--text-2xs); color: var(--text-default); }
  .rp-tip b { color: var(--text-strong); }
  .rp-tight th, .rp-tight td { padding: 5px 6px; }
  .rp-jump { scroll-margin-top: calc(var(--nav-h) + 60px); }
  .rp-stack { display: flex; flex-direction: column; gap: 14px; }
  .rp-headrow { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 6px; }
  .rp-area { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--radius-lg);
    border: 1px solid var(--accent-wash-border); background: var(--accent-wash); font-size: var(--text-xs); color: var(--text-default); }
  .rp-area label { font-size: var(--text-sm); font-weight: var(--weight-medium); color: var(--text-strong); }
  .rp-go { border: 0; background: none; padding: 4px 0; font: inherit; font-weight: var(--weight-medium); color: var(--text-strong); cursor: pointer;
    text-decoration: underline; text-decoration-color: var(--accent-wash-border); text-underline-offset: 4px; }
  .rp-go:hover { color: var(--accent-tint); text-decoration-color: currentColor; }
  .rp-others { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; padding: 8px 12px; border-radius: var(--radius-md); background: var(--bg-sunken); font-size: var(--text-xs); }
  .rp-others > span:first-child { color: var(--text-muted); }
  .rp-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
  .rp-table b { font-weight: var(--weight-semibold); color: var(--text-strong); }
  .rp-table small { font-size: var(--text-2xs); color: var(--text-muted); }
  /* 手機左右滑動時固定第一欄，才知道是哪一區 */
  .rp-pin th:first-child, .rp-pin td:first-child { position: sticky; left: 0; background: var(--surface-card); }
  @media (max-width: 640px) { .rp-pin td:first-child small { display: block; } }
  .rp-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: var(--text-xs); }
  .rp-table th { text-align: right; font-weight: var(--weight-medium); color: var(--text-muted); font-size: var(--text-2xs); padding: 7px 8px; border-bottom: 1px solid var(--border-control); white-space: nowrap; }
  .rp-table td { text-align: right; padding: 7px 8px; border-bottom: 1px solid var(--border-card); color: var(--text-default); white-space: nowrap; vertical-align: middle; }
  .rp-table tbody tr:last-child td { border-bottom: 0; }
  .rp-table th.l, .rp-table td.l { text-align: left; }
  .rp-table td.wrap { white-space: normal; min-width: 180px; }
  .rp-table tr[data-small] td { color: var(--text-muted); }
  .rp-table tbody tr:hover td { background: var(--surface-hover); }
  @media (max-width: 1000px) {
    .rp-price, .rp-pies, .rp-split, .rp-two { grid-template-columns: minmax(0, 1fr); }
    .rp-gap { flex-direction: row; flex-wrap: wrap; justify-content: center; gap: 6px 12px; }
    .rp-gap > span[aria-hidden] { display: none; }
  }
  @media (max-width: 560px) {
    .rp { padding: 12px 12px 32px; }
    .rp-donuts { grid-template-columns: minmax(0, 1fr); }
    .rp-kpi-v { font-size: var(--text-2xl); }
  }
  /* 列印版（?print=1）與瀏覽器列印：藏網站外框、控制項與區塊導覽，卡片不跨頁切開 */
  .rp[data-print] .rp-tight th, .rp[data-print] .rp-tight td { padding: 3px 6px; line-height: 1.4; }
  .rp[data-print] .rp-dense td { padding: 3px 8px; font-size: 11px; line-height: 1.35; }
  .rp[data-print] .rp-controls, .rp[data-print] .rp-anchors { display: none; }
  @media print {
    body > :not(.tra-page) { display: none !important; }
    .tra-page { padding: 0 !important; }
    .rp { max-width: none; padding: 0; gap: 12px; }
    .rp-controls, .rp-anchors { display: none !important; }
    .rp-card { box-shadow: none; }
    .rp-card:not(#rows), .rp-newp, .rp-funnel div, .rp-keep { break-inside: avoid; }
    .rp-pin th:first-child, .rp-pin td:first-child { position: static; }
    .rp-scroll { overflow: visible; }
    .rp-table thead { display: table-header-group; }
    .rp-table tr { break-inside: avoid; }
    .rp-table tbody tr:hover td { background: none; }
  }
`
