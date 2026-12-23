'use client'

/**
 * 報告頁的分區區塊：分區選單、行政區比較、重劃區與生活圈、土地使用分區。
 * print（PDF 列印版）：區名不做成按鈕，重劃區與土地表左右並排、欄位縮短。
 */
import type { ReactNode } from 'react'
import { FEW_N, areaFromKey, areaKey, baseLabel, curLabel, diffOf, priceCell, rankDistricts, type Area, type AreaView } from '@/lib/reportAreas'
import { SMALL_N, fmt1, fmtInt, isEarly, type AnyReport, type LandClass, type LandStat, type Seg } from '@/lib/reports'

type Pick = (a: Area) => void

function AreaName({ name, onClick, print }: { name: string; onClick: () => void; print: boolean }) {
  return print ? <>{name}</> : <button type="button" className="rp-go" onClick={onClick}>{name}</button>
}

/** 「▼1.7」「持平」；null 不顯示 */
function Diff({ v }: { v: number | null }) {
  if (v == null) return null
  return <small>{v === 0 ? '持平' : `${v > 0 ? '▲' : '▼'}${Math.abs(v).toFixed(1)}`} </small>
}

/* ───────── 看哪一區 ───────── */

export function AreaBar({ r, view, onPick }: { r: AnyReport; view: AreaView | null; onPick: Pick }) {
  const { top, others } = rankDistricts(r)
  const districts = [...top, ...others]
  // 換期後這一區可能完全沒有成交：仍列在選單裡，才不會選單顯示的跟頁面不一樣
  if (view?.area.kind === 'district' && !districts.includes(view.area.id)) districts.push(view.area.id)
  const base = baseLabel(r)
  return (
    <div className="rp-area">
      <label htmlFor="rp-area">看哪一區</label>
      <select id="rp-area" className="rp-select" value={areaKey(view?.area ?? null)} onChange={e => onPick(areaFromKey(e.target.value))}>
        <option value="">全市</option>
        <optgroup label="行政區">
          {districts.map(d => <option key={d} value={`district:${d}`}>{d}</option>)}
        </optgroup>
        <optgroup label="重劃區與生活圈">
          {r.areas!.zones.map(z => <option key={z.id} value={`zone:${z.id}`}>{z.name}</option>)}
        </optgroup>
      </select>
      {view && <button type="button" className="rp-btn" onClick={() => onPick(null)}>返回全市</button>}
      <span>
        {!view ? '選一區後，價格、圓餅、建案、明細都只算那一區'
          : view.useBase ? `只看${view.name}（${view.district}）。單期筆數太少，價格與圓餅用${base}，下面的建案與明細是${curLabel(r)}`
          : `只看${view.name}${view.area.kind === 'zone' ? `（${view.district}）` : ''}。PDF 是全市版，不含單區頁`}
      </span>
    </div>
  )
}

/* ───────── 行政區比較 ───────── */

const SEG_HEAD: Record<Seg, string> = { pre: 'var(--brass-400)', new: 'var(--clay-400)' }

