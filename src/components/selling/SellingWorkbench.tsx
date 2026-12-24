'use client'

import Link from 'next/link'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import BottomSheet, { type SheetSnap } from '@/components/shell/BottomSheet'
import MapSwitch from '@/components/map/MapSwitch'
import { inBounds, type Bounds } from '@/components/map/types'
import { useIsMobile } from '@/hooks/useIsMobile'
import {
  BUILD_META, CONFIDENCE_META, DEFAULT_STATUSES, MAP_STATUSES, PRECISION_META, STATUS_META, readablePeriod, rocDay, soldOf,
  type BuildStatus, type SellingProject, type SellingStatus,
} from '@/lib/selling'
import SellingMap, { type LatLon } from './SellingMap'
import ReviewBox from './ReviewBox'

const LIST_PAGE = 60
const TAINAN_CENTER: LatLon = { lat: 23.05, lon: 120.24 }
type CheckFilter = 'all' | 'recheck' | 'unreviewed' | 'reviewed'

/** 最近一次有銷售跡象的日期（清單排序用） */
const lastSign = (p: SellingProject) => [p.last_presale_date, p.last_first_sale, p.declare_date].filter(Boolean).sort().pop() ?? ''
const norm = (s: string) => s.normalize('NFKC').replace(/台/g, '臺').toLowerCase()

