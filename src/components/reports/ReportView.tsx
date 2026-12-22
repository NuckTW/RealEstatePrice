'use client'

/**
 * 報告頁 A 版「雙軌對照」：預售（brass）與新成屋 0–5 年（clay）左右並排。
 * 版面順序（使用者指定）：價格 → 圓餅 → 各分析區塊 → 逐筆明細。
 * 有凍結存檔（排程每批產生）就顯示存檔版並可下載 PDF，沒有才即時計算；月報、累計戰情是下一階段。
 * ?print=1：PDF 列印版（scripts/reports/run.ts 用瀏覽器開這個網址印成 PDF）：藏控制項、明細全列。
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import Donut, { type Slice } from './Donut'
import DetailTable from './DetailTable'
import BuildButton from './BuildButton'
import {
  CHG_FLAG_PCT, ROOM_META, ROOM_ORDER, SEG_META, SKEW_FLAG, SMALL_N, TYPE_META,
  fmt1, fmtFloor, fmtInt, rocDate, rocDateTime, shortAddress, skew,
  type BatchReport, type RoomStat, type Seg, type SegSummary,
} from '@/lib/reports'

/* ───────── 資料載入 ───────── */

/** date：undefined＝還沒讀網址（先不抓）、null＝最新一批；version：指定凍結版本（列印用） */
function useReport(date: string | null | undefined, version: number | null, nonce: number) {
  const [res, setRes] = useState<{ key: string; data: BatchReport | null; error: string | null } | null>(null)
  const key = `${date ?? 'latest'}|${version ?? ''}|${nonce}`
  useEffect(() => {
    if (date === undefined) return
    let alive = true
    const q = new URLSearchParams()
    if (date) q.set('date', date)
    if (version) q.set('v', String(version))
    fetch(`/api/reports${q.size ? `?${q}` : ''}`)
      .then(r => r.json())
      .then(j => { if (alive) setRes({ key, data: j.error ? null : (j as BatchReport), error: j.error ?? null }) })
      .catch(() => { if (alive) setRes({ key, data: null, error: '資料載入失敗，請稍後再試' }) })
    return () => { alive = false }
  }, [date, version, nonce, key])
  const loading = res?.key !== key
  return { data: loading ? null : res?.data ?? null, error: loading ? null : res?.error ?? null, loading }
}

/* ───────── 小元件 ───────── */

const SECTIONS = [
  { id: 'price', label: '價格' },
  { id: 'mix', label: '產品結構' },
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

function Delta({ cur, prev, digits = 1 }: { cur: number | null; prev: number | null | undefined; digits?: number }) {
  if (cur == null || prev == null) return <>較上批 —</>
  const d = Math.round((cur - prev) * 10 ** digits) / 10 ** digits
  const s = d === 0 ? '持平' : `${d > 0 ? '▲' : '▼'} ${digits ? Math.abs(d).toFixed(digits) : Math.abs(d).toLocaleString()}`
  return <>{s} 較上批</>
}

function Swatch({ color }: { color: string }) {
  return <i aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: color, marginRight: 5, flex: 'none' }} />
}

/* ───────── 第一排：價格 ───────── */

