'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import CaseDetailPanel from '@/components/CaseDetailPanel'
import { useGlobalFilters } from '@/hooks/useGlobalFilters'
import {
  CANCEL_FROM_LABEL, CANCEL_SOURCE_NOTE, QUICK_CANCEL_DAYS, cancellationsCsv, gapNote, rocYmd, signedPct,
  type CancelListRow, type CancellationsResponse,
} from '@/lib/cancellation'

const PAGE = 200

type SortKey = 'cancel_date' | 'transaction_date' | 'project_name' | 'hold_days' | 'unit_price' | 'total_price' | 'resale_diff_pct'

const COLUMNS: { key: SortKey; label: string; num?: boolean }[] = [
  { key: 'cancel_date',      label: '解約日' },
  { key: 'project_name',     label: '建案' },
  { key: 'transaction_date', label: '簽約日' },
  { key: 'hold_days',        label: '持有',     num: true },
  { key: 'unit_price',       label: '原約單價', num: true },
  { key: 'total_price',      label: '總價(萬)', num: true },
  { key: 'resale_diff_pct',  label: '再售',     num: true },
]

/** 民國年（解約年度篩選用） */
const rocYear = (iso: string | null) => (iso ? Number(iso.slice(0, 4)) - 1911 : null)

const diffColor = (v: number | null) =>
  v == null ? 'var(--text-faint)' : v <= -3 ? 'var(--negative)' : v >= 3 ? 'var(--positive)' : 'var(--text-muted)'

function unitLabel(r: CancelListRow) {
  const parts = [r.floor, r.area != null ? `${r.area}坪` : null, r.rooms ? `${r.rooms}房` : null].filter(Boolean)
  return parts.join('・')
}

/** 依欄位比較；空值一律排最後（不論升降冪） */
function compare(a: CancelListRow, b: CancelListRow, key: SortKey, dir: 1 | -1): number {
  const va = a[key], vb = b[key]
  if (va == null || vb == null) return (va == null ? 1 : 0) - (vb == null ? 1 : 0)
  if (typeof va === 'string' && typeof vb === 'string') return va.localeCompare(vb, 'zh-Hant') * dir
  return (Number(va) - Number(vb)) * dir
}

/**
 * 預售解約名單總表：全部解約件一頁列出，可篩選、排序、下載 CSV；點建案名稱開建案明細。
 * 資料不吃篩選列（數百筆，前端直接篩選）。
 */
