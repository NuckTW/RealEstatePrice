'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import ProjectsTabs from '@/components/projects/ProjectsTabs'
import { ROLE_LABEL, type CompanyDetail, type CompanyHit, type CompanyProject, type CompanyRoleFilter } from './types'

const ROLE_CHIPS: { key: CompanyRoleFilter; label: string }[] = [
  { key: 'all',        label: '全部' },
  { key: 'builder',    label: '建設公司' },
  { key: 'contractor', label: '營造廠' },
]

/** 'YYYY-MM-DD' 或 'YYYY-MM' → 民國 'YYY/MM' */
function roc(s: string | null): string {
  if (!s || s.length < 7) return '—'
  return `${parseInt(s.slice(0, 4)) - 1911}/${s.slice(5, 7)}`
}
const rocYear = (y: number | null) => (y == null ? '—' : String(y - 1911))
const fmt = (v: number | null, d = 0) => (v == null ? '—' : v.toLocaleString('zh-TW', { maximumFractionDigits: d, minimumFractionDigits: d }))

/** 寫回網址（?q=&role=&c=），保留其他參數 */
function writeUrl(q: string, role: CompanyRoleFilter, id: number | null) {
  const p = new URLSearchParams(window.location.search)
  if (q) p.set('q', q); else p.delete('q')
  if (role !== 'all') p.set('role', role); else p.delete('role')
  if (id) p.set('c', String(id)); else p.delete('c')
  const qs = p.toString()
  window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
}