function PriceCard({ seg, s }: { seg: Seg; s: SegSummary }) {
  const meta = SEG_META[seg]
  const sk = skew(s.avgUp, s.medUp)
  const bigRows = s.byType.filter(t => t.n >= SMALL_N)
  const maxUp = Math.max(0, ...bigRows.map(t => t.avgUp ?? 0))
  return (
    <div className="rp-card" style={{ borderLeft: `4px solid ${meta.color}`, borderRadius: '0 var(--radius-xl) var(--radius-xl) 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontSize: 'var(--text-base)', fontWeight: 600, color: meta.tint }}>
          {seg === 'pre' ? '預售' : '新成屋（屋齡 0–5 年）'}
        </span>
        <span className="rp-n" style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>n={s.n}・平均 {fmt1(s.avgPing)} 坪</span>
      </div>
      {s.n === 0 ? (
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 'var(--text-sm)' }}>本批沒有符合條件的成交</p>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
            <div className="rp-kpi">
              <span className="rp-kpi-l">平均單價</span>
              <span className="rp-kpi-v rp-n">{fmt1(s.avgUp)}<small> 萬/坪</small></span>
              <span className="rp-kpi-s rp-n"><Delta cur={s.avgUp} prev={s.prev?.avgUp} />・中位 {fmt1(s.medUp)}</span>
              {sk != null && sk > SKEW_FLAG && (
                <span className="rp-flag" title="平均數明顯高於中位數，代表本批有少數高單價成交把平均拉高，看行情請同時參考中位數">
                  高價案拉動 +{Math.round(sk * 100)}%
                </span>
              )}
            </div>
            <div className="rp-kpi">
              <span className="rp-kpi-l">平均總價</span>
              <span className="rp-kpi-v rp-n">{fmtInt(s.avgTp)}<small> 萬</small></span>
              <span className="rp-kpi-s rp-n"><Delta cur={s.avgTp} prev={s.prev?.avgTp} digits={0} />・中位 {fmtInt(s.medTp)}</span>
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

function GapPill({ pre, neu }: { pre: SegSummary; neu: SegSummary }) {
  const pct = (a: number | null, b: number | null) => (a != null && b ? (a / b - 1) * 100 : null)
  const all = pct(pre.avgUp, neu.avgUp)
  const tPre = pre.byType.find(t => t.bt === '住宅大樓')
  const tNew = neu.byType.find(t => t.bt === '住宅大樓')
  const sameOk = tPre && tNew && tPre.n >= SMALL_N && tNew.n >= SMALL_N
  const tower = sameOk ? pct(tPre.avgUp, tNew.avgUp) : null
  const sign = (v: number) => (v > 0 ? '+' : '')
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
      {s.n < SMALL_N ? <SmallSample n={s.n} /> : (
        <Donut slices={slices} center={String(s.n)} sub="筆" label={`${SEG_META[seg].label}房屋類型：${slices.map(x => `${x.label} ${x.value} 筆`).join('、')}`} />
      )}
      <Legend items={s.byType.map(t => ({
        color: TYPE_META[t.bt].color, label: `${TYPE_META[t.bt].short} ${t.n}`,
        value: `${s.n ? ((t.n / s.n) * 100).toFixed(1) : '0'}%・${fmt1(t.avgUp)}`,
      }))} />
    </div>
  )
}

function SmallSample({ n }: { n: number }) {
  return (
    <div style={{ width: 120, height: 120, borderRadius: '50%', border: '1px dashed var(--border-strong)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2, boxSizing: 'border-box' }}>
      <span style={{ fontSize: 'var(--text-xs)' }}>樣本不足</span>
      <span className="rp-n" style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>n={n}（&lt;{SMALL_N} 不畫圓餅）</span>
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
  return (
    <div className="rp-pie">
      <span className="rp-pie-t">{title}</span>
      {n === 0 ? <SmallSample n={0} /> : n < SMALL_N ? <SmallSample n={n} /> : (
        <Donut
          slices={labeled.map(s => ({ key: s.rb, label: ROOM_META[s.rb].label, value: s.n, color: ROOM_META[s.rb].color, note: `平均 ${fmt1(s.avgUp)} 萬/坪、${fmtInt(s.avgTp)} 萬` }))}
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

function MixCard({ seg, r }: { seg: Seg; r: BatchReport }) {
  const s = seg === 'pre' ? r.pre : r.neu
  return (
    <div className="rp-card">
      <h3 className="rp-h3"><Swatch color={SEG_META[seg].color} />{seg === 'pre' ? '預售產品結構' : '新成屋（0–5 年）產品結構'}</h3>
      <div className="rp-donuts">
        <TypePie seg={seg} s={s} />
        <RoomPie seg={seg} bt="住宅大樓" stats={r.rooms[seg]['住宅大樓']} />
        <RoomPie seg={seg} bt="華廈" stats={r.rooms[seg]['華廈']} />
      </div>
      <p className="rp-foot">類型：占比・平均單價（萬/坪）；房數：平均單價（萬/坪）｜平均總價（萬）。2＋3 房占比不含未標示房數的成交。</p>
    </div>
  )
}

/* ───────── 主元件 ───────── */

export default function ReportView() {
  const [date, setDate] = useState<string | null | undefined>(undefined)
  const [opts, setOpts] = useState<{ print: boolean; version: number | null }>({ print: false, version: null })

  // 網址 ?date= 決定期別、?v= 版本、?print=1 列印版（不用 useSearchParams，免包 Suspense）
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const d = q.get('date')
    const v = q.get('v')
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 掛載後才讀得到網址，只跑一次
    setOpts({ print: q.get('print') === '1', version: v && /^\d{1,4}$/.test(v) ? Number(v) : null })
    setDate(d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null)
  }, [])

  // nonce：「建立報表」完成後 +1，重新讀取（改讀剛產生的凍結版）
  const [nonce, setNonce] = useState(0)
  const { data: r, error, loading } = useReport(date, opts.version, nonce)
  const print = opts.print

  const pickBatch = (d: string) => {
    setOpts(o => ({ ...o, version: null }))
    setDate(d)
    const u = new URL(window.location.href)
    u.searchParams.set('date', d)
    u.searchParams.delete('v')
    window.history.replaceState(null, '', u)
  }

  const ar = r?.archive ?? null
  return (
    <div className="rp" data-ready={r ? 'true' : undefined} data-print={print || undefined} data-archive-version={ar?.version}>
      <style>{CSS}</style>

      <header className="rp-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: 'var(--text-xl)', fontWeight: 700, color: 'var(--text-strong)' }}>
            實價登錄旬報{r && <span className="rp-n">｜{rocDate(r.batch.date)} 批次</span>}
          </h1>
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
            每次匯入（每月 1、11、21 日）一份分析。
            {r && (ar
              ? <>凍結存檔第 <span className="rp-n">{ar.version}</span> 版・產生於 <span className="rp-n">{rocDateTime(ar.generatedAt)}</span>{ar.versions.length > 1 && `（共 ${ar.versions.length} 版，顯示最新）`}</>
              : '即時計算（這期還沒凍結存檔）')}
          </span>
        </div>
        <div className="rp-controls">
          <div className="rp-tabs" role="tablist" aria-label="報告類型">
            <button type="button" role="tab" aria-selected data-on>旬報</button>
            <button type="button" role="tab" aria-selected={false} aria-disabled disabled>月報<small> 規劃中</small></button>
            <button type="button" role="tab" aria-selected={false} aria-disabled disabled>累計戰情<small> 規劃中</small></button>
          </div>
          {r && (
            <select aria-label="期別" className="rp-select" value={r.batch.date} onChange={e => pickBatch(e.target.value)}>
              {r.batches.map((b, i) => (
                <option key={b.date} value={b.date}>
                  {rocDate(b.date)}{i === 0 ? '（最新）' : ''}{b.rescan ? '（補掃舊資料）' : ''}
                </option>
              ))}
            </select>
          )}
          {ar?.pdfUrl
            ? <a className="rp-btn" href={ar.pdfUrl}>下載 PDF</a>
            : <button type="button" className="rp-btn" disabled>下載 PDF<small>（{ar ? 'PDF 產生中' : '尚未存檔'}）</small></button>}
          {r && <BuildButton date={r.batch.date} archived={!!ar} onDone={() => setNonce(n => n + 1)} />}
        </div>
      </header>

      {error && <div className="rp-card" style={{ color: 'var(--negative)' }}>{error}</div>}
      {loading && !error && <div className="rp-card" style={{ color: 'var(--text-faint)', minHeight: 200 }}>報告計算中…（第一次開會花十幾秒）</div>}

      {r && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 'var(--text-xs)' }}>
            <span className="rp-pill">本批收到　成屋 <b className="rp-n">{r.recv.ex}</b>・預售 <b className="rp-n">{r.recv.pre}</b></span>
            {r.recv.land === 0
              ? <span className="rp-pill" data-bad>● 土地 0 筆：疑似這批未匯入，不代表沒有成交</span>
              : <span className="rp-pill">土地 <b className="rp-n">{r.recv.land}</b> 筆</span>}
            <span className="rp-pill">解約 <b className="rp-n">{r.recv.cancel}</b> 筆（開放資料常漏標，只能當下限）</span>
            {r.batch.rescan && <span className="rp-pill" data-warn>這批是補掃舊資料，多為補登件</span>}
            {r.prevDate && <span className="rp-pill">「較上批」比的是 {rocDate(r.prevDate)}</span>}
          </div>

          <nav aria-label="區塊導覽" className="rp-anchors">
            {SECTIONS.map(s => <a key={s.id} href={`#${s.id}`}>{s.label}</a>)}
          </nav>

          {/* 第一排：價格 */}
          <section id="price" aria-label="價格" className="rp-price" style={{ scrollMarginTop: 'calc(var(--nav-h) + 60px)' }}>
            <PriceCard seg="pre" s={r.pre} />
            <GapPill pre={r.pre} neu={r.neu} />
            <PriceCard seg="new" s={r.neu} />
          </section>

          {/* 第二排：圓餅 */}
          <section id="mix" aria-label="產品結構" className="rp-pies" style={{ scrollMarginTop: 'calc(var(--nav-h) + 60px)' }}>
            <MixCard seg="pre" r={r} />
            <MixCard seg="new" r={r} />
          </section>

          {/* 建案雷達：新案＋既有建案異動 */}
          <div id="radar" className="rp-split" style={{ scrollMarginTop: 'calc(var(--nav-h) + 60px)' }}>
            <Section id="radar-new" title="新案雷達" sub={`本批首次揭露 ${r.newProjects.length} 案`}>
              {r.newProjects.length === 0 && <p className="rp-empty">本批沒有首次出現的預售建案</p>}
              {r.newProjects.slice(0, 6).map(p => (
                <div key={`${p.district}-${p.name}`} className="rp-newp">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                    <span style={{ fontSize: 'var(--text-base)', fontWeight: 600, color: 'var(--text-strong)' }}>{p.name}</span>
                    <span style={{ fontSize: 'var(--text-xs)', color: 'var(--brass-400)' }}>{p.district}</span>
                  </div>
                  <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                    {p.bt}・本批 {p.n} 戶・{p.pmin === p.pmax ? `${p.pmin}` : `${p.pmin}–${p.pmax}`} 坪
                  </span>
                  <div style={{ display: 'flex', gap: 18 }}>
                    <span className="rp-n" style={{ color: 'var(--text-strong)' }}>{fmt1(p.avgUp)} <small className="rp-unit">萬/坪</small></span>
                    <span className="rp-n" style={{ color: 'var(--text-strong)' }}>{fmtInt(p.avgTp)} <small className="rp-unit">萬</small></span>
                  </div>
                </div>
              ))}
              {r.newProjects.length > 6 && <p className="rp-empty">另有 {r.newProjects.length - 6} 案，見下方明細</p>}
              <p className="rp-foot">首次揭露＝這批之前從未出現過的「行政區＋建案名」。</p>
            </Section>

            <Section id="radar-chg" title="既有建案異動" sub={`本批 ≥3 戶的 ${r.changes.length} 案`}
              right={<span className="rp-sub" style={{ marginLeft: 0 }}>本批均價偏離本案歷史 ±{CHG_FLAG_PCT}% 才標示{r.changes.some(c => Math.abs(c.diffPct) >= CHG_FLAG_PCT) ? '' : '（本批無）'}</span>}>
              {r.changes.length === 0 ? <p className="rp-empty">本批沒有 3 戶以上的既有建案</p> : (
                <div className="rp-scroll">
                  <table className="rp-table" style={{ minWidth: 520 }}>
                    <thead><tr>
                      <th className="l" style={{ width: '28%' }}>建案</th><th className="l" style={{ width: '12%' }}>行政區</th>
                      <th style={{ width: '12%' }}>本批戶數</th><th style={{ width: '16%' }}>本批均價</th>
                      <th style={{ width: '18%' }}>本案歷史（戶）</th><th style={{ width: '14%' }}>差異</th>
                    </tr></thead>
                    <tbody>
                      {r.changes.map(c => {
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
            </Section>
          </div>

          <Section id="anchor" title="新成屋錨點" sub="屋齡 0–5 年大樓／華廈，本批單價前 5 名（預售定價參考）">
            {r.anchors.length === 0 ? <p className="rp-empty">本批沒有屋齡 0–5 年的大樓或華廈成交</p> : (
              <div className="rp-scroll">
                <table className="rp-table" style={{ minWidth: 620 }}>
                  <thead><tr>
                    <th className="l" style={{ width: '36%' }}>門牌</th><th className="l" style={{ width: '10%' }}>型態</th>
                    <th className="l" style={{ width: '8%' }}>樓層</th><th style={{ width: '8%' }}>屋齡</th><th style={{ width: '10%' }}>坪數</th>
                    <th style={{ width: '16%' }}>單價（萬/坪）</th><th style={{ width: '12%' }}>總價（萬）</th>
                  </tr></thead>
                  <tbody>
                    {r.anchors.map((a, i) => (
                      <tr key={i}>
                        <td className="l">{a.district}{shortAddress(a.address, a.district)}</td><td className="l">{a.bt}</td>
                        <td className="l">{fmtFloor(a.floor)}</td><td className="rp-n">{a.age ?? '—'}</td><td className="rp-n">{fmt1(a.ping)}</td>
                        <td className="rp-n"><Bar value={a.up} max={r.anchors[0].up} color={SEG_META.new.color}>{fmt1(a.up)}</Bar></td>
                        <td className="rp-n">{fmtInt(a.tp)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          <div id="status" className="rp-two" style={{ scrollMarginTop: 'calc(var(--nav-h) + 60px)' }}>
            {r.recv.land === 0 ? (
              <div className="rp-card" data-bad>
                <h2 className="rp-h2" style={{ color: 'var(--negative)' }}>建地雷達：這批沒有土地資料</h2>
                <span style={{ fontSize: 'var(--text-xs)', lineHeight: 1.6 }}>每批通常都有土地成交，0 筆多半是匯入失敗（例如排程連不上內政部網站），不是全市零成交。補匯後本期會重算。</span>
              </div>
            ) : (
              <div className="rp-card">
                <h2 className="rp-h2">建地雷達：本批土地 <span className="rp-n">{r.recv.land}</span> 筆</h2>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
                  逐筆與分區行情見 <a href="/land">土地頁</a>。旬報內的建地明細（住宅區、面積、地坪單價）下一階段加入。
                </span>
              </div>
            )}
            <div className="rp-card">
              <h2 className="rp-h2">解約：本批 <span className="rp-n">{r.recv.cancel}</span> 筆</h2>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
                開放資料常漏標解約，數字只能當下限；各建案解約見 <a href="/projects/cancellations">解約頁</a>。
              </span>
            </div>
          </div>

          <Funnel r={r} />

          <Section id="rows" title="逐筆明細" sub={`${r.rows.length} 筆（新成屋 0–5 年＋預售）`}>
            <DetailTable rows={r.rows} batchDate={r.batch.date} printAll={print} />
          </Section>

          <p style={{ margin: 0, fontSize: 'var(--text-2xs)', color: 'var(--text-faint)' }}>
            資料來源：內政部不動產交易實價查詢服務網｜資料僅供參考，不構成投資建議
          </p>
        </>
      )}
    </div>
  )
}

function Funnel({ r }: { r: BatchReport }) {
  const f = r.funnel
  const g = (k: string) => f[k] ?? 0
  const older = g('mid') + g('old') + g('unk')
  const steps: { label: string; v: string; hi?: boolean }[] = [
    { label: '本批收到成屋', v: String(r.recv.ex) },
    { label: '預售交屋二次申報', v: `−${g('dup')}` },
    { label: '特殊關係', v: `−${g('special')}` },
    { label: '非住宅或無價格', v: `−${g('nonres')}` },
    { label: '補登舊件（交易日 3 個月前）', v: `−${g('late')}` },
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
    <Section id="funnel" title={`成屋怎麼篩到 ${g('new')} 筆`} sub="每一筆只算進第一個符合的原因">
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
  .rp-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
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
  .rp[data-print] .rp-controls, .rp[data-print] .rp-anchors { display: none; }
  @media print {
    body > :not(.tra-page) { display: none !important; }
    .tra-page { padding: 0 !important; }
    .rp { max-width: none; padding: 0; gap: 12px; }
    .rp-controls, .rp-anchors { display: none !important; }
    .rp-card { box-shadow: none; }
    .rp-card:not(#rows), .rp-newp, .rp-funnel div { break-inside: avoid; }
    .rp-scroll { overflow: visible; }
    .rp-table thead { display: table-header-group; }
    .rp-table tr { break-inside: avoid; }
    .rp-table tbody tr:hover td { background: none; }
  }
`
