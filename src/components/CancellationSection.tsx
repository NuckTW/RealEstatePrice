'use client'

import { useState, type CSSProperties } from 'react'
import {
  CANCEL_DATA_FROM, CANCEL_RATE_NOTE, QUICK_CANCEL_DAYS, gapNote, rocYm, rocYmd, signedPct,
  type CancelMeta, type CancelRow, type CancelSummary,
} from '@/lib/cancellation'

export interface CaseCancellations {
  rows: CancelRow[]
  summary: CancelSummary
  meta: CancelMeta
}

/** 價差上色：降價（賣壓）用警示色、漲價用正向色 */
function diffColor(v: number | null): string {
  if (v == null) return 'var(--text-faint)'
  if (v <= -3) return 'var(--negative)'
  if (v >= 3) return 'var(--positive)'
  return 'var(--text-muted)'
}

/** 建案明細標頭下方的一行解約摘要 */
export function CancellationSummaryLine({ data }: { data: CaseCancellations }) {
  const s = data.summary
  if (!s.cancelUnits) return null
  const parts = [
    `解約 ${s.cancelUnits} 戶`,
    s.rate != null ? `解約率 ${s.rate}%` : null,
    s.resoldUnits ? `已再售 ${s.resoldUnits} 戶${s.medianResaleDiff != null ? `（價差中位 ${signedPct(s.medianResaleDiff)}）` : ''}` : null,
    s.medianHoldDays != null ? `簽約到解約中位 ${Math.round(s.medianHoldDays)} 天` : null,
  ].filter(Boolean)
  return (
    <p style={{ margin: '4px 0 0', fontSize: 'var(--text-2xs)', fontFamily: 'var(--font-sans)', color: 'var(--negative)', fontWeight: 600 }}>
      {parts.join('｜')}
    </p>
  )
}

/**
 * 解約紀錄區塊：摘要、逐筆清單（含再售價差）、口徑與資料限制說明。
 * 不受篩選列期間影響，一律顯示該案全部解約。
 */
