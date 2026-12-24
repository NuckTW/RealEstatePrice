'use client'

import {
  MIN_SCOPE_PING, SIZE_BANDS, ZONE_FILTER_OPTIONS, ZONE_META, formatParcels, noteTags,
  type LandDealRow, type LandDealsResponse,
} from '@/lib/land'
import { Card, Seg, Select, ZoneDot, useKeyedState, useLandFetch, DISTRICT_OPTIONS, YEAR_OPTIONS, fmtInt, fmtUnit, rocDate } from './landUi'

export interface DealFilter {
  district: string
  zone: string
  size: string
  years: string
  section: string
  scope: 'clean' | 'all'
  sort: 'date' | 'total' | 'unit' | 'area'
  dir: 'desc' | 'asc'
}

export const DEFAULT_DEAL_FILTER: DealFilter = {
  district: '', zone: 'res', size: '', years: '2', section: '', scope: 'clean', sort: 'date', dir: 'desc',
}

const SIZE_OPTIONS = SIZE_BANDS.map(b => ({ id: b.id, label: b.label }))

/** 原始分區文字（例如「第五種住宅區」「乙種建築用地」），跟分組名稱一樣或只有一個字就不重複顯示 */
function zoneDetail(r: LandDealRow): string | null {
  const t = r.zoneText?.replace(/^都市：(其他:)?/, '')
  return t && t.length > 1 && t !== ZONE_META[r.zone].short ? t : null
}

/** 一筆交易的標籤：持分、道路公設、備註關鍵字；excluded 的標成警示色 */
function rowTags(r: LandDealRow) {
  const tags: { label: string; out?: boolean; good?: boolean }[] = []
  if (r.shareType && r.shareType !== '全筆') tags.push({ label: r.shareType === '混合' ? '持分＋全筆' : '持分', out: true })
  if (!r.shareType) tags.push({ label: '持分不明', out: true })
  if (r.zone === 'pub') tags.push({ label: '道路公設', out: true })
  if (r.areaPing != null && r.areaPing < MIN_SCOPE_PING) tags.push({ label: `未滿 ${MIN_SCOPE_PING} 坪`, out: true })
  for (const t of noteTags(r.notes)) tags.push({ label: t.label, out: t.excluded, good: t.label === '抵費地' })
  return tags
}

/**
 * 獵地清單：逐筆土地交易，可依行政區、分區、面積級距、期間、地段篩選
 */
