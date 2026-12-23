'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import {
  CANCEL_DATA_FROM, CANCEL_FROM_LABEL, CANCEL_SOURCE_NOTE, QUICK_CANCEL_DAYS, addDays, gapNote, median, rocYmd,
  signQuarterUnderstated, signedPct,
  type CancellationsResponse,
} from '@/lib/cancellation'
import { quarterOf, quarterRange, quarterStartDate, shiftQuarter } from '@/lib/quarterly'
import type { CancelQuarterPoint, SignQuarterPoint } from './CancellationCharts'

const CancellationCharts = dynamic(() => import('./CancellationCharts'), {
  ssr: false,
  loading: () => <div style={{ height: 320, borderRadius: 'var(--radius-lg)', background: 'var(--surface-card)', opacity: 0.5 }} />,
})

/** 行政區簽約件數低於這個值，解約率標「樣本少」 */
const DISTRICT_SMALL_N = 200

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0)
const nonNull = <T,>(x: T | null | undefined): x is T => x != null

function Kpi({ label, value, unit, foot, tone }: { label: string; value: string; unit?: string; foot?: string; tone?: 'neg' }) {
  return (
    <div className="mcx-kpi">
      <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>{label}</span>
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
        <span style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums',
          color: tone === 'neg' ? 'var(--negative)' : 'var(--text-strong)', lineHeight: 1.1 }}>{value}</span>
        {unit && <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-faint)' }}>{unit}</span>}
      </span>
      {foot && <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>{foot}</span>}
    </div>
  )
}

/**
 * 市場頁「預售解約」：全市（不吃篩選列）。
 * 兩條時間軸分開畫：依解約日（哪一季發生解約）與依簽約季（那一季簽的約後來解約的比例），
 * 官方空窗由資料偵測（不寫死日期），偏低的季另外標示。
 */