export default function BuildersPanel() {
  const sp = useSearchParams()
  const [q, setQ] = useState(() => sp.get('q') ?? '')
  const [debouncedQ, setDebouncedQ] = useState(q)
  const [role, setRole] = useState<CompanyRoleFilter>(() => (['builder', 'contractor'].includes(sp.get('role') ?? '') ? sp.get('role') as CompanyRoleFilter : 'all'))
  const [selected, setSelected] = useState<number | null>(() => Number(sp.get('c')) || null)

  // 輸入停 300ms 才查
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300)
    return () => clearTimeout(t)
  }, [q])

  const listKey = `${debouncedQ}|${role}`
  const [list, setList] = useState<{ key: string; hits: CompanyHit[]; error?: boolean } | null>(null)
  useEffect(() => {
    let alive = true
    const qs = new URLSearchParams({ q: debouncedQ, role })
    fetch(`/api/companies?${qs}`)
      .then(r => r.json())
      .then(j => { if (alive) setList({ key: listKey, hits: j.companies ?? [], error: !!j.error }) })
      .catch(() => { if (alive) setList({ key: listKey, hits: [], error: true }) })
    return () => { alive = false }
  }, [debouncedQ, role, listKey])
  const hits = list?.hits ?? []
  const listLoading = list?.key !== listKey

  const [detail, setDetail] = useState<{ id: number; data: CompanyDetail | null } | null>(null)
  useEffect(() => {
    if (!selected) return
    let alive = true
    fetch(`/api/companies/${selected}`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (alive) setDetail({ id: selected, data: j }) })
      .catch(() => { if (alive) setDetail({ id: selected, data: null }) })
    return () => { alive = false }
  }, [selected])
  const detailLoading = !!selected && detail?.id !== selected

  useEffect(() => { writeUrl(debouncedQ, role, selected) }, [debouncedQ, role, selected])

  const pick = (id: number | null) => {
    setSelected(id)
    if (id) window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  return (
    <div style={{ maxWidth: 1400, margin: '0 auto', paddingLeft: 'max(20px, env(safe-area-inset-left, 0px))', paddingRight: 'max(20px, env(safe-area-inset-right, 0px))', paddingBottom: 40 }}>
      <div style={{ padding: '20px 0 12px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <ProjectsTabs />
        <div>
          <h1 style={{ margin: 0, fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', color: 'var(--text-strong)' }}>建商查詢</h1>
          <p style={{ margin: '2px 0 0', fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
            搜尋建設公司或營造廠，看歷年建案、戶數、完工與預售成交。也可以輸入建案名反查起造人。
          </p>
        </div>
      </div>

      <div className="bd-grid">
        {/* ── 左：搜尋與清單（手機選了公司就收起） ── */}
        <section aria-label="公司清單" className={selected ? 'hidden md:flex' : 'flex'} style={{ flexDirection: 'column', gap: 8, minWidth: 0 }}>
          <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="公司名稱或建案名，例：寶隆、春福"
            aria-label="搜尋公司或建案" className="bd-search" />
          <div role="group" aria-label="公司類型" style={{ display: 'flex', gap: 6 }}>
            {ROLE_CHIPS.map(c => (
              <button key={c.key} type="button" onClick={() => setRole(c.key)} className="bd-chip" aria-pressed={role === c.key}>{c.label}</button>
            ))}
          </div>
          <div style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-faint)' }} aria-live="polite">
            {listLoading ? '查詢中…' : list?.error ? '查詢失敗，請稍後再試' : debouncedQ ? `找到 ${hits.length} 家` : `建案數最多的 ${hits.length} 家`}
          </div>
          {!listLoading && role === 'contractor' && hits.length === 0 && (
            <div className="bd-note">營造廠（承造人）資料第二階段建置中：官方沒有可批次下載的承造人資料，會依建照號逐案補登並標示來源。</div>
          )}
          <ul className="bd-list">
            {hits.map(h => (
              <li key={h.id}>
                <button type="button" className="bd-item" aria-current={selected === h.id || undefined} onClick={() => pick(h.id)}>
                  <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
                    <b className="bd-name">{h.name}</b>
                    <span className="mono" style={{ flexShrink: 0, color: 'var(--text-strong)', fontSize: 'var(--text-xs)' }}>{h.projects} 案</span>
                  </span>
                  <span className="bd-meta">
                    {h.builderProjects > 0 && <span className="bd-tag">起造 {h.builderProjects}</span>}
                    {h.contractorProjects > 0 && <span className="bd-tag bd-tag-alt">承造 {h.contractorProjects}</span>}
                    {h.totalUnits ? <span>{h.totalUnits.toLocaleString()} 戶</span> : null}
                    {h.firstYear && <span>{h.firstYear === h.lastYear ? `${rocYear(h.firstYear)} 年` : `${rocYear(h.firstYear)}–${rocYear(h.lastYear)} 年`}</span>}
                    <span>{h.districts.map(d => d.name).join('、')}</span>
                  </span>
                  {h.viaProjects.length > 0 && <span className="bd-via">建案：{h.viaProjects.join('、')}</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>

        {/* ── 右：公司頁 ── */}
        <section aria-label="公司建案" className={selected ? 'block' : 'hidden md:block'} style={{ minWidth: 0 }}>
          {!selected && (
            <div className="bd-empty">從左邊選一家公司，查看歷年建案。</div>
          )}
          {selected && (
            <button type="button" className="bd-back md:hidden" onClick={() => pick(null)}>← 回公司清單</button>
          )}
          {detailLoading && <div className="bd-empty">載入中…</div>}
          {selected && !detailLoading && !detail?.data && <div className="bd-empty">查不到這家公司的資料。</div>}
          {selected && !detailLoading && detail?.data && <CompanyView data={detail.data} onPick={pick} />}
        </section>
      </div>

      <p style={{ marginTop: 20, fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', lineHeight: 1.7 }}>
        資料來源：內政部實價登錄「預售屋建案備查」的起造人（2021 年 7 月起申報的預售建案；更早的建案與成屋社區尚未納入）。
        起造人只顯示法人名稱，自然人起造不顯示姓名。同一品牌常以不同公司名義起造，目前依法人名稱分開列。
        單價為預售成交中位數（排除特殊關係交易）；工期＝建照核發到第 1 次登記。
      </p>

      <style>{`
        .mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
        .bd-grid { display:grid; gap:16px; grid-template-columns: 1fr; align-items:start; }
        @media (min-width: 768px) { .bd-grid { grid-template-columns: minmax(280px, 360px) 1fr; } }
        .bd-search { height:38px; width:100%; padding:0 14px; border-radius:var(--radius-lg); border:1px solid var(--border-control);
          background:var(--surface-card); color:var(--text-default); font-size:var(--text-sm); font-family:var(--font-sans); outline:none; }
        .bd-search:focus { border-color: var(--accent); }
        .bd-chip { height:28px; padding:0 12px; border-radius:999px; border:1px solid var(--border-control); background:var(--surface-card);
          color:var(--text-muted); font-size:var(--text-2xs); font-family:var(--font-sans); cursor:pointer; }
        .bd-chip[aria-pressed="true"] { background:var(--accent-wash); color:var(--accent-tint); border-color:var(--accent-wash-border); font-weight:600; }
        .bd-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:6px; }
        @media (min-width: 768px) { .bd-list { max-height: calc(100vh - 300px); overflow-y:auto; padding-right:2px; } }
        .bd-item { width:100%; text-align:left; display:flex; flex-direction:column; gap:4px; padding:10px 12px; cursor:pointer;
          border:1px solid var(--border-card); border-radius:var(--radius-lg); background:var(--surface-card); font-family:var(--font-sans); color:var(--text-default); }
        .bd-item:hover { background: var(--surface-hover); }
        .bd-item[aria-current] { border-color: var(--accent-wash-border); background: var(--accent-wash); }
        .bd-name { font-size:var(--text-xs); color:var(--text-strong); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .bd-meta { display:flex; flex-wrap:wrap; gap:4px 8px; align-items:center; font-size:var(--text-3xs); color:var(--text-muted); }
        .bd-tag { padding:0 6px; border-radius:999px; background:var(--accent-wash); color:var(--accent-tint); font-weight:600; }
        .bd-tag-alt { background:var(--surface-control); color:var(--text-default); }
        .bd-via { font-size:var(--text-3xs); color:var(--text-faint); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .bd-note { padding:10px 12px; border-radius:var(--radius-lg); border:1px dashed var(--border-strong); font-size:var(--text-2xs); color:var(--text-muted); line-height:1.6; }
        .bd-empty { padding:48px 16px; text-align:center; color:var(--text-faint); font-size:var(--text-sm);
          border:1px dashed var(--border-card); border-radius:var(--radius-xl); }
        .bd-back { margin-bottom:10px; background:none; border:none; padding:0; color:var(--accent-tint); font-size:var(--text-xs); font-weight:600; cursor:pointer; font-family:var(--font-sans); }
        .bd-box { padding:16px; border:1px solid var(--border-card); border-radius:var(--radius-xl); background:var(--surface-card); }
        .bd-kpis { display:grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap:10px; }
        .bd-kpi { display:flex; flex-direction:column; gap:2px; }
        .bd-kpi span { font-size:var(--text-3xs); color:var(--text-faint); }
        .bd-kpi b { font-size:var(--text-lg); color:var(--text-strong); font-family:var(--font-mono); font-variant-numeric:tabular-nums; }
        .bd-kpi small { font-size:var(--text-3xs); color:var(--text-muted); font-weight:400; margin-left:2px; }
        .bd-table { width:100%; border-collapse:collapse; font-size:var(--text-xs); color:var(--text-default); }
        .bd-table th, .bd-table td { padding:9px 10px; text-align:right; border-bottom:1px solid var(--border-card); white-space:nowrap; vertical-align:top; }
        .bd-table thead th { font-weight:500; color:var(--text-muted); font-size:var(--text-2xs); background:var(--surface-card); position:sticky; top:0; }
        .bd-table tbody tr:hover { background: var(--surface-hover); }
        .bd-pname { color:var(--text-strong); font-weight:600; }
        .bd-sub { display:block; font-size:var(--text-3xs); color:var(--text-faint); white-space:normal; max-width:260px; }
        .bd-link { font-size:var(--text-2xs); color:var(--accent-tint); background:none; border:none; padding:0; cursor:pointer; text-decoration:none; font-family:var(--font-sans); font-weight:600; }
        .bd-cards { display:flex; flex-direction:column; gap:8px; }
        @media (min-width: 768px) { .bd-cards { display:none; } }
        .bd-card { padding:12px; border:1px solid var(--border-card); border-radius:var(--radius-lg); background:var(--surface-card); display:flex; flex-direction:column; gap:6px; }
        .bd-done { padding:0 6px; border-radius:999px; border:1px solid var(--border-control); color:var(--text-muted); font-size:var(--text-3xs); }
      `}</style>
    </div>
  )
}

/** 公司頁：摘要 KPI ＋ 歷年建案 */
function CompanyView({ data, onPick }: { data: CompanyDetail; onPick: (id: number) => void }) {
  const { company, summary: s, projects } = data
  const nBuilder = projects.filter(p => p.roles.includes('builder')).length
  const nContractor = projects.filter(p => p.roles.includes('contractor')).length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="bd-box" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 'var(--text-lg)', color: 'var(--text-strong)' }}>{company.name}</h2>
          <div className="bd-meta" style={{ marginTop: 4 }}>
            {nBuilder > 0 && <span className="bd-tag">建設公司・起造 {nBuilder} 案</span>}
            {nContractor > 0 && <span className="bd-tag bd-tag-alt">營造廠・承造 {nContractor} 案</span>}
            {company.capital != null && <span>資本額 {fmt(company.capital / 10000)} 萬</span>}
            {company.establishedOn && <span>設立 {roc(company.establishedOn)}</span>}
          </div>
        </div>
        <div className="bd-kpis">
          <div className="bd-kpi"><span>建案</span><b>{s.projects}<small>案</small></b></div>
          <div className="bd-kpi"><span>總戶數（備查）</span><b>{fmt(s.totalUnits)}<small>戶</small></b></div>
          <div className="bd-kpi"><span>已完工</span><b>{s.completed}<small>/ {s.projects}</small></b></div>
          <div className="bd-kpi"><span>建照年份（民國）</span><b>{s.firstYear ? (s.firstYear === s.lastYear ? rocYear(s.firstYear) : `${rocYear(s.firstYear)}–${rocYear(s.lastYear)}`) : '—'}</b></div>
          <div className="bd-kpi"><span>中位工期</span><b>{s.buildMonthsMedian == null ? '—' : fmt(s.buildMonthsMedian)}<small>{s.buildMonthsMedian == null ? '' : '個月'}</small></b></div>
          <div className="bd-kpi"><span>各案中位單價</span><b>{fmt(s.priceMedianOfProjects, 1)}<small>{s.priceMedianOfProjects == null ? '' : '萬/坪'}</small></b></div>
        </div>
        {s.districts.length > 0 && (
          <div className="bd-meta" aria-label="推案行政區">
            推案區域：{s.districts.map(d => <span key={d.name} className="bd-tag bd-tag-alt">{d.name} {d.count}</span>)}
          </div>
        )}
      </div>

      {/* 桌機：表格 */}
      <div className="hidden md:block bd-box" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="bd-table">
          <thead>
            <tr>
              <th scope="col" style={{ textAlign: 'left' }}>建案</th>
              <th scope="col">行政區</th>
              <th scope="col">戶數</th>
              <th scope="col">建照</th>
              <th scope="col">完工</th>
              <th scope="col">工期</th>
              <th scope="col">中位單價</th>
              <th scope="col">預售成交</th>
              <th scope="col"><span className="sr-only">連結</span></th>
            </tr>
          </thead>
          <tbody>
            {projects.map(p => (
              <tr key={p.name}>
                <td style={{ textAlign: 'left' }}><ProjectNameCell p={p} onPick={onPick} /></td>
                <td>{p.district || '—'}</td>
                <td className="mono">{fmt(p.totalUnits)}</td>
                <td className="mono">{roc(p.permitDate)}</td>
                <td className="mono">{p.firstRegDate ? roc(p.firstRegDate) : <span className="bd-done">興建中</span>}</td>
                <td className="mono">{p.buildMonths == null ? '—' : `${p.buildMonths} 月`}</td>
                <td className="mono">{p.priceMedian == null ? '—' : `${p.priceMedian.toFixed(1)} 萬`}</td>
                <td className="mono">{p.txCount ? `${p.txCount} 筆` : '—'}{p.firstTx && <span className="bd-sub">{roc(p.firstTx)}–{roc(p.lastTx)}</span>}</td>
                <td>{p.txName && <Link className="bd-link" href={`/?project=${encodeURIComponent(p.txName)}`}>地圖 →</Link>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 手機：卡片 */}
      {/* display 寫在 .bd-cards（inline style 會蓋掉 md:hidden） */}
      <div className="bd-cards">
        {projects.map(p => (
          <div key={p.name} className="bd-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <ProjectNameCell p={p} onPick={onPick} />
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <b className="mono" style={{ color: 'var(--text-strong)' }}>{p.priceMedian == null ? '—' : p.priceMedian.toFixed(1)}</b>
                <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>萬/坪</div>
              </div>
            </div>
            <div className="bd-meta">
              <span>{p.district}</span>
              <span>{fmt(p.totalUnits)} 戶</span>
              <span>建照 {roc(p.permitDate)}</span>
              {p.firstRegDate ? <span>完工 {roc(p.firstRegDate)}{p.buildMonths != null ? `（${p.buildMonths} 月）` : ''}</span> : <span className="bd-done">興建中</span>}
              {p.txCount > 0 && <span>成交 {p.txCount} 筆</span>}
              {p.txName && <Link className="bd-link" href={`/?project=${encodeURIComponent(p.txName)}`}>地圖 →</Link>}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/** 建案名稱格：名稱、角色、用途；同案其他公司可點過去 */
function ProjectNameCell({ p, onPick }: { p: CompanyProject; onPick: (id: number) => void }) {
  const roleText = p.roles.map(r => ROLE_LABEL[r] ?? r).join('・')
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span className="bd-pname">{p.name}</span>
      <span className="bd-sub">{roleText}{p.mainUse ? `・${p.mainUse}` : ''}</span>
      {(p.partners.length > 0 || p.individualCoBuilder) && (
        <span className="bd-sub">
          同案：
          {p.partners.map((x, i) => (
            <span key={`${x.id}-${x.role}`}>
              {i > 0 && '、'}
              <button type="button" className="bd-link" onClick={() => onPick(x.id)}>{x.name}</button>
              <span>（{ROLE_LABEL[x.role] ?? x.role}）</span>
            </span>
          ))}
          {p.individualCoBuilder && <span>{p.partners.length ? '、' : ''}個人起造</span>}
        </span>
      )}
    </span>
  )
}