export default function SellingWorkbench() {
  const isMobile = useIsMobile()

  /* ── 資料 ── */
  const [data, setData] = useState<{ projects: SellingProject[]; updatedAt: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/selling', { cache: 'no-store' })
      const j = await res.json()
      if (!res.ok) throw new Error(j.error ?? '查詢失敗')
      setData(j); setError(null)
    } catch (e) { setError(e instanceof Error ? e.message : '查詢失敗') }
  }, [])
  // eslint-disable-next-line react-hooks/set-state-in-effect -- 掛載時抓一次資料
  useEffect(() => { void load() }, [load])

  /* ── 篩選 ── */
  const [statuses, setStatuses] = useState<Set<SellingStatus>>(() => new Set(DEFAULT_STATUSES))
  const [district, setDistrict] = useState('')
  const [build, setBuild] = useState<'' | BuildStatus>('')
  const [check, setCheck] = useState<CheckFilter>('all')
  const [q, setQ] = useState('')

  const all = useMemo(() => data?.projects ?? [], [data])
  const districts = useMemo(() => [...new Set(all.map(p => p.district))].sort((a, b) => a.localeCompare(b, 'zh-Hant')), [all])
  // 狀態以外的條件先套，狀態按鈕上的案數才會跟著行政區等條件變
  const base = useMemo(() => {
    const kw = norm(q.trim())
    return all.filter(p =>
      (!district || p.district === district) && (!build || p.build_status === build) &&
      (check === 'all' || (check === 'recheck' ? !!p.recheck : check === 'reviewed' ? !!p.review?.status : !p.review?.status)) &&
      (!kw || norm(`${p.project_name} ${p.builder ?? ''} ${p.address ?? ''}`).includes(kw)))
  }, [all, district, build, check, q])
  const counts = useMemo(() => {
    const m = new Map<SellingStatus, number>()
    for (const p of base) m.set(p.status, (m.get(p.status) ?? 0) + 1)
    return m
  }, [base])
  const shown = useMemo(() => base.filter(p => statuses.has(p.status)), [base, statuses])
  const toggle = (s: SellingStatus) => setStatuses(prev => {
    const next = new Set(prev)
    if (next.has(s)) next.delete(s); else next.add(s)
    return next
  })

  /* ── 選取、位置調整 ── */
  const [bounds, setBounds] = useState<Bounds | null>(null)
  /** 清單用的範圍：看單案時不跟著地圖變，回清單才接得回原本的位置 */
  const [listBounds, setListBounds] = useState<Bounds | null>(null)
  const [limit, setLimit] = useState(LIST_PAGE)
  const [selKey, setSelKey] = useState<string | null>(null)
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [draft, setDraft] = useState<LatLon | null>(null)
  const [snap, setSnap] = useState<SheetSnap>('peek')
  const selected = selKey ? all.find(p => p.project_key === selKey) ?? null : null
  const pick = (key: string, fly: boolean) => {
    if (draft) return            // 調整位置中：避免點到別案就把草稿丟掉
    setSelKey(key)
    if (fly) setNonce(n => n + 1)
    if (isMobile) setSnap('half')
  }
  const editPosition = (on: boolean) => {
    if (!on) { setDraft(null); return }
    const c = bounds ? { lat: (bounds.south + bounds.north) / 2, lon: (bounds.west + bounds.east) / 2 } : TAINAN_CENTER
    setDraft(selected?.lat != null && selected.lon != null ? { lat: selected.lat, lon: selected.lon } : c)
    if (isMobile) setSnap('peek')
  }
  // 地圖上要畫的：篩選結果，加上被選取但被篩掉的那一案
  const mapProjects = useMemo(
    () => (selected && !shown.some(p => p.project_key === selected.project_key) ? [...shown, selected] : shown),
    [shown, selected])

  const inView = useMemo(
    () => shown.filter(p => p.lat != null && p.lon != null && (!listBounds || inBounds({ lat: p.lat, lon: p.lon }, listBounds)))
      .sort((a, b) => MAP_STATUSES.indexOf(a.status) - MAP_STATUSES.indexOf(b.status) || (lastSign(a) < lastSign(b) ? 1 : -1)),
    [shown, listBounds])
  const noLoc = useMemo(() => shown.filter(p => p.lat == null), [shown])

  /* 點開一案時從頂端看起，回清單時回到剛才捲到的位置（桌機右欄與手機面板都適用） */
  const panelRef = useRef<HTMLDivElement>(null)
  const listTop = useRef(0)
  const scroller = () => panelRef.current?.parentElement ?? null
  useLayoutEffect(() => {
    const el = scroller()
    if (!el) return
    el.scrollTop = selKey ? 0 : listTop.current
    if (selKey) return
    const save = () => { listTop.current = el.scrollTop }
    el.addEventListener('scroll', save, { passive: true })
    return () => el.removeEventListener('scroll', save)
  }, [selKey, isMobile])

  const content = selected
    ? <Detail key={selected.project_key} p={selected} draft={draft} onBack={() => { setSelKey(null); setDraft(null) }}
        onFly={() => setNonce(n => n + 1)} onEdit={editPosition} onSaved={load} />
    : <ListPanel inView={inView} noLoc={noLoc} total={shown.length} loading={!data && !error} updatedAt={data?.updatedAt ?? null}
        limit={limit} onMore={() => setLimit(l => l + LIST_PAGE)} onPick={k => pick(k, true)} onHover={setHoverKey} />
  const panel = <div ref={panelRef}>{content}</div>

  return (
    <div style={{ height: 'calc(100dvh - var(--nav-h) - var(--tabbar-h))', display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'minmax(0, 3fr) minmax(360px, 2fr)' }}>
      <h1 className="sw-sr">在售建案地圖</h1>
      <div style={{ position: 'relative', minHeight: 0, minWidth: 0 }}>
        <SellingMap projects={mapProjects} loading={!data && !error} covered={isMobile ? 0.52 : 0} selectedKey={selKey} hoverKey={hoverKey} focusNonce={nonce}
          draft={draft} onDraft={setDraft} onSelect={k => pick(k, false)} onViewportChange={b => { setBounds(b); if (!selKey) setListBounds(b) }} />

        <div className="sw-tools">
          <div className="sw-line">
            <MapSwitch active="selling" />
            <input type="search" className="sw-search" value={q} onChange={e => setQ(e.target.value)} placeholder="搜尋建案、建商、路名" aria-label="搜尋建案、建商、路名" />
            <select className="sw-select" value={district} onChange={e => setDistrict(e.target.value)} aria-label="行政區">
              <option value="">全部行政區</option>
              {districts.map(d => <option key={d}>{d}</option>)}
            </select>
            <select className="sw-select" value={build} onChange={e => setBuild(e.target.value as '' | BuildStatus)} aria-label="工程狀態">
              <option value="">工程狀態不限</option>
              <option value="completed">已完工</option>
              <option value="started">已申報開工</option>
              <option value="unknown">開工與否未知</option>
            </select>
            <select className="sw-select" value={check} onChange={e => setCheck(e.target.value as CheckFilter)} aria-label="人工確認">
              <option value="all">確認狀態不限</option>
              <option value="recheck">需要重新確認</option>
              <option value="unreviewed">還沒確認</option>
              <option value="reviewed">已確認</option>
            </select>
          </div>
          <div className="sw-line" role="group" aria-label="銷售狀態">
            {MAP_STATUSES.map(s => (
              <button key={s} type="button" className="sw-chip" aria-pressed={statuses.has(s)} data-on={statuses.has(s) || undefined}
                title={STATUS_META[s].desc} onClick={() => toggle(s)}>
                <i style={{ background: STATUS_META[s].color }} />{STATUS_META[s].label}<b>{counts.get(s) ?? 0}</b>
              </button>
            ))}
          </div>
          {error && <div role="alert" className="sw-error">{error}<button type="button" onClick={() => void load()}>重試</button></div>}
        </div>

        <div className="sw-legend">
          <span><i className="sw-solid" />證據足夠或已確認</span>
          <span><i className="sw-hollow" />推估</span>
          <span><b>✓</b>人工確認過</span>
          <span><b style={{ color: 'var(--warning)' }}>!</b>需重新確認</span>
        </div>

        {isMobile && <BottomSheet snap={snap} onSnapChange={setSnap}>{panel}</BottomSheet>}
      </div>
      {!isMobile && <aside aria-label="建案資訊" style={{ minHeight: 0, overflowY: 'auto', borderLeft: '1px solid var(--border-card)', background: 'var(--bg-app)' }}>{panel}</aside>}
      <style>{CSS}</style>
    </div>
  )
}