export default function CancellationList() {
  const { filters } = useGlobalFilters()
  const [data, setData] = useState<CancellationsResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [q, setQ] = useState('')
  const [district, setDistrict] = useState('')
  const [year, setYear] = useState('')
  const [resoldOnly, setResoldOnly] = useState(false)
  const [hideQuick, setHideQuick] = useState(false)
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'cancel_date', dir: -1 })
  const [limit, setLimit] = useState(PAGE)
  const [detail, setDetail] = useState<{ name: string; district: string } | null>(null)

  useEffect(() => {
    let alive = true
    fetch('/api/cancellations')
      .then(r => r.json())
      .then(j => { if (!alive) return; if (j.error) setFailed(true); else setData(j) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [])

  const all = useMemo(() => data?.rows ?? [], [data])

  // 篩選選項：行政區（附件數）、解約年度
  const districtOpts = useMemo(() => {
    const m = new Map<string, number>()
    all.forEach(r => m.set(r.district, (m.get(r.district) ?? 0) + 1))
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [all])
  const yearOpts = useMemo(
    () => [...new Set(all.map(r => rocYear(r.cancel_date)).filter((y): y is number => y != null))].sort((a, b) => b - a),
    [all],
  )

  const rows = useMemo(() => {
    const kw = q.trim().toLowerCase()
    const list = all.filter(r =>
      (!district || r.district === district) &&
      (!year || String(rocYear(r.cancel_date)) === year) &&
      (!resoldOnly || !!r.resale_date) &&
      (!hideQuick || r.hold_days == null || r.hold_days > QUICK_CANCEL_DAYS) &&
      (!kw || r.project_name.toLowerCase().includes(kw) || (r.unit_number ?? '').toLowerCase().includes(kw) || r.district.includes(kw)))
    return [...list].sort((a, b) => compare(a, b, sort.key, sort.dir) || compare(a, b, 'transaction_date', -1))
  }, [all, q, district, year, resoldOnly, hideQuick, sort])

  const projectCount = useMemo(() => new Set(rows.map(r => `${r.district}|${r.project_name.toLowerCase()}`)).size, [rows])
  const filtered = rows.length !== all.length

  const toggleSort = (key: SortKey) => {
    setSort(s => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'project_name' ? 1 : -1 }))
    setLimit(PAGE)
  }

  const download = () => {
    const blob = new Blob([cancellationsCsv(rows)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const d = new Date()
    a.href = url
    a.download = `預售解約名單_${d.getFullYear() - 1911}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const reset = () => { setQ(''); setDistrict(''); setYear(''); setResoldOnly(false); setHideQuick(false); setLimit(PAGE) }
  const gapText = gapNote(data?.meta.gaps)

  return (
    <div style={{ maxWidth: 1400, margin: '0 auto', paddingLeft: 'max(20px, env(safe-area-inset-left, 0px))', paddingRight: 'max(20px, env(safe-area-inset-right, 0px))', paddingBottom: 40 }}>
      <div style={{ padding: '20px 0 12px' }}>
        <Link href="/projects" className="cl-back">← 建案排行</Link>
        <h1 style={{ margin: '4px 0 0', fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', color: 'var(--text-strong)' }}>預售解約名單</h1>
        <p style={{ margin: '2px 0 0', fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
          實價登錄官網「預售屋解約註記」的全部預售解約件（{CANCEL_FROM_LABEL} 以後簽約）。點建案名稱可看該案的成交與解約明細；全市趨勢見<Link href="/market#cancel" className="cl-inline">市場頁</Link>。
        </p>
      </div>

      {/* 篩選列 */}
      <div className="cl-filters">
        <input type="search" value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE) }} placeholder="搜尋建案、棟號或行政區"
          aria-label="搜尋解約件" className="cl-search" />
        <select value={district} onChange={e => { setDistrict(e.target.value); setLimit(PAGE) }} aria-label="行政區" className="cl-select">
          <option value="">全部行政區</option>
          {districtOpts.map(([d, n]) => <option key={d} value={d}>{d}（{n}）</option>)}
        </select>
        <select value={year} onChange={e => { setYear(e.target.value); setLimit(PAGE) }} aria-label="解約年度" className="cl-select">
          <option value="">全部解約年度</option>
          {yearOpts.map(y => <option key={y} value={y}>{y} 年解約</option>)}
        </select>
        <label className="cl-check">
          <input type="checkbox" checked={resoldOnly} onChange={e => { setResoldOnly(e.target.checked); setLimit(PAGE) }} />只看已再售
        </label>
        <label className="cl-check" title="簽約 30 天內就解約的件，多半是換約、換名或調整車位">
          <input type="checkbox" checked={hideQuick} onChange={e => { setHideQuick(e.target.checked); setLimit(PAGE) }} />排除 {QUICK_CANCEL_DAYS} 天內解約
        </label>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={download} disabled={!rows.length} className="cl-btn">下載 CSV（{rows.length} 筆）</button>
      </div>

      <div style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-faint)', margin: '8px 0 6px', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        {failed ? <span>資料載入失敗，請稍後再試</span>
          : !data ? <span>載入中…</span>
          : <>
              <span>共 <b style={{ color: 'var(--negative)' }}>{rows.length}</b> 筆、{projectCount} 個建案{filtered && `（全部 ${all.length} 筆）`}</span>
              {filtered && <button type="button" onClick={reset} className="cl-reset">清除篩選</button>}
            </>}
      </div>

      {/* 桌機：表格 */}
      <div className="cl-table-wrap">
        <table className="cl-table">
          <thead>
            <tr>
              {COLUMNS.map(c => (
                <th key={c.key} style={{ textAlign: c.num ? 'right' : 'left' }} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => toggleSort(c.key)} data-on={sort.key === c.key || undefined}>
                    {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                  </button>
                </th>
              ))}
              <th style={{ textAlign: 'left' }}>棟號／樓層</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map(r => {
              const quick = r.hold_days != null && r.hold_days <= QUICK_CANCEL_DAYS
              return (
                <tr key={r.serial_number}>
                  <td className="mono" style={{ color: 'var(--negative)' }}>{rocYmd(r.cancel_date)}</td>
                  <td>
                    <button type="button" className="cl-name" onClick={() => setDetail({ name: r.project_name, district: r.district })}>{r.project_name}</button>
                    <div className="cl-sub">{r.district}{r.building_type ? `・${r.building_type.replace(/\(.*\)/, '')}` : ''}</div>
                  </td>
                  <td className="mono">{rocYmd(r.transaction_date)}</td>
                  <td className="mono num">
                    {r.hold_days ?? '—'} 天
                    {quick && <div className="cl-quick">疑似換約</div>}
                  </td>
                  <td className="mono num" style={{ color: 'var(--accent-tint)' }}>{r.unit_price ?? '—'}</td>
                  <td className="mono num">{r.total_price?.toLocaleString() ?? '—'}</td>
                  <td className="num">
                    {r.resale_date
                      ? <>
                          <b className="mono" style={{ color: diffColor(r.resale_diff_pct) }}>{signedPct(r.resale_diff_pct)}</b>
                          <div className="cl-sub mono">{rocYmd(r.resale_date)}・{r.resale_unit_price ?? '—'}</div>
                        </>
                      : <span style={{ color: 'var(--text-faint)' }}>未見再售</span>}
                  </td>
                  <td>
                    <span className="mono" style={{ color: 'var(--accent-tint)', fontWeight: 600 }}>{r.unit_number || '—'}</span>
                    <div className="cl-sub">{unitLabel(r)}</div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* 手機：卡片 */}
      <div className="cl-cards">
        {rows.slice(0, limit).map(r => (
          <div key={r.serial_number} className="cl-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <button type="button" className="cl-name" onClick={() => setDetail({ name: r.project_name, district: r.district })}>{r.project_name}</button>
                <div className="cl-sub">{r.district}・{r.unit_number || '—'}・{unitLabel(r)}</div>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div className="mono" style={{ fontWeight: 700, color: 'var(--text-strong)' }}>{r.unit_price ?? '—'}<span className="cl-sub"> 萬/坪</span></div>
                <div className="cl-sub mono">{r.total_price?.toLocaleString() ?? '—'} 萬</div>
              </div>
            </div>
            <div className="cl-sub mono" style={{ marginTop: 6 }}>
              {rocYmd(r.transaction_date)} → <span style={{ color: 'var(--negative)' }}>{rocYmd(r.cancel_date)}</span>・{r.hold_days ?? '—'} 天
              {r.hold_days != null && r.hold_days <= QUICK_CANCEL_DAYS && <span className="cl-quick" style={{ marginLeft: 6 }}>疑似換約</span>}
            </div>
            <div className="cl-sub" style={{ marginTop: 2 }}>
              {r.resale_date
                ? <>再售 {rocYmd(r.resale_date)}・{r.resale_unit_price ?? '—'} 萬/坪・<b style={{ color: diffColor(r.resale_diff_pct) }}>{signedPct(r.resale_diff_pct)}</b></>
                : '未見再售'}
            </div>
          </div>
        ))}
      </div>

      {rows.length > limit && (
        <button type="button" onClick={() => setLimit(l => l + PAGE)} className="cl-more">顯示更多（還有 {rows.length - limit} 筆）</button>
      )}
      {data && !rows.length && <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--text-faint)', fontSize: 'var(--text-xs)' }}>沒有符合條件的解約件</div>}

      <ul className="cl-notes">
        <li>持有＝簽約到解約的天數；{QUICK_CANCEL_DAYS} 天內就解約的件標「疑似換約」，多半是換約、換名或調整車位，不一定是真的退戶。</li>
        <li>再售＝同一戶（棟號＋樓層）在原簽約日之後的第一筆成交，價差用官方單價（已拆車位）比較；未見再售可能是還沒賣出或尚未揭露。</li>
        <li>{CANCEL_SOURCE_NOTE}下載的 CSV 含官方解約情形原文與申報序號。</li>
        {gapText && <li>⚠ {gapText}</li>}
      </ul>

      <CaseDetailPanel
        open={!!detail}
        caseName={detail?.name ?? ''}
        caseType="presale"
        district={detail?.district ?? ''}
        filters={filters}
        onClose={() => setDetail(null)}
      />

      <style>{`
        .cl-back { font-size: var(--text-2xs); color: var(--text-muted); text-decoration: none; }
        .cl-back:hover { color: var(--accent-tint); }
        .cl-inline { color: var(--accent-tint); text-decoration: none; margin: 0 2px; }
        .cl-filters { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
        .cl-search { height: 34px; width: min(260px, 100%); padding: 0 12px; border-radius: var(--radius-lg); border: 1px solid var(--border-control);
          background: var(--surface-control); color: var(--text-default); font-size: var(--text-xs); font-family: var(--font-sans); }
        .cl-select { height: 34px; padding: 0 10px; border-radius: var(--radius-lg); border: 1px solid var(--border-control);
          background: var(--surface-control); color: var(--text-default); font-size: var(--text-xs); font-family: var(--font-sans); }
        .cl-check { display: inline-flex; align-items: center; gap: 4px; font-size: var(--text-xs); color: var(--text-muted); cursor: pointer; white-space: nowrap; }
        .cl-check input { accent-color: var(--accent); }
        .cl-btn { height: 34px; padding: 0 14px; border-radius: var(--radius-lg); border: 1px solid var(--accent); background: var(--accent-wash);
          color: var(--accent-tint); font-size: var(--text-xs); font-weight: var(--weight-semibold); font-family: var(--font-sans); cursor: pointer; white-space: nowrap; }
        .cl-btn:disabled { opacity: .4; cursor: not-allowed; }
        .cl-reset { border: 0; background: none; padding: 0; color: var(--accent-tint); font-size: var(--text-2xs); cursor: pointer; }
        .cl-table-wrap { overflow-x: auto; border-radius: var(--radius-lg); border: 1px solid var(--border-card); background: var(--surface-card); }
        .cl-table { width: 100%; border-collapse: collapse; font-size: var(--text-xs); }
        .cl-table th { position: sticky; top: 0; background: var(--surface-card); padding: 0 10px; height: 36px; border-bottom: 1px solid var(--border-card);
          font-weight: var(--weight-medium); color: var(--text-faint); white-space: nowrap; font-size: var(--text-2xs); }
        .cl-table th button { border: 0; background: none; padding: 0; font: inherit; color: inherit; cursor: pointer; }
        .cl-table th button[data-on] { color: var(--accent-tint); font-weight: var(--weight-semibold); }
        .cl-table td { padding: 8px 10px; border-bottom: 1px solid var(--border-card); vertical-align: top; color: var(--text-default); white-space: nowrap; }
        .cl-table td.num { text-align: right; }
        .cl-table tbody tr:hover { background: var(--surface-hover); }
        .cl-name { border: 0; background: none; padding: 0; font: inherit; font-weight: var(--weight-semibold); color: var(--text-strong); cursor: pointer; text-align: left; }
        .cl-name:hover { color: var(--accent-tint); text-decoration: underline; }
        .cl-sub { font-size: var(--text-3xs); color: var(--text-faint); margin-top: 2px; }
        .cl-quick { display: inline-block; margin-top: 2px; padding: 0 5px; border-radius: 4px; font-size: var(--text-3xs); font-family: var(--font-sans);
          color: var(--warning); background: color-mix(in srgb, var(--warning) 14%, transparent); }
        .cl-cards { display: none; flex-direction: column; gap: 8px; }
        .cl-card { padding: 10px 12px; border-radius: var(--radius-lg); border: 1px solid var(--border-card); background: var(--surface-card); font-size: var(--text-xs); }
        .cl-more { display: block; margin: 12px auto 0; height: 34px; padding: 0 16px; border-radius: 999px; border: 1px solid var(--border-control);
          background: var(--surface-control); color: var(--text-default); font-size: var(--text-xs); cursor: pointer; }
        .cl-notes { margin: 14px 0 0; padding-left: 18px; font-size: var(--text-3xs); color: var(--text-faint); line-height: 1.7; }
        @media (max-width: 760px) {
          .cl-table-wrap { display: none; }
          .cl-cards { display: flex; }
          .cl-search { width: 100%; }
        }
      `}</style>
    </div>
  )
}
