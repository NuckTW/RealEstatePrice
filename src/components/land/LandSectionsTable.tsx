'use client'

import { useEffect, useMemo, useState } from 'react'
import { ZONE_FILTER_OPTIONS, type LandSectionsResponse } from '@/lib/land'
import { Card, Select, useLandFetch, DISTRICT_OPTIONS, YEAR_OPTIONS, SMALL_N, fmtInt, fmtUnit, rocDate } from './landUi'

export interface SectionFilter {
  district: string
  zone: string
  years: string
  q: string
}

export const DEFAULT_SECTION_FILTER: SectionFilter = { district: '', zone: 'res', years: '3', q: '' }

type SortKey = 'n' | 'p50' | 'last'

/**
 * 地段行情：同一地段的行情交易四分位，點地段把獵地清單切到那個地段
 */
export default function LandSectionsTable({ filter, onChange, onPick }: {
  filter: SectionFilter
  onChange: (f: SectionFilter) => void
  onPick: (section: string, district: string) => void
}) {
  const [sort, setSort] = useState<SortKey>('n')
  const [qInput, setQInput] = useState(filter.q)

  // 關鍵字輸入停 400ms 才查
  useEffect(() => {
    const t = setTimeout(() => { if (qInput !== filter.q) onChange({ ...filter, q: qInput }) }, 400)
    return () => clearTimeout(t)
  }, [qInput]) // eslint-disable-line react-hooks/exhaustive-deps

  const qs = new URLSearchParams(Object.entries(filter).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()
  const { data, error: failed, loading } = useLandFetch<LandSectionsResponse>(`/api/land/sections?${qs}`)

  const rows = useMemo(() => {
    const list = [...(data?.rows ?? [])]
    if (sort === 'p50') list.sort((a, b) => (b.p50 ?? -1) - (a.p50 ?? -1))
    else if (sort === 'last') list.sort((a, b) => (b.lastDate ?? '').localeCompare(a.lastDate ?? ''))
    return list
  }, [data, sort])

  const set = (patch: Partial<SectionFilter>) => onChange({ ...filter, ...patch })
  const th = (k: SortKey, label: string) => (
    <button type="button" data-on={sort === k || undefined} onClick={() => setSort(k)}>{label}{sort === k ? ' ▼' : ''}</button>
  )

  return (
    <Card
      title="地段行情"
      sub={`${data ? rocDate(data.from) : '—'} 起・地坪單價 萬/坪（行情交易）・點地段名稱看逐筆交易`}
      foot={`同一地段可能橫跨重劃區與舊聚落、臨路條件差很多，四分位距（P25–P75）比中位數更值得看。行情交易少於 ${SMALL_N} 筆的地段，中位數僅供參考；最多列 300 個地段。`}
    >
      <div className="ld-filters">
        <Select label="行政區" value={filter.district} onChange={v => set({ district: v })} options={DISTRICT_OPTIONS} allLabel="全市" />
        <Select label="分區" value={filter.zone} onChange={v => set({ zone: v })} options={ZONE_FILTER_OPTIONS} allLabel="全部分區" />
        <Select label="期間" value={filter.years} onChange={v => set({ years: v })} options={YEAR_OPTIONS} />
        <label className="ld-select">
          <span>地段</span>
          <input type="search" value={qInput} maxLength={20} placeholder="輸入地段關鍵字" onChange={e => setQInput(e.target.value)}
            style={{ height: 30, width: 140, padding: '0 8px', borderRadius: 8, border: '1px solid var(--border-control)', background: 'var(--surface-control)', color: 'var(--text-default)', fontSize: 'var(--text-xs)' }} />
        </label>
      </div>

      {failed && <div style={{ padding: 16, color: 'var(--text-faint)', fontSize: 'var(--text-xs)' }}>{failed}</div>}
      {!failed && (
        <div className="ld-scroll" style={{ maxHeight: 520, overflowY: 'auto', opacity: loading ? 0.5 : 1, transition: 'opacity .15s' }}>
          <table className="ld-table">
            <thead style={{ position: 'sticky', top: 0, background: 'var(--surface-card)', zIndex: 1 }}>
              <tr>
                <th className="l">地段</th>
                <th className="l">行政區</th>
                <th>{th('n', '行情筆數')}</th>
                <th>P25</th>
                <th>{th('p50', '中位')}</th>
                <th>P75</th>
                <th>{th('last', '最近一筆')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={`${r.district}|${r.section}`}>
                  <td className="l"><button type="button" className="ld-link" onClick={() => onPick(r.section, r.district)}>{r.section}</button></td>
                  <td className="l" style={{ color: 'var(--text-muted)' }}>{r.district}</td>
                  <td className="num">
                    {fmtInt(r.n)}
                    <span style={{ marginLeft: 4, fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>/ {fmtInt(r.nAll)}</span>
                  </td>
                  <td className="num" style={{ color: 'var(--text-muted)' }}>{r.n >= 4 ? fmtUnit(r.p25) : '—'}</td>
                  <td className="num" style={{ fontWeight: 600, color: r.n < SMALL_N ? 'var(--text-muted)' : undefined }}>{r.n > 0 ? fmtUnit(r.p50) : '—'}</td>
                  <td className="num" style={{ color: 'var(--text-muted)' }}>{r.n >= 4 ? fmtUnit(r.p75) : '—'}</td>
                  <td className="num">
                    {r.lastDate ? <>{fmtUnit(r.lastUnit)}<span style={{ marginLeft: 4, fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>{rocDate(r.lastDate)}</span></> : '—'}
                  </td>
                </tr>
              ))}
              {data && rows.length === 0 && (
                <tr><td colSpan={7} className="l" style={{ padding: 20, color: 'var(--text-faint)' }}>沒有符合條件的地段</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