export default function CancellationSection({ data, hasDeals }: { data: CaseCancellations; hasDeals: boolean }) {
  const { rows, summary: s, meta } = data
  const [open, setOpen] = useState(true)
  const gap = gapNote(meta.gaps)

  const note = (text: string) => (
    <p style={{ margin: 0, fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', lineHeight: 1.5, fontFamily: 'var(--font-sans)' }}>{text}</p>
  )

  if (!rows.length) {
    // 沒有解約：只在看得出解約的期間有成交時提一句，避免把「看不出來」說成「沒有」
    if (!s.soldUnits) return null
    return (
      <div style={{ padding: '8px 20px', borderBottom: '1px solid var(--border-card)', fontSize: 'var(--text-2xs)', color: 'var(--text-muted)', fontFamily: 'var(--font-sans)' }}>
        無解約紀錄（{rocYm(CANCEL_DATA_FROM)} 以後簽約 {s.soldUnits} 戶）
      </div>
    )
  }

  const th: CSSProperties = {
    padding: '6px 8px', fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', fontWeight: 600,
    whiteSpace: 'nowrap', fontFamily: 'var(--font-sans)', textAlign: 'right', borderBottom: '1px solid var(--border-card)',
  }
  const td: CSSProperties = {
    padding: '7px 8px', whiteSpace: 'nowrap', textAlign: 'right', fontFamily: 'var(--font-mono)',
    fontSize: 'var(--text-2xs)', fontVariantNumeric: 'tabular-nums', color: 'var(--text-default)', verticalAlign: 'top',
  }

  return (
    <section aria-label="解約紀錄" style={{ borderBottom: '1px solid var(--border-card)', background: 'color-mix(in srgb, var(--negative) 5%, transparent)' }}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          padding: '10px 20px', border: 'none', background: 'transparent', cursor: 'pointer', fontFamily: 'var(--font-sans)',
        }}>
        <span style={{ fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)', color: 'var(--negative)' }}>
          解約紀錄 {rows.length} 筆
          {s.rate != null && <span style={{ fontWeight: 400, color: 'var(--text-muted)', marginLeft: 8 }}>解約率 {s.rate}%（{s.cancelUnits}/{s.soldUnits} 戶）</span>}
        </span>
        <span aria-hidden style={{ color: 'var(--text-faint)', fontSize: 'var(--text-2xs)' }}>{open ? '收起 ▲' : '展開 ▼'}</span>
      </button>

      {open && (
        <div style={{ padding: '0 12px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {!hasDeals && note('這個建案沒有有效成交紀錄（可能全部解約，或成交不在資料範圍內）。')}

          <div style={{ overflowX: 'auto', background: 'var(--surface-card)', border: '1px solid var(--border-card)', borderRadius: 'var(--radius-md)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={{ ...th, textAlign: 'left' }}>棟號／樓層</th>
                  <th style={{ ...th, textAlign: 'left' }}>簽約 → 解約</th>
                  <th style={th}>持有</th>
                  <th style={th}>原約單價</th>
                  <th style={th}>總價(萬)</th>
                  <th style={th}>再售</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const quick = r.hold_days != null && r.hold_days <= QUICK_CANCEL_DAYS
                  return (
                    <tr key={r.serial_number} style={{ borderBottom: '1px solid var(--border-card)' }} title={r.cancel_note ?? undefined}>
                      <td style={{ ...td, textAlign: 'left' }}>
                        <span style={{ color: 'var(--accent-tint)', fontWeight: 600 }}>{r.unit_number ?? '—'}</span>
                        <span style={{ display: 'block', fontFamily: 'var(--font-sans)', fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>
                          {r.floor ?? '—'}{r.area ? `・${r.area}坪` : ''}{r.rooms ? `・${r.rooms}房` : ''}
                        </span>
                      </td>
                      <td style={{ ...td, textAlign: 'left' }}>
                        {rocYmd(r.transaction_date)}
                        <span style={{ display: 'block', color: 'var(--negative)' }}>→ {rocYmd(r.cancel_date)}</span>
                      </td>
                      <td style={td}>
                        {r.hold_days != null ? `${r.hold_days} 天` : '—'}
                        {quick && (
                          <span title={`簽約 ${QUICK_CANCEL_DAYS} 天內就解約，多半是換約、換名或調整車位`}
                            style={{ display: 'block', fontFamily: 'var(--font-sans)', fontSize: 'var(--text-3xs)', color: 'var(--warning)' }}>疑似換約</span>
                        )}
                      </td>
                      <td style={td}><span style={{ color: 'var(--series-3)', fontWeight: 600 }}>{r.unit_price ?? '—'}</span></td>
                      <td style={td}>{r.total_price != null ? r.total_price.toLocaleString() : '—'}</td>
                      <td style={td}>
                        {r.resale_date ? (
                          <>
                            <span style={{ color: diffColor(r.resale_diff_pct), fontWeight: 600 }}>{signedPct(r.resale_diff_pct)}</span>
                            <span style={{ display: 'block', fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>
                              {rocYmd(r.resale_date)}・{r.resale_unit_price ?? '—'}
                            </span>
                          </>
                        ) : <span style={{ color: 'var(--text-faint)', fontFamily: 'var(--font-sans)' }}>未見再售</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {note(`再售＝同一戶（棟號＋樓層）之後的第一筆成交，價差用官方單價（已扣車位）比；未見再售可能是還沒賣出或尚未揭露。${s.quickCount ? `其中 ${s.quickCount} 筆在簽約 ${QUICK_CANCEL_DAYS} 天內就解約，多半是換約、換名或調整車位。` : ''}`)}
          {note(CANCEL_RATE_NOTE)}
          {s.hasPre && note(`這個建案在 ${rocYm(CANCEL_DATA_FROM)} 以前就開始賣，解約率只涵蓋之後的銷售，僅供參考。`)}
          {gap && note(`⚠ ${gap}`)}
        </div>
      )}
    </section>
  )
}