/* ── 清單 ─────────────────────────────────────────────── */

function StatusTag({ s }: { s: SellingStatus }) {
  return <span className="sw-tag"><i style={{ background: STATUS_META[s].color }} />{STATUS_META[s].label}</span>
}

function Row({ p, onPick, onHover }: { p: SellingProject; onPick: (k: string) => void; onHover: (k: string | null) => void }) {
  return (
    <button type="button" className="sw-row" onClick={() => onPick(p.project_key)}
      onMouseEnter={() => onHover(p.project_key)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(p.project_key)} onBlur={() => onHover(null)}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span className="sw-name">{p.project_name}{p.review?.status && !p.recheck && <em title="人工確認過"> ✓</em>}</span>
        <span className="sw-meta"><StatusTag s={p.status} />{p.district}{p.building_type ? `・${p.building_type.replace(/\(.*\)/, '')}` : ''}</span>
        <span className="sw-reason" data-warn={p.recheck ? true : undefined}>{p.recheck ? `需重新確認：${p.recheck}` : p.auto_reason}</span>
      </span>
      <span className="sw-num">
        <b>{p.unit_price != null ? p.unit_price.toFixed(1) : '—'}</b>
        <small>{p.total_units ? `${Math.min(soldOf(p), p.total_units)}/${p.total_units} 戶` : soldOf(p) ? `售 ${soldOf(p)} 戶` : ''}</small>
      </span>
    </button>
  )
}