export function DistrictTable({ r, onPick, print }: { r: AnyReport; onPick: Pick; print: boolean }) {
  const { top, others, min } = rankDistricts(r)
  const base = baseLabel(r)
  const k = r.areas!.baseDates.length
  const cur = curLabel(r)
  // 新成屋還沒收齊時均價會偏低，跟到齊的月份比會變成假跌，不標漲跌
  const early = 'month' in r && isEarly(r.progress.new)

  const cells = (d: string, seg: Seg) => {
    const rows = r.rows.filter(x => x.district === d && x.seg === seg)
    const b = r.areas!.district[d]?.[seg]
    const c = priceCell(rows)
    // 預售看有幾個建案（單一建案集中申報會拉動均價），新成屋看混了幾筆透天
    const extra = seg === 'pre' ? new Set(rows.map(x => x.name)).size : rows.filter(x => x.bt === '透天厝').length
    return [
      <td key={`${seg}n`} className="rp-n"><b>{rows.length}</b> <small>筆{extra > 0 && (seg === 'pre' ? `／${extra} 案` : `／透天 ${extra}`)}</small></td>,
      <td key={`${seg}p`} className="rp-n">{c.tag && <small>{c.tag} </small>}<Diff v={seg === 'new' && early ? null : diffOf(rows, b)} /><b>{c.up}</b>{c.tp && <small>／{c.tp}</small>}</td>,
      ...(base ? [<td key={`${seg}b`} className="rp-n">{b && b.n >= FEW_N ? fmt1(b.avgUp) : '—'} <small>{b?.n ?? 0} 筆</small></td>] : []),
    ]
  }
  const head = (seg: Seg) => [
    <th key={`${seg}n`} style={{ color: SEG_HEAD[seg] }}>{seg === 'pre' ? '預售' : '新成屋'} {cur}</th>,
    <th key={`${seg}p`} style={{ color: SEG_HEAD[seg] }}>單價／總價</th>,
    ...(base ? [<th key={`${seg}b`} style={{ color: SEG_HEAD[seg] }}>{base}單價</th>] : []),
  ]
  return (
    <section id="area" aria-labelledby="area-h" className="rp-card rp-jump">
      <div className="rp-headrow">
        <h2 id="area-h" className="rp-h2">行政區比較</h2>
        {!print && <span className="rp-sub">點區名，整頁只看那一區</span>}
      </div>
      {top.length === 0 ? <p className="rp-empty">{cur}沒有納入統計的成交</p> : (
        <div className="rp-scroll">
          <table className="rp-table rp-pin" style={{ minWidth: 900 }}>
            <thead><tr><th className="l">行政區</th>{head('pre')}{head('new')}</tr></thead>
            <tbody>
              {top.map(d => (
                <tr key={d}>
                  <td className="l"><AreaName name={d} print={print} onClick={() => onPick({ kind: 'district', id: d })} /></td>
                  {cells(d, 'pre')}{cells(d, 'new')}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {others.length > 0 && (
        <div className="rp-others">
          <span>其他 {others.length} 區（{base}不到 {min} 筆、{cur}有成交），預售／新成屋筆數：</span>
          {others.map(d => (
            <span key={d} style={{ whiteSpace: 'nowrap' }}>
              <AreaName name={d} print={print} onClick={() => onPick({ kind: 'district', id: d })} />{' '}
              <span className="rp-n">{r.rows.filter(x => x.district === d && x.seg === 'pre').length}/{r.rows.filter(x => x.district === d && x.seg === 'new').length}</span>
            </span>
          ))}
        </div>
      )}
      <p className="rp-foot">
        單價：萬/坪；總價：萬。
        {base
          ? <>{base}{!r.areas!.unit && k >= 3 && `約 ${Math.round(k / 3)} 個月`}，不含{cur}，預售與新成屋分開算。▲▼ 是{cur}單價比{base}高或低多少，兩邊都滿 {SMALL_N} 筆才標{early && '；新成屋還沒收齊，先不標'}。</>
          : '這是最早的一批，沒有更早的批次可以比。'}
        只有 1–2 筆時列實際價格，不算平均。
      </p>
    </section>
  )
}

/* ───────── 重劃區與生活圈 ───────── */

/** view：行政區單區頁時只列該區裡的重劃區；沒有就整塊不顯示 */
export function ZoneTable({ r, view, onPick, print }: { r: AnyReport; view: AreaView | null; onPick: Pick; print: boolean }) {
  const a = r.areas!
  const zones = view ? a.zones.filter(z => z.district === view.district) : a.zones
  if (!zones.length) return null
  const base = baseLabel(r)
  const cur = curLabel(r)
  const cells = (id: string, seg: Seg) => {
    const rows = a.zoneRows.filter(x => x.zone === id && x.seg === seg)
    const c = priceCell(rows)
    const projects = seg === 'pre' ? new Set(rows.map(x => x.project ?? '')).size : 0
    const n = r.rows.filter(x => x.zone === id && x.seg === seg).length
    return [
      <td key={`${seg}b`} className="rp-n">{c.tag && <small>{c.tag} </small>}<b>{c.up}</b> <small>{rows.length} 筆{projects > 0 && `／${projects} 案`}</small></td>,
      <td key={`${seg}c`} className="rp-n">{n}{!print && ' 筆'}</td>,
    ]
  }
  const head = (seg: Seg) => {
    const label = seg === 'pre' ? '預售' : '新成屋'
    return [
      <th key={`${seg}b`} style={{ color: SEG_HEAD[seg] }}>{label} {base || '前期'}單價</th>,
      <th key={`${seg}c`} style={{ color: SEG_HEAD[seg] }}>{print ? cur : `${label} ${cur}`}</th>,
    ]
  }
  return (
    <section aria-labelledby="zone-h" className="rp-card">
      <div className="rp-headrow">
        <h2 id="zone-h" className="rp-h2">{view ? `${view.name}裡的重劃區與生活圈` : '重劃區與生活圈'}</h2>
        {!print && base && <span className="rp-sub">單期幾乎沒量，以{base}為主</span>}
      </div>
      <div className="rp-scroll">
        <table className="rp-table rp-pin" style={{ minWidth: print ? undefined : 720 }}>
          <thead><tr><th className="l">區域</th>{head('pre')}{head('new')}</tr></thead>
          <tbody>
            {zones.map(z => (
              <tr key={z.id}>
                <td className="l">
                  <AreaName name={z.name} print={print} onClick={() => onPick({ kind: 'zone', id: z.id })} />
                  {!print && !view && <small> {z.district}</small>}
                </td>
                {cells(z.id, 'pre')}{cells(z.id, 'new')}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="rp-foot">
        單價：萬/坪。依路名、地段與建案名歸類{print && base ? `；單期幾乎沒量，以${base}為主` : ''}。
        {zones.some(z => z.id === 'kunda') && '崑大重劃區剛完工，區內新路還沒出現在實價登錄時會是 0 筆。'}
      </p>
    </section>
  )
}

/* ───────── 土地使用分區 ───────── */

const LAND_ROWS: { cls: LandClass; name: string; memo?: string }[] = [
  { cls: 'res', name: '住宅區', memo: '都市' },
  { cls: 'com', name: '商業區', memo: '都市' },
  { cls: 'ind', name: '工業區', memo: '都市' },
  { cls: 'nind', name: '丁種建地', memo: '非都市，工業用' },
  { cls: 'nbld', name: '甲乙丙種建地', memo: '非都市' },
  { cls: 'uagr', name: '都市農業區' },
  { cls: 'nagr', name: '農牧用地', memo: '非都市' },
  { cls: 'pub', name: '公設與道路', memo: '只列筆數' },
  { cls: 'oth', name: '其他' },
]
/** 月報：土地筆數明顯低於平常時的提醒（多半是還沒收齊或漏匯，不是成交變少）；正常回 null */
export function landGap(r: AnyReport): string | null {
  if (!('month' in r) || !r.landUsual || r.recv.land >= r.landUsual * 0.7) return null
  return `${curLabel(r)}只收到 ${fmtInt(r.recv.land)} 筆，過去 12 個月通常約 ${fmtInt(r.landUsual)} 筆：多半是還沒收齊或漏匯，不代表成交變少。`
}

/** 可比筆數不到這個數只列筆數 */
const LAND_MIN = 5

export function LandTable({ r, view, print, right }: { r: AnyReport; view: AreaView | null; print: boolean; right?: ReactNode }) {
  const land = r.areas!.land
  const byDistrict = view?.area.kind === 'district'
  const stats: LandStat[] = byDistrict ? land.district[view.district] ?? [] : land.all
  const total = stats.reduce((s, x) => s + x.n, 0)
  // 單區只列有成交的分區；全市固定全部列出，0 筆也是資訊
  const rows = LAND_ROWS.map(x => ({ ...x, s: stats.find(s => s.cls === x.cls) })).filter(x => !byDistrict || x.s)
  return (
    <section aria-labelledby="land-h" className="rp-card">
      <div className="rp-headrow">
        <h2 id="land-h" className="rp-h2">{print ? '土地使用分區' : '建地：'}{print ? '（' : byDistrict ? view.name : '全市'}{curLabel(r)}{print ? ' ' : '土地 '}<span className="rp-n">{fmtInt(total)}</span> 筆{print && '）'}</h2>
        {right}
      </div>
      {landGap(r) && <p className="rp-warn">{landGap(r)}</p>}
      {view?.area.kind === 'zone' && <p className="rp-empty">土地多以地號登記，無法用路名歸到重劃區，這張表維持全市。</p>}
      {rows.length === 0 ? <p className="rp-empty">{view?.name}{curLabel(r)}沒有土地成交</p> : (
        <div className="rp-scroll">
          <table className="rp-table rp-pin" style={{ minWidth: print ? undefined : 620 }}>
            <thead><tr>
              <th className="l">{print ? '分區' : '土地使用分區'}</th><th>收到</th><th>可比</th>
              <th>地坪單價中位數{!print && '（中間一半的範圍）'}</th><th>{print ? '面積中位' : '面積中位數'}</th>
            </tr></thead>
            <tbody>
              {rows.map(({ cls, name, memo, s }) => {
                const ok = s?.ok ?? 0
                const show = ok >= LAND_MIN && s?.p50 != null
                return (
                  <tr key={cls}>
                    <td className="l">{name}{memo && !print && <small> {memo}</small>}</td>
                    <td className="rp-n">{fmtInt(s?.n ?? 0)}</td>
                    <td className="rp-n">{cls === 'pub' ? '不計' : fmtInt(ok)}</td>
                    <td className="rp-n">
                      {show && ok < SMALL_N && <small>樣本少 </small>}<b>{show ? fmt1(s.p50) : '—'}</b>
                      {show && ok >= SMALL_N && <small>（{fmt1(s.p25)}–{fmt1(s.p75)}）</small>}
                    </td>
                    <td className="rp-n">{show ? `${fmtInt(s.ping)} 坪` : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="rp-foot">
        單價：萬/坪。可比＝排除持分、特殊關係、公設、政府標讓售與未滿 10 坪。可比不到 {LAND_MIN} 筆只列筆數，滿 {SMALL_N} 筆才列中間一半的範圍。
      </p>
    </section>
  )
}