export default function LandDeals({ filter, onChange }: { filter: DealFilter; onChange: (f: DealFilter) => void }) {
  // 條件一改就回第一頁
  const qs = new URLSearchParams(Object.entries(filter).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()
  const [offset, setOffset] = useKeyedState(qs, 0)
  const { data, error: failed, loading } = useLandFetch<LandDealsResponse>(`/api/land/deals?${qs}&offset=${offset}`)

  const set = (patch: Partial<DealFilter>) => onChange({ ...filter, ...patch })
  const sortBy = (s: DealFilter['sort']) => set(filter.sort === s ? { dir: filter.dir === 'desc' ? 'asc' : 'desc' } : { sort: s, dir: 'desc' })
  const arrow = (s: DealFilter['sort']) => (filter.sort === s ? (filter.dir === 'desc' ? ' ▼' : ' ▲') : '')

  const total = data?.total ?? 0
  const limit = data?.limit ?? 50

  return (
    <Card
      title="獵地清單"
      sub={filter.scope === 'clean' ? '行情交易（已排除持分、特殊關係、協議價購、公設保留地、道路用地、政府標讓售、未滿 10 坪）' : '全部土地交易，口徑外的件以灰字標示'}
      right={<Seg label="交易範圍" value={filter.scope} onChange={v => set({ scope: v })} options={[{ id: 'clean', label: '行情交易' }, { id: 'all', label: '全部交易' }]} />}
      foot="地坪單價＝總價 ÷ 土地面積（萬/坪）。地號取自官方土地明細；同一筆交易有多筆地號時全部列出。地上有未登記建物或農作物的件，價格可能含地上物。"
    >
      <div className="ld-filters">
        <Select label="行政區" value={filter.district} onChange={v => set({ district: v })} options={DISTRICT_OPTIONS} allLabel="全市" />
        <Select label="分區" value={filter.zone} onChange={v => set({ zone: v })} options={ZONE_FILTER_OPTIONS} allLabel="全部分區" />
        <Select label="面積" value={filter.size} onChange={v => set({ size: v })} options={SIZE_OPTIONS} allLabel="不限" />
        <Select label="期間" value={filter.years} onChange={v => set({ years: v })} options={YEAR_OPTIONS} />
        {filter.section && (
          <span className="ld-chip">地段：{filter.section}
            <button type="button" aria-label="清除地段" onClick={() => set({ section: '' })}>×</button>
          </span>
        )}
      </div>

      {failed && <div style={{ padding: 16, color: 'var(--text-faint)', fontSize: 'var(--text-xs)' }}>{failed}</div>}
      {!failed && (
        <div className="ld-scroll" style={{ opacity: loading ? 0.5 : 1, transition: 'opacity .15s' }}>
          <table className="ld-table">
            <thead>
              <tr>
                <th className="l"><button type="button" data-on={filter.sort === 'date' || undefined} onClick={() => sortBy('date')}>交易日{arrow('date')}</button></th>
                <th className="l">地段地號</th>
                <th className="l">分區</th>
                <th><button type="button" data-on={filter.sort === 'area' || undefined} onClick={() => sortBy('area')}>面積（坪）{arrow('area')}</button></th>
                <th><button type="button" data-on={filter.sort === 'total' || undefined} onClick={() => sortBy('total')}>總價（萬）{arrow('total')}</button></th>
                <th><button type="button" data-on={filter.sort === 'unit' || undefined} onClick={() => sortBy('unit')}>地坪單價{arrow('unit')}</button></th>
                <th className="l">標籤</th>
              </tr>
            </thead>
            <tbody>
              {data?.rows.map(r => {
                const parcels = formatParcels(r.parcels)
                return (
                  <tr key={r.serial} data-out={!r.inScope || undefined}>
                    <td className="l num">{rocDate(r.date)}</td>
                    <td className="l wrap">
                      <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>{r.district}</div>
                      {r.section
                        ? <button type="button" className="ld-link" title="只看這個地段" onClick={() => set({ section: r.section!, district: r.district })}>{parcels || r.location}</button>
                        : <span>{parcels || r.location}</span>}
                      {r.parcelCount && r.parcelCount > 1 && <span style={{ marginLeft: 4, fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>{r.parcelCount} 筆</span>}
                    </td>
                    <td className="l wrap" style={{ minWidth: 90 }}>
                      <ZoneDot zone={r.zone} />{ZONE_META[r.zone].short}
                      {zoneDetail(r) && <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>{zoneDetail(r)}</div>}
                    </td>
                    <td className="num">{r.areaPing == null ? '—' : r.areaPing.toLocaleString(undefined, { maximumFractionDigits: 1 })}</td>
                    <td className="num">{fmtInt(r.totalWan)}</td>
                    <td className="num" style={{ fontWeight: 600 }}>{fmtUnit(r.unitWan)}</td>
                    <td className="l wrap" style={{ minWidth: 120 }}>
                      {rowTags(r).map(t => <span key={t.label} className="ld-tag" data-out={t.out || undefined} data-good={t.good || undefined}>{t.label}</span>)}
                    </td>
                  </tr>
                )
              })}
              {data && data.rows.length === 0 && (
                <tr><td colSpan={7} className="l" style={{ padding: 20, color: 'var(--text-faint)' }}>沒有符合條件的交易，試著放寬分區、面積或期間</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {data && total > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
            第 {fmtInt(offset + 1)}–{fmtInt(Math.min(offset + limit, total))} 筆，共 {fmtInt(total)} 筆
          </span>
          <span style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="ld-btn" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - limit))}>上一頁</button>
            <button type="button" className="ld-btn" disabled={offset + limit >= total || offset + limit > 5000 || loading} onClick={() => setOffset(offset + limit)}>下一頁</button>
          </span>
        </div>
      )}
    </Card>
  )
}