export default function MarketCancellations() {
  const [data, setData] = useState<CancellationsResponse | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    fetch('/api/cancellations')
      .then(r => r.json())
      .then(j => { if (!alive) return; if (j.error) setFailed(true); else setData(j) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [])

  const view = useMemo(() => {
    if (!data || !data.rows.length) return null
    const { rows, signed, meta } = data
    const gaps = meta.gaps
    const lastDay = [data.dataTo, meta.lastCancel].filter(nonNull).sort().pop() ?? null

    // ── KPI ──
    const projects = new Set(rows.map(r => `${r.district}|${r.project_name.toLowerCase()}`)).size
    const signedTotal = sum(signed.map(c => c.signed))
    const cancelTotal = sum(signed.map(c => c.cancels))
    const resold = rows.filter(r => r.resale_date)
    const kpi = {
      total: rows.length,
      projects,
      rate: signedTotal ? (cancelTotal / signedTotal) * 100 : null,
      signedTotal,
      medianHold: median(rows.map(r => r.hold_days).filter(nonNull)),
      quick: rows.filter(r => r.hold_days != null && r.hold_days <= QUICK_CANCEL_DAYS).length,
      resold: resold.length,
      medianDiff: median(resold.map(r => r.resale_diff_pct).filter(nonNull)),
    }

    // ── 依解約日 ──
    const cancelDates = rows.map(r => r.cancel_date).filter(nonNull).sort()
    const byCancel: CancelQuarterPoint[] = cancelDates.length
      ? quarterRange(quarterOf(cancelDates[0]), quarterOf(lastDay ?? cancelDates[cancelDates.length - 1])).map(q => {
          const qStart = quarterStartDate(q)
          const qEnd = addDays(quarterStartDate(shiftQuarter(q, 1)), -1)
          // 整季都落在空窗裡（空窗的 from/to 是空窗前後最近一筆解約日，不含）→ 沒資料，不畫成 0
          const noData = gaps.some(g => g.from < qStart && g.to > qEnd)
          const inQ = rows.filter(r => r.cancel_date && r.cancel_date >= qStart && r.cancel_date <= qEnd)
          const quick = inQ.filter(r => r.hold_days != null && r.hold_days <= QUICK_CANCEL_DAYS).length
          return {
            q, noData,
            quick: noData ? null : quick,
            other: noData ? null : inQ.length - quick,
            partial: !!lastDay && lastDay < qEnd,
          }
        })
      : []

    // ── 依簽約季 ──
    const lastQ = quarterOf(data.dataTo ?? cancelDates[cancelDates.length - 1] ?? CANCEL_DATA_FROM)
    const bySign: SignQuarterPoint[] = quarterRange(quarterOf(CANCEL_DATA_FROM), lastQ).map(q => {
      const cells = signed.filter(c => c.q === q)
      const s = sum(cells.map(c => c.signed)), n = sum(cells.map(c => c.cancels))
      const qStart = quarterStartDate(q)
      const rate = s ? Math.round((n / s) * 10000) / 100 : null
      // 資料起點若在季中（該季只含起點以後的簽約）也算偏低
      const understated = qStart < CANCEL_DATA_FROM || signQuarterUnderstated(qStart, gaps, data.dataTo)
      return { q, signed: s, cancels: n, rate, understated, rateSolid: understated ? null : rate, rateDash: understated ? rate : null }
    })
    // 實線與虛線的交界：可信那一季也給虛線一個點，線才接得起來
    bySign.forEach((r, i) => {
      const prev = bySign[i - 1], next = bySign[i + 1]
      if (!r.understated && ((prev && prev.understated) || (next && next.understated))) r.rateDash = r.rate
    })
    let recentFrom: string | null = null
    for (let i = bySign.length - 1; i >= 0 && bySign[i].understated; i--) recentFrom = bySign[i].q

    // ── 行政區 ──
    const byDistrict = new Map<string, { signed: number; cancels: number; projects: Set<string> }>()
    for (const c of signed) {
      const d = byDistrict.get(c.district) ?? { signed: 0, cancels: 0, projects: new Set<string>() }
      d.signed += c.signed; d.cancels += c.cancels
      byDistrict.set(c.district, d)
    }
    for (const r of rows) byDistrict.get(r.district)?.projects.add(r.project_name.toLowerCase())
    const districts = [...byDistrict.entries()]
      .filter(([, d]) => d.cancels > 0)
      .map(([name, d]) => ({ name, ...d, projects: d.projects.size, rate: d.signed ? (d.cancels / d.signed) * 100 : null }))
      .sort((a, b) => b.cancels - a.cancels || (b.rate ?? 0) - (a.rate ?? 0))

    return { kpi, byCancel, bySign, recentFrom, districts, gapText: gapNote(gaps), meta }
  }, [data])

  if (failed) return <div style={{ padding: 24, color: 'var(--text-faint)' }}>資料載入失敗，請稍後再試</div>
  if (!data) return <div role="status" aria-label="載入中" style={{ height: 180, borderRadius: 'var(--radius-lg)', background: 'var(--surface-card)', opacity: 0.5 }} />
  if (!view) return <div style={{ padding: 24, color: 'var(--text-faint)' }}>目前沒有解約資料</div>

  const { kpi, districts } = view
  const maxCancels = Math.max(1, ...districts.map(d => d.cancels))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="mcx-kpis">
        <Kpi label="解約件數" value={kpi.total.toLocaleString()} unit="件" tone="neg"
          foot={`解約日 ${rocYmd(view.meta.firstCancel)}～${rocYmd(view.meta.lastCancel)}`} />
        <Kpi label="有解約的建案" value={kpi.projects.toLocaleString()} unit="案" />
        <Kpi label="整體解約率" value={kpi.rate == null ? '—' : kpi.rate.toFixed(2)} unit="%"
          foot={`${CANCEL_FROM_LABEL} 以後簽約 ${kpi.signedTotal.toLocaleString()} 件中`} />
        <Kpi label="簽約到解約（中位）" value={kpi.medianHold == null ? '—' : String(Math.round(kpi.medianHold))} unit="天"
          foot={`${QUICK_CANCEL_DAYS} 天內解約 ${kpi.quick} 件（疑似換約）`} />
        <Kpi label="已再售" value={kpi.resold.toLocaleString()} unit="件"
          foot={`占 ${Math.round((kpi.resold / kpi.total) * 100)}%・同一戶之後再成交`} />
        <Kpi label="再售價差（中位）" value={kpi.medianDiff == null ? '—' : signedPct(kpi.medianDiff)}
          foot="再售單價相對原約" />
      </div>

      <CancellationCharts byCancel={view.byCancel} bySign={view.bySign} recentFrom={view.recentFrom} gapNoteText={view.gapText} />

      <div className="mcx-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-strong)' }}>各行政區</div>
            <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', marginTop: 2 }}>
              依解約件數排序；解約率＝{CANCEL_FROM_LABEL} 以後簽約的合約中後來解約的比例（件數），簽約少於 {DISTRICT_SMALL_N} 件的區標「樣本少」
            </div>
          </div>
          <Link href="/projects/cancellations" className="mcx-link">看完整解約名單（可篩選、下載）→</Link>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="mcx-table">
            <thead>
              <tr><th>行政區</th><th>解約件數</th><th className="mcx-bar-col" aria-hidden /><th>有解約建案</th><th>簽約件數</th><th>解約率</th></tr>
            </thead>
            <tbody>
              {districts.map(d => (
                <tr key={d.name}>
                  <td>{d.name}</td>
                  <td className="num" style={{ color: 'var(--negative)', fontWeight: 600 }}>{d.cancels}</td>
                  <td className="mcx-bar-col"><span className="mcx-bar"><i style={{ width: `${(d.cancels / maxCancels) * 100}%` }} /></span></td>
                  <td className="num">{d.projects}</td>
                  <td className="num">{d.signed.toLocaleString()}</td>
                  <td className="num">
                    {d.signed < DISTRICT_SMALL_N && <span className="mcx-flag">樣本少</span>}
                    {d.rate == null ? '—' : `${d.rate.toFixed(2)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <details className="mcx-notes">
        <summary>資料說明</summary>
        <ul>
          <li>{CANCEL_SOURCE_NOTE}</li>
          <li>解約件不算在本頁其他段落的預售成交裡（另外存放，不會重複計算）。</li>
          <li>同一戶解約後再成交，稱為「再售」；價差用官方單價（已拆車位）比較。</li>
          <li>{QUICK_CANCEL_DAYS} 天內就解約的件，多半是換約、換名或調整車位，不一定是真的退戶。</li>
          <li>建案頁的解約率用「戶」算（同一戶只算一次），本段的季與行政區用「件」（一份合約一件），兩者數字會有些微差異。</li>
        </ul>
      </details>

      <style>{`
        .mcx-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
        .mcx-kpi { display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; border-radius: var(--radius-lg);
          border: 1px solid var(--border-card); background: var(--surface-card); box-shadow: var(--shadow-card); min-width: 0; }
        .mcx-card { display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: var(--radius-lg);
          border: 1px solid var(--border-card); background: var(--surface-card); box-shadow: var(--shadow-card); min-width: 0; }
        .mcx-link { font-size: var(--text-2xs); font-weight: var(--weight-semibold); color: var(--accent-tint); text-decoration: none; white-space: nowrap; }
        .mcx-link:hover { text-decoration: underline; }
        .mcx-table { width: 100%; border-collapse: collapse; font-size: var(--text-2xs); }
        .mcx-table th { text-align: right; font-weight: var(--weight-medium); color: var(--text-faint); padding: 4px 6px; border-bottom: 1px solid var(--border-card); white-space: nowrap; }
        .mcx-table th:first-child, .mcx-table td:first-child { text-align: left; }
        .mcx-table td { padding: 5px 6px; border-bottom: 1px solid var(--border-card); color: var(--text-default); white-space: nowrap; }
        .mcx-table td.num { text-align: right; font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
        .mcx-bar-col { width: 28%; }
        .mcx-bar { display: block; height: 6px; border-radius: 3px; background: var(--surface-control); overflow: hidden; }
        .mcx-bar i { display: block; height: 100%; border-radius: 3px; background: var(--negative); opacity: 0.8; }
        .mcx-flag { margin-right: 4px; padding: 0 4px; border-radius: 4px; font-size: var(--text-3xs); font-family: var(--font-sans);
          color: var(--warning); background: color-mix(in srgb, var(--warning) 14%, transparent); }
        .mcx-notes { font-size: var(--text-2xs); color: var(--text-muted); }
        .mcx-notes summary { cursor: pointer; color: var(--text-default); font-weight: var(--weight-semibold); }
        .mcx-notes ul { margin: 6px 0 0; padding-left: 18px; line-height: 1.7; }
        @media (max-width: 640px) { .mcx-bar-col { display: none; } }
      `}</style>
    </div>
  )
}