function ListPanel({ inView, noLoc, total, loading, updatedAt, limit, onMore, onPick, onHover }: {
  inView: SellingProject[]; noLoc: SellingProject[]; total: number; loading: boolean; updatedAt: string | null
  limit: number; onMore: () => void
  onPick: (k: string) => void; onHover: (k: string | null) => void
}) {
  return (
    <div>
      <header className="sw-head">
        <h2>目前範圍 {inView.length} 案</h2>
        <span>篩選後全市 {total} 案{updatedAt ? `・${rocDay(updatedAt)} 計算` : ''}</span>
      </header>
      <div style={{ padding: '4px 12px 16px' }}>
        {!inView.length && !loading && <p className="sw-empty">這個範圍沒有符合條件的建案，移動地圖或放寬篩選試試。</p>}
        {inView.length > 0 && <div className="sw-cols"><span>建案</span><span>單價 萬/坪・售出</span></div>}
        {inView.slice(0, limit).map(p => <Row key={p.project_key} p={p} onPick={onPick} onHover={onHover} />)}
        {inView.length > limit && <button type="button" className="sw-more" onClick={onMore}>顯示更多（還有 {inView.length - limit} 案）</button>}
        {noLoc.length > 0 && (
          <>
            <h3 className="sw-sub">沒有位置的建案（{noLoc.length}）</h3>
            {noLoc.map(p => <Row key={p.project_key} p={p} onPick={onPick} onHover={onHover} />)}
          </>
        )}
        <p className="sw-note">
          由內政部預售屋備查清單、實價登錄與建照資料推估，不是官方銷售狀態。成交申報約晚 1～3 個月；戶數含地主戶與保留戶。
          新成屋是用「該戶第一次成交」推估建商首售，可能混到屋主轉售。沒有辦過預售備查的先建後售案，目前還沒收進來。僅供參考，不構成投資建議。
        </p>
      </div>
    </div>
  )
}

/* ── 單案 ─────────────────────────────────────────────── */

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="sw-fact"><dt>{label}</dt><dd>{children}</dd></div>
}

