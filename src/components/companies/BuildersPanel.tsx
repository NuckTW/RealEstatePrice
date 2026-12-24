'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import ProjectsTabs from '@/components/projects/ProjectsTabs'
import CompanyView from './CompanyView'
import { yearRange } from './format'
import type { CompanyDetail, CompanyHit, CompanyRoleFilter } from './types'

const ROLE_CHIPS: { key: CompanyRoleFilter; label: string }[] = [
  { key: 'all',        label: '全部' },
  { key: 'builder',    label: '建設公司' },
  { key: 'contractor', label: '營造廠' },
]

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
            搜尋建設公司或營造廠，看歷年建案、去化、完工後轉手、常合作對象與同品牌公司。也可以輸入建案名反查起造人與承造人。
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
            {listLoading ? '查詢中…' : list?.error ? '查詢失敗，請稍後再試' : debouncedQ ? `找到 ${hits.length} 家` : `案量最多的 ${hits.length} 家`}
          </div>
          {!listLoading && role === 'contractor' && (
            <div className="bd-note">
              {hits.length === 0
                ? '營造廠（承造人）資料尚未匯入。'
                : '承造人來自臺南市工務局施工建案明細表（105–112 年開工）；113 年後領照的預售建案多半還沒有承造人資料。'}
            </div>
          )}
          <ul className="bd-list">
            {hits.map(h => (
              <li key={h.id}>
                <button type="button" className="bd-item" aria-current={selected === h.id || undefined} onClick={() => pick(h.id)}>
                  <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
                    <b className="bd-name">{h.name}</b>
                    <span className="mono" style={{ flexShrink: 0, color: 'var(--text-strong)', fontSize: 'var(--text-xs)' }}>
                      {h.projects > 0 ? `${h.projects} 案` : `${h.batches} 批`}
                    </span>
                  </span>
                  <span className="bd-meta">
                    {h.builderProjects > 0 && <span className="bd-tag">起造 {h.builderProjects}</span>}
                    {h.contractorProjects > 0 && <span className="bd-tag bd-tag-alt">承造 {h.contractorProjects}</span>}
                    {h.batches > 0 && (
                      <span title="105–112 年開工建照批數（含透天、自地自建）">
                        建照 {h.builderBatches > 0 && `起造 ${h.builderBatches}`}{h.builderBatches > 0 && h.contractorBatches > 0 && '・'}{h.contractorBatches > 0 && `承造 ${h.contractorBatches}`} 批
                      </span>
                    )}
                    {h.totalUnits ? <span>{h.totalUnits.toLocaleString()} 戶</span> : null}
                    {h.firstYear && <span>{yearRange(h.firstYear, h.lastYear)} 年</span>}
                    <span>{h.districts.map(d => d.name).join('、')}</span>
                  </span>
                  {h.brand && h.brand.size > 1 && <span className="bd-via">品牌：{h.brand.name}（{h.brand.size} 家）</span>}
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
        資料來源：起造人＝內政部實價登錄「預售屋建案備查」（2021 年 7 月起申報）；承造人與歷年建照＝臺南市工務局「施工建案明細表」
        （政府資料開放授權條款，已下架，取自網頁時光機保存的 105–112 年開工資料，承造人可能於施工期間變更，以主管機關執照存根為準）；
        統編、資本額、營業地址＝財政部稅籍登記。只顯示法人與商號名稱，自然人不顯示姓名。
        品牌依稅籍同營業地址＋名稱首字自動歸併，可能有誤。單價為預售成交中位數（排除特殊關係交易）；工期＝建照核發到第 1 次登記；
        去化＝預售成交戶數 ÷ 備查總戶數（合建地主戶、保留戶不在實價登錄，比例會偏低；最近約 2 個月成交尚未登完）；
        轉手＝完工後成屋轉手中位單價 vs 預售中位單價（排除車位未拆價、店面、預售交屋的二次申報，兩邊各需 5 筆以上）。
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
        .bd-h3 { margin:0; font-size:var(--text-sm); font-weight:600; color:var(--text-strong); display:flex; align-items:baseline; gap:8px; flex-wrap:wrap; }
        .bd-h3-sub { font-size:var(--text-3xs); font-weight:400; color:var(--text-muted); }
        .bd-fine { margin:0; font-size:var(--text-3xs); color:var(--text-faint); line-height:1.6; }
        .bd-link-sub { margin-left:4px; font-size:var(--text-3xs); color:var(--text-faint); font-weight:400; }
        .bd-src { margin-left:4px; padding:0 5px; border-radius:999px; border:1px solid var(--border-card); font-size:var(--text-3xs); color:var(--text-faint); white-space:nowrap; }
        .bd-partners { display:grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap:6px; }
        .bd-partner { display:flex; flex-direction:column; gap:2px; text-align:left; padding:8px 10px; border:1px solid var(--border-card); border-radius:var(--radius-lg);
          background:var(--surface-card); cursor:pointer; font-family:var(--font-sans); min-width:0; }
        .bd-partner:hover { background: var(--surface-hover); }
        .bd-partner .bd-link-sub { margin-left:0; }
        .bd-blist { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; }
        .bd-blist li { display:flex; flex-direction:column; gap:4px; padding:10px 0; border-bottom:1px solid var(--border-card); }
        .bd-blist li:first-child { border-top:1px solid var(--border-card); }
        @media (min-width: 768px) { .bd-blist { display:none; } }
        .bd-caption { caption-side:top; text-align:left; padding:10px 12px 4px; font-size:var(--text-sm); font-weight:600; color:var(--text-strong); }
      `}</style>
    </div>
  )
}
