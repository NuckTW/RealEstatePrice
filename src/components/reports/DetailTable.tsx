'use client'

/**
 * 逐筆明細：本批納入統計的全部成交（新成屋 0–5 年＋預售），前端篩選、排序、分頁、匯出 CSV。
 * 一批約 100–250 筆，整批一次給前端就好，不另開分頁 API。
 */
import { useMemo, useState } from 'react'
import { SEG_META, cleanText, fmt1, fmtFloor, fmtInt, rocDate, shortAddress, type DetailRow, type Seg } from '@/lib/reports'

const PAGE = 25
type SegFilter = 'all' | Seg
type Sort = 'date' | 'up' | 'tp'

const SORTS: { id: Sort; label: string }[] = [
  { id: 'date', label: '交易日 新→舊' },
  { id: 'up', label: '單價 高→低' },
  { id: 'tp', label: '總價 高→低' },
]

function displayName(r: DetailRow): string {
  return r.isProject ? r.name : shortAddress(r.name, r.district)
}

/** 匯出 CSV（加 BOM，Excel 開中文才不會亂碼） */
function downloadCsv(rows: DetailRow[], file: string, area?: string) {
  const head = ['市場', '交易日', '行政區', '建案或門牌', '型態', '樓層', '房', '坪數', '單價(萬/坪)', '總價(萬)', '屋齡']
  const esc = (v: string | number | null) => {
    const s = v == null ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = rows.map(r => [
    SEG_META[r.seg].label, rocDate(r.date), r.district, displayName(r), r.bt, r.floor ? cleanText(r.floor) : '',
    r.rooms ?? '', r.ping ?? '', fmt1(r.up), Math.round(r.tp), r.age ?? '',
  ].map(esc).join(','))
  const blob = new Blob(['\uFEFF' + [head.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${file}${area ? `_${area}` : ''}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

/** file：CSV 檔名（不含副檔名）；dense：列印時縮小列距（月報筆數多）；printAll：PDF 列印版，全部列出、不顯示篩選與分頁；area：單區頁的區名（rows 已篩好，只用在檔名並收起行政區篩選） */
export default function DetailTable({ rows, file, printAll = false, dense = false, area }: { rows: DetailRow[]; file: string; dense?: boolean; printAll?: boolean; area?: string }) {
  const [seg, setSeg] = useState<SegFilter>('all')
  const [district, setDistrict] = useState('')
  const [sort, setSort] = useState<Sort>('date')
  const [page, setPage] = useState(0)

  const counts = useMemo(() => ({
    all: rows.length,
    new: rows.filter(r => r.seg === 'new').length,
    pre: rows.filter(r => r.seg === 'pre').length,
  }), [rows])
  const districts = useMemo(() => [...new Set(rows.map(r => r.district))].sort((a, b) => a.localeCompare(b, 'zh-Hant')), [rows])

  const filtered = useMemo(() => {
    const f = rows.filter(r => (seg === 'all' || r.seg === seg) && (!district || r.district === district))
    const key = (r: DetailRow) => (sort === 'date' ? r.date : sort === 'up' ? r.up : r.tp)
    return [...f].sort((a, b) => {
      const ka = key(a), kb = key(b)
      if (ka === kb) return b.up - a.up
      return ka < kb ? 1 : -1
    })
  }, [rows, seg, district, sort])

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE))
  const cur = Math.min(page, pages - 1)
  const shown = printAll ? filtered : filtered.slice(cur * PAGE, cur * PAGE + PAGE)
  const reset = () => setPage(0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="rp-controls">
        <div role="radiogroup" aria-label="市場" className="rp-seg">
          {(['all', 'new', 'pre'] as SegFilter[]).map(id => (
            <button key={id} type="button" role="radio" aria-checked={seg === id} data-on={seg === id || undefined}
              onClick={() => { setSeg(id); reset() }}>
              {id === 'all' ? '全部' : id === 'new' ? '新成屋' : '預售'} <span className="rp-n">{counts[id]}</span>
            </button>
          ))}
        </div>
        {!area && (
          <select aria-label="行政區" className="rp-select" value={district} onChange={e => { setDistrict(e.target.value); reset() }}>
            <option value="">全部行政區</option>
            {districts.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        )}
        <select aria-label="排序" className="rp-select" value={sort} onChange={e => { setSort(e.target.value as Sort); reset() }}>
          {SORTS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <button type="button" className="rp-btn" style={{ marginLeft: 'auto' }} onClick={() => downloadCsv(filtered, file, area)}>
          下載 CSV（{filtered.length} 筆）
        </button>
      </div>

      <div className="rp-scroll">
        <table className={`rp-table${dense ? ' rp-dense' : ''}`} style={{ minWidth: 860 }}>
          <thead>
            <tr>
              <th className="l">市場</th><th className="l">交易日</th><th className="l">行政區</th><th className="l">建案／門牌</th>
              <th className="l">型態</th><th className="l">樓層</th><th>房</th><th>坪數</th><th>單價</th><th>總價</th><th>屋齡</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(r => (
              <tr key={r.id}>
                <td className="l" style={{ color: SEG_META[r.seg].tint }}>{SEG_META[r.seg].label}</td>
                <td className="l rp-n">{rocDate(r.date)}</td>
                <td className="l">{r.district}</td>
                <td className="l wrap">{displayName(r)}</td>
                <td className="l">{r.bt}</td>
                <td className="l">{fmtFloor(r.floor)}</td>
                <td className="rp-n">{r.rooms ? r.rooms : '—'}</td>
                <td className="rp-n">{fmt1(r.ping)}</td>
                <td className="rp-n">{fmt1(r.up)}</td>
                <td className="rp-n">{fmtInt(r.tp)}</td>
                <td className="rp-n" style={{ color: r.age == null ? 'var(--text-faint)' : undefined }}>{r.age ?? '—'}</td>
              </tr>
            ))}
            {!shown.length && (
              <tr><td className="l" colSpan={11} style={{ color: 'var(--text-faint)', padding: 16 }}>沒有符合條件的成交</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
        <span>單價：萬/坪（官方單價，已扣車位）・總價：萬・坪數已扣車位</span>
        {pages > 1 && !printAll && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="rp-btn" disabled={cur === 0} onClick={() => setPage(cur - 1)}>上一頁</button>
            <span className="rp-n">{cur + 1} / {pages}</span>
            <button type="button" className="rp-btn" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>下一頁</button>
          </div>
        )}
      </div>
    </div>
  )
}