function Detail({ p, draft, onBack, onFly, onEdit, onSaved }: {
  p: SellingProject; draft: LatLon | null; onBack: () => void; onFly: () => void; onEdit: (on: boolean) => void; onSaved: () => Promise<void>
}) {
  const sold = soldOf(p)
  const permits = p.permit_nos.length > 2 ? `${p.permit_nos[0]} 等 ${p.permit_nos.length} 張` : p.permit_nos.join('、')
  return (
    <div>
      <header className="sw-head sw-head-d">
        <button type="button" className="sw-back" onClick={onBack} aria-label="回清單">←</button>
        <div style={{ minWidth: 0 }}>
          <h2>{p.project_name}</h2>
          <span>{p.district}{p.address ? `・${p.address}` : ''}</span>
        </div>
      </header>
      <div style={{ padding: '12px 16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <StatusTag s={p.status} />
            <span className="sw-dim">{p.review?.status ? '人工確認' : `程式推估・信心${CONFIDENCE_META[p.confidence]}`}</span>
          </div>
          <p className="sw-why">{p.auto_reason}</p>
        </div>

        <dl className="sw-facts">
          <Fact label="已申報售出">{p.total_units ? `${Math.min(sold, p.total_units)} / ${p.total_units} 戶` : `${sold} 戶（備查戶數不明）`}</Fact>
          <Fact label="成交均價">{p.unit_price != null ? `${p.unit_price.toFixed(1)} 萬/坪` : '—'}</Fact>
          <Fact label="最近預售成交">{rocDay(p.last_presale_date)}</Fact>
          <Fact label="解約">{p.cancel_count ? `${p.cancel_count} 筆` : '無'}</Fact>
          {p.first_reg_date && <Fact label="完工後推估首售">{p.first_sales_after ? `${p.first_sales_after} 戶（最近 ${rocDay(p.last_first_sale)}）` : '無'}</Fact>}
          <Fact label="備查日期">{rocDay(p.declare_date)}</Fact>
          <Fact label="工程狀態">{BUILD_META[p.build_status]}</Fact>
          <Fact label="建照">{permits || '—'}</Fact>
          <Fact label="發照日">{rocDay(p.permit_date)}</Fact>
          {p.started_on && <Fact label="申報開工日">{rocDay(p.started_on)}</Fact>}
          {p.first_reg_date && <Fact label="完工登記日">{rocDay(p.first_reg_date)}</Fact>}
          <Fact label="起造人">{p.builder ?? '—'}</Fact>
          <Fact label="型態">{p.building_type ?? '—'}</Fact>
          <Fact label="基地">{p.land_lots ?? '—'}</Fact>
          <Fact label="位置">{p.loc_precision ? PRECISION_META[p.loc_precision] : '還沒有位置'}</Fact>
          {readablePeriod(p.selling_period) && <div className="sw-fact sw-wide"><dt>備查的銷售期間</dt><dd>{readablePeriod(p.selling_period)}</dd></div>}
        </dl>

        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          {p.lat != null && <button type="button" className="sw-link" onClick={onFly}>在地圖上定位</button>}
          {p.tx_name && <Link className="sw-link" href={`/projects?projects=${encodeURIComponent(p.tx_name)}`}>看成交與建案比較 →</Link>}
        </div>

        <ReviewBox p={p} draft={draft} onEdit={onEdit} onSaved={onSaved} />
      </div>
    </div>
  )
}

const CSS = `
  .sw-sr { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
  .sw-tools { position:absolute; top:12px; left:12px; right:12px; z-index:1050; display:flex; flex-direction:column; gap:8px; pointer-events:none; }
  .sw-line { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  .sw-line > *, .sw-error { pointer-events:auto; }
  .sw-search, .sw-select { height:38px; border-radius:var(--radius-lg); border:1px solid var(--border-control); background:var(--surface-overlay);
    color:var(--text-default); font-size:var(--text-xs); font-family:var(--font-sans); box-shadow:var(--shadow-pop); }
  .sw-search { flex:1 1 96px; max-width:260px; min-width:0; padding:0 14px; }
  .sw-select { padding:0 8px; }
  .sw-chip { display:inline-flex; align-items:center; gap:6px; height:32px; padding:0 12px; border-radius:999px; border:1px solid var(--border-control);
    background:var(--surface-overlay); color:var(--text-muted); font-size:var(--text-xs); font-family:var(--font-sans); cursor:pointer; box-shadow:var(--shadow-pop); white-space:nowrap; }
  .sw-chip i, .sw-tag i { width:9px; height:9px; border-radius:50%; flex-shrink:0; }
  .sw-chip i { opacity:.35; }
  .sw-chip b { font-family:var(--font-mono); font-weight:600; }
  .sw-chip[data-on] { color:var(--text-strong); border-color:var(--accent); font-weight:var(--weight-semibold); }
  .sw-chip[data-on] i { opacity:1; }
  .sw-error { align-self:flex-start; display:flex; gap:10px; align-items:center; padding:6px 12px; border-radius:var(--radius-md); background:var(--surface-overlay);
    border:1px solid var(--negative); color:var(--negative); font-size:var(--text-xs); }
  .sw-error button { border:none; background:none; color:var(--accent-tint); cursor:pointer; font-size:var(--text-xs); font-family:var(--font-sans); }
  .sw-legend { position:absolute; left:12px; bottom:12px; z-index:1000; display:flex; gap:12px; flex-wrap:wrap; padding:6px 10px; border-radius:var(--radius-md); max-width:calc(100% - 80px);
    background:var(--surface-overlay); border:1px solid var(--border-control); box-shadow:var(--shadow-pop); font-size:var(--text-2xs); color:var(--text-muted); }
  .sw-legend span { display:inline-flex; align-items:center; gap:5px; }
  .sw-legend i { width:11px; height:11px; border-radius:50%; border:2px solid var(--text-muted); }
  .sw-solid { background:var(--text-muted); }
  .sw-head { position:sticky; top:0; z-index:2; padding:12px 16px; background:var(--bg-app); border-bottom:1px solid var(--border-card); }
  .sw-head h2 { margin:0; font-size:var(--text-lg); font-weight:var(--weight-semibold); color:var(--text-strong); overflow-wrap:anywhere; }
  .sw-head span { font-size:var(--text-2xs); color:var(--text-muted); }
  .sw-head-d { display:flex; gap:10px; align-items:flex-start; }
  .sw-back { width:34px; height:34px; flex-shrink:0; border-radius:var(--radius-md); border:1px solid var(--border-control); background:var(--surface-control); color:var(--text-default); cursor:pointer; font-size:var(--text-base); }
  .sw-cols { display:flex; justify-content:space-between; padding:6px 8px 2px; font-size:var(--text-3xs); color:var(--text-muted); }
  .sw-row { display:flex; gap:10px; align-items:flex-start; width:100%; padding:10px 8px; border:none; border-bottom:1px solid var(--border-card); background:transparent;
    cursor:pointer; text-align:left; font-family:var(--font-sans); color:var(--text-default); }
  .sw-row:hover, .sw-row:focus-visible { background:var(--accent-wash); outline:none; }
  .sw-name { display:block; font-size:var(--text-sm); font-weight:var(--weight-semibold); color:var(--text-strong); overflow-wrap:anywhere; }
  .sw-name em { font-style:normal; color:var(--positive); }
  .sw-meta { display:flex; gap:8px; align-items:center; font-size:var(--text-2xs); color:var(--text-muted); margin-top:2px; flex-wrap:wrap; }
  .sw-reason { display:block; font-size:var(--text-2xs); color:var(--text-muted); margin-top:2px; line-height:1.5; }
  .sw-reason[data-warn] { color:var(--negative); }
  .sw-tag { display:inline-flex; gap:5px; align-items:center; font-size:var(--text-2xs); color:var(--text-default); font-weight:var(--weight-semibold); }
  .sw-num { text-align:right; flex-shrink:0; }
  .sw-num b { display:block; font-family:var(--font-mono); font-size:var(--text-sm); color:var(--text-strong); font-variant-numeric:tabular-nums; }
  .sw-num small { font-size:var(--text-2xs); color:var(--text-muted); font-variant-numeric:tabular-nums; }
  .sw-more { width:100%; margin-top:8px; height:36px; border-radius:var(--radius-md); border:1px dashed var(--border-strong); background:transparent; color:var(--text-muted);
    cursor:pointer; font-size:var(--text-xs); font-family:var(--font-sans); }
  .sw-sub { margin:18px 8px 4px; font-size:var(--text-xs); color:var(--text-strong); }
  .sw-note, .sw-empty { margin:14px 8px 0; font-size:var(--text-2xs); line-height:1.7; color:var(--text-muted); }
  .sw-empty { padding:20px 0; text-align:center; font-size:var(--text-xs); }
  .sw-dim { font-size:var(--text-2xs); color:var(--text-muted); }
  .sw-why { margin:6px 0 0; font-size:var(--text-sm); color:var(--text-default); line-height:1.6; }
  .sw-facts { margin:0; display:grid; grid-template-columns:1fr 1fr; gap:10px 16px; }
  .sw-fact { min-width:0; }
  .sw-fact dt { font-size:var(--text-2xs); color:var(--text-muted); }
  .sw-fact dd { margin:1px 0 0; font-size:var(--text-sm); color:var(--text-strong); overflow-wrap:anywhere; }
  .sw-wide { grid-column:1 / -1; }
  .sw-wide dd { font-size:var(--text-xs); color:var(--text-default); }
  .sw-link { padding:0; border:none; background:none; cursor:pointer; text-decoration:none; font-size:var(--text-xs); font-weight:var(--weight-semibold); color:var(--accent-tint); font-family:var(--font-sans); }
  .sw-chip:focus-visible, .sw-search:focus-visible, .sw-select:focus-visible, .sw-link:focus-visible, .sw-back:focus-visible, .sw-more:focus-visible { outline:2px solid var(--focus-ring); outline-offset:2px; }
  @media (max-width: 767px) {
    .sw-legend { display:none; }
    .sw-line { flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; padding-bottom:4px; }
    .sw-line > * { flex-shrink:0; }
    .sw-search { flex:0 0 170px; }
    .sw-search, .sw-select { font-size:16px; }
  }
`
