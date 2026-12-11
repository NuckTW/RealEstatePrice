'use client'

/**
 * 建商查詢：公司頁（摘要、品牌、常合作、預售建案、歷年建照）
 * 樣式 class（bd-*）定義在 BuildersPanel 的 <style>。
 * 第二階段區塊（品牌、常合作、歷年建照）在資料表還沒建時 API 回 null，這裡就不顯示。
 */
import Link from 'next/link'
import { useState } from 'react'
import { fmt, pct, roc, rocYear, yearRange } from './format'
import {
  ROLE_LABEL, SOURCE_LABEL,
  type ArchiveBatch, type CompanyArchive, type CompanyBrand, type CompanyDetail, type CompanyPartner, type CompanyProject,
  type CompanyRef,
} from './types'

type Pick = (id: number) => void

export default function CompanyView({ data, onPick }: { data: CompanyDetail; onPick: Pick }) {
  const { company, summary: s, projects, archive, partners, brand, sameAddress } = data
  const nBuilder = projects.filter(p => p.roles.includes('builder')).length
  const nContractor = projects.filter(p => p.roles.includes('contractor')).length
  const archBuilder = archive?.list.filter(b => b.roles.includes('builder')).length ?? 0
  const archContractor = archive?.list.filter(b => b.roles.includes('contractor')).length ?? 0
  const isContractor = nContractor > nBuilder || (nBuilder === 0 && archContractor > archBuilder)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="bd-box" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 'var(--text-lg)', color: 'var(--text-strong)' }}>{company.name}</h2>
          <div className="bd-meta" style={{ marginTop: 4 }}>
            {nBuilder > 0 && <span className="bd-tag">建設公司・起造 {nBuilder} 案</span>}
            {nContractor > 0 && <span className="bd-tag bd-tag-alt">營造廠・承造 {nContractor} 案</span>}
            {archive && <span className="bd-tag bd-tag-alt">105–112 年開工建照 {fmt(archive.batches)} 批</span>}
            {brand && <span className="bd-tag">品牌：{brand.name}</span>}
            {company.capital != null && <span>資本額 {fmt(company.capital / 10000)} 萬</span>}
            {company.establishedOn && <span>設立 {roc(company.establishedOn)}</span>}
            {company.industry && <span>{company.industry}</span>}
          </div>
        </div>
        {s.projects > 0 ? (
          <div className="bd-kpis">
            <Kpi label="預售建案" value={s.projects} unit="案" />
            <Kpi label="總戶數（備查）" value={fmt(s.totalUnits)} unit="戶" />
            <Kpi label="已完工" value={s.completed} unit={`/ ${s.projects}`} />
            <Kpi label="建照年份（民國）" value={yearRange(s.firstYear, s.lastYear)} />
            <Kpi label="中位工期" value={s.buildMonthsMedian == null ? '—' : fmt(s.buildMonthsMedian)} unit={s.buildMonthsMedian == null ? '' : '個月'} />
            <Kpi label="各案中位單價" value={fmt(s.priceMedianOfProjects, 1)} unit={s.priceMedianOfProjects == null ? '' : '萬/坪'} />
            <Kpi label="開賣半年去化（中位）" value={pct(s.ratio6mMedian)}
                 hint="各案開賣 6 個月內預售成交戶數 ÷ 備查總戶數，取中位數；合建地主戶、保留戶不在實價登錄，比例會偏低" />
            <Kpi label="完工後轉手年化（中位）" value={pct(s.annualizedMedian, 1, true)}
                 unit={s.resaleProjects ? `${s.resaleProjects} 案` : ''}
                 hint="已完工建案：成屋轉手中位單價 vs 預售中位單價的年化變化；兩邊各需 5 筆以上" />
          </div>
        ) : archive ? (
          <div className="bd-kpis">
            <Kpi label="開工建照（105–112 年）" value={fmt(archive.batches)} unit="批" />
            <Kpi label="建照張數" value={fmt(archive.permits)} unit="張" />
            <Kpi label="開工年份（民國）" value={yearRange(archive.years[0]?.year, archive.years.at(-1)?.year)} />
            <Kpi label="主要區域" value={archive.districts[0]?.name ?? '—'} />
          </div>
        ) : null}
        {s.districts.length > 0 && (
          <div className="bd-meta" aria-label="推案行政區">
            預售推案區域：{s.districts.map(d => <span key={d.name} className="bd-tag bd-tag-alt">{d.name} {d.count}</span>)}
          </div>
        )}
      </div>

      {(brand || sameAddress.length > 0) && <BrandBox brand={brand} sameAddress={sameAddress} selfId={company.id} onPick={onPick} />}
      {partners && partners.length > 0 && <PartnersBox partners={partners} isContractor={isContractor} onPick={onPick} />}
      {projects.length > 0 && <ProjectsTable projects={projects} onPick={onPick} />}
      {archive && <ArchiveBox archive={archive} onPick={onPick} />}
    </div>
  )
}

function Kpi({ label, value, unit, hint }: { label: string; value: string | number; unit?: string; hint?: string }) {
  return (
    <div className="bd-kpi" title={hint}>
      <span>{label}{hint && <span aria-hidden> ⓘ</span>}</span>
      <b>{value}{unit ? <small>{unit}</small> : null}</b>
    </div>
  )
}

/** 公司名稱按鈕（點了切到該公司） */
function CompanyLink({ c, onPick, suffix }: { c: CompanyRef; onPick: Pick; suffix?: string }) {
  return (
    <button type="button" className="bd-link" onClick={() => onPick(c.id)}>
      {c.name}{suffix && <span className="bd-link-sub">{suffix}</span>}
    </button>
  )
}

// ── 品牌 ─────────────────────────────────────────────────────

function BrandBox({ brand, sameAddress, selfId, onPick }: { brand: CompanyBrand | null; sameAddress: CompanyRef[]; selfId: number; onPick: Pick }) {
  const totals = brand?.members.reduce((t, m) => ({ projects: t.projects + m.projects, units: t.units + m.units, batches: t.batches + m.batches }),
    { projects: 0, units: 0, batches: 0 })
  return (
    <div className="bd-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {brand && (
        <>
          <h3 className="bd-h3">品牌：{brand.name}<span className="bd-h3-sub">{brand.members.length} 家公司</span></h3>
          <div className="bd-meta" style={{ gap: '6px 12px' }}>
            {brand.members.map(m => (
              <span key={m.id}>
                {m.id === selfId ? <b style={{ color: 'var(--text-strong)' }}>{m.name}</b> : <CompanyLink c={m} onPick={onPick} />}
                <span className="bd-link-sub">{[
                  m.projects ? `預售 ${m.projects} 案` : '',
                  m.batches ? `起造 ${m.batches} 批` : '',
                  m.contractorBatches ? `承造 ${m.contractorBatches} 批` : '',
                ].filter(Boolean).join('・') || '—'}</span>
              </span>
            ))}
          </div>
          {totals && (
            <div className="bd-meta">
              品牌合計：預售 {fmt(totals.projects)} 案・{fmt(totals.units)} 戶・105–112 年開工建照（起造）{fmt(totals.batches)} 批
            </div>
          )}
          <p className="bd-fine">
            {brand.status === 'confirmed'
              ? <>已人工確認為同集團{brand.evidence ? `（${brand.evidence}）` : ''}。</>
              : <>自動歸併，可能有誤：{brand.evidence ?? '稅籍同營業地址且名稱首字相同'}。商務中心、事務所等共用地址不參與歸併。</>}
          </p>
        </>
      )}
      {sameAddress.length > 0 && (
        <div className="bd-meta">
          同址登記公司（可能為關係企業，未歸併）：
          {sameAddress.map((c, i) => <span key={c.id}>{i > 0 && '、'}<CompanyLink c={c} onPick={onPick} /></span>)}
        </div>
      )}
    </div>
  )
}

// ── 常合作 ───────────────────────────────────────────────────

function PartnersBox({ partners, isContractor, onPick }: { partners: CompanyPartner[]; isContractor: boolean; onPick: Pick }) {
  const groups: { title: string; list: CompanyPartner[] }[] = [
    { title: '常合作營造廠', list: partners.filter(p => p.role === 'contractor') },
    { title: '常合作建設公司（起造人）', list: partners.filter(p => p.role === 'builder') },
  ].filter(g => g.list.length)
  if (isContractor) groups.reverse()
  return (
    <div className="bd-box" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {groups.map(g => (
        <div key={g.title} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h3 className="bd-h3">{g.title}</h3>
          <div className="bd-partners">
            {g.list.map(p => (
              <button key={`${p.id}-${p.role}`} type="button" className="bd-partner" onClick={() => onPick(p.id)}>
                <span className="bd-name">{p.name}</span>
                <span className="bd-link-sub">{p.cases} 批・{yearRange(p.firstYear, p.lastYear)} 年</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="bd-fine">
        以「合作批數」排序：透天常一戶一照，同起造人、同承造人、同行政區、發照日相隔 30 天內的建照算一批。
        來源為工務局 105–112 年開工建照與預售建案；113 年後的建案多半還沒有承造人資料，僅供參考。
      </p>
    </div>
  )
}

// ── 預售建案 ─────────────────────────────────────────────────

function ProjectsTable({ projects, onPick }: { projects: CompanyProject[]; onPick: Pick }) {
  return (
    <>
      {/* 桌機：表格 */}
      <div className="hidden md:block bd-box" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="bd-table">
          <caption className="bd-caption">預售建案（{projects.length} 案）</caption>
          <thead>
            <tr>
              <th scope="col" style={{ textAlign: 'left' }}>建案</th>
              <th scope="col">行政區</th>
              <th scope="col">戶數</th>
              <th scope="col">建照</th>
              <th scope="col">完工</th>
              <th scope="col" style={{ textAlign: 'left' }}>承造人</th>
              <th scope="col" title="預售成交戶數 ÷ 備查總戶數；下方為開賣半年去化率">去化</th>
              <th scope="col">中位單價</th>
              <th scope="col" title="完工後成屋轉手中位單價 vs 預售中位單價；下方為年化">轉手</th>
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
                <td className="mono">
                  {p.firstRegDate ? roc(p.firstRegDate) : <span className="bd-done">興建中</span>}
                  {p.buildMonths != null && <span className="bd-sub">工期 {p.buildMonths} 月</span>}
                </td>
                <td style={{ textAlign: 'left' }}><ContractorCell p={p} onPick={onPick} /></td>
                <td className="mono"><SalesCell p={p} /></td>
                <td className="mono">
                  {p.priceMedian == null ? '—' : `${p.priceMedian.toFixed(1)} 萬`}
                  {p.txCount > 0 && <span className="bd-sub">{p.txCount} 筆・{roc(p.firstTx)}–{roc(p.lastTx)}</span>}
                </td>
                <td className="mono"><ResaleCell p={p} /></td>
                <td>{p.txName && <Link className="bd-link" href={`/?project=${encodeURIComponent(p.txName)}`}>地圖 →</Link>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 手機：卡片（display 寫在 .bd-cards，inline style 會蓋掉 md:hidden） */}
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
              {p.sales?.ratio != null && <span>去化 {pct(Math.min(1, p.sales.ratio))}</span>}
              {p.resale?.premium != null && <span>轉手 {pct(p.resale.premium, 1, true)}</span>}
              {p.txName && <Link className="bd-link" href={`/?project=${encodeURIComponent(p.txName)}`}>地圖 →</Link>}
            </div>
            {p.contractors.length > 0 && <div className="bd-meta">承造：<ContractorCell p={p} onPick={onPick} /></div>}
          </div>
        ))}
      </div>
    </>
  )
}

/** 建案名稱格：名稱、角色、用途；同案其他公司（共同起造、合建）可點過去 */
function ProjectNameCell({ p, onPick }: { p: CompanyProject; onPick: Pick }) {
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

function ContractorCell({ p, onPick }: { p: CompanyProject; onPick: Pick }) {
  if (p.roles.includes('contractor')) return <span className="bd-sub">本公司</span>
  if (!p.contractors.length) return <span style={{ color: 'var(--text-faint)' }}>—</span>
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {p.contractors.map(c => (
        <span key={c.id}>
          <button type="button" className="bd-link" onClick={() => onPick(c.id)}>{c.name}</button>
          {c.source && <span className="bd-src">{SOURCE_LABEL[c.source] ?? c.source}</span>}
        </span>
      ))}
    </span>
  )
}

function SalesCell({ p }: { p: CompanyProject }) {
  const s = p.sales
  if (!s) return <span style={{ color: 'var(--text-faint)' }}>—</span>
  const title = `預售成交 ${s.unitsSold} 戶${p.totalUnits ? ` / ${p.totalUnits} 戶` : ''}` +
    (s.monthsToHalf != null ? `，開賣 ${s.monthsToHalf} 個月成交過半` : '')
  return (
    <span title={title}>
      {s.ratio == null ? `${s.unitsSold} 戶` : pct(Math.min(1, s.ratio))}
      <span className="bd-sub">{s.ratio6m != null ? `半年 ${pct(Math.min(1, s.ratio6m))}` : `${s.unitsSold} 戶`}</span>
    </span>
  )
}

function ResaleCell({ p }: { p: CompanyProject }) {
  const r = p.resale
  if (!r) return <span style={{ color: 'var(--text-faint)' }}>—</span>
  if (r.premium == null) {
    return <span title="轉手或預售樣本少於 5 筆，不計算">{r.n} 筆<span className="bd-sub">樣本不足</span></span>
  }
  const title = `成屋轉手 ${r.n} 筆，中位 ${r.price?.toFixed(1)} 萬/坪；預售中位 ${r.prePrice?.toFixed(1)} 萬/坪` +
    (r.years != null ? `；相隔 ${r.years.toFixed(1)} 年` : '')
  return (
    <span title={title}>
      {pct(r.premium, 1, true)}
      <span className="bd-sub">{r.annualized != null ? `年化 ${pct(r.annualized, 1, true)}・` : ''}{r.n} 筆</span>
    </span>
  )
}

// ── 歷年建照（工務局施工建案明細表舊檔）──────────────────────

const PAGE = 30

function ArchiveBox({ archive, onPick }: { archive: CompanyArchive; onPick: Pick }) {
  const [shown, setShown] = useState(PAGE)
  const list = archive.list.slice(0, shown)
  return (
    <div className="bd-box" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <h3 className="bd-h3">歷年開工建照<span className="bd-h3-sub">105–112 年開工・{fmt(archive.batches)} 批 / {fmt(archive.permits)} 張</span></h3>
        <p className="bd-fine" style={{ marginTop: 2 }}>
          含透天、自地自建等非預售案。一批＝同起造人、同承造人、同行政區、發照日相隔 30 天內的建照。
        </p>
      </div>
      <YearBars years={archive.years} />
      {archive.districts.length > 0 && (
        <div className="bd-meta">
          區域：{archive.districts.slice(0, 8).map(d => <span key={d.name} className="bd-tag bd-tag-alt">{d.name} {d.count}</span>)}
        </div>
      )}
      {/* 桌機：表格 */}
      <div className="hidden md:block" style={{ overflowX: 'auto' }}>
        <table className="bd-table">
          <thead>
            <tr>
              <th scope="col" style={{ textAlign: 'left' }}>開工</th>
              <th scope="col" style={{ textAlign: 'left' }}>建照</th>
              <th scope="col">行政區</th>
              <th scope="col">角色</th>
              <th scope="col" style={{ textAlign: 'left' }}>合作</th>
            </tr>
          </thead>
          <tbody>
            {list.map(b => <BatchRow key={b.key} b={b} onPick={onPick} />)}
          </tbody>
        </table>
      </div>
      {/* 手機：精簡列表（表格五欄在 390px 會被裁掉） */}
      <ul className="bd-blist">
        {list.map(b => (
          <li key={b.key}>
            <div className="bd-meta">
              <b className="mono" style={{ color: 'var(--text-strong)' }}>{startedOf(b)}</b>
              <span>{b.district ?? '—'}</span>
              <span className="mono">{b.firstPermit}{b.permits > 1 ? ` 等 ${b.permits} 張` : ''}</span>
              <span>{b.roles.map(r => ROLE_LABEL[r] ?? r).join('・')}</span>
            </div>
            {b.projectName && <span className="bd-sub">預售：{b.projectName}</span>}
            {(b.partners.length > 0 || b.individual) && <div className="bd-meta"><BatchPartners b={b} onPick={onPick} /></div>}
          </li>
        ))}
      </ul>
      {(archive.list.length > shown || archive.batches > archive.list.length) && (
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          {archive.list.length > shown && (
            <button type="button" className="bd-chip" onClick={() => setShown(n => n + PAGE * 3)}>再顯示 {Math.min(PAGE * 3, archive.list.length - shown)} 批</button>
          )}
          {archive.batches > archive.list.length && <span className="bd-fine">只列最近 {archive.list.length} 批</span>}
        </div>
      )}
    </div>
  )
}

/** 開工日（同批多張建照開工日不同時顯示區間） */
function startedOf(b: ArchiveBatch): string {
  const from = roc(b.startedFrom), to = roc(b.startedTo)
  return !b.startedTo || from === to ? from : `${from}–${to}`   // 同月不同日只顯示一次
}

/** 該批的合作對象（起造人看承造人、承造人看起造人） */
function BatchPartners({ b, onPick }: { b: ArchiveBatch; onPick: Pick }) {
  return (
    <>
      {b.partners.length === 0 && !b.individual && <span style={{ color: 'var(--text-faint)' }}>—</span>}
      {b.partners.map((x, i) => (
        <span key={`${x.id}-${x.role}`}>
          {i > 0 && '、'}
          <button type="button" className="bd-link" onClick={() => onPick(x.id)}>{x.name}</button>
          <span className="bd-link-sub">{ROLE_LABEL[x.role] ?? x.role}</span>
        </span>
      ))}
      {b.individual && <span className="bd-sub">個人起造</span>}
    </>
  )
}

function BatchRow({ b, onPick }: { b: ArchiveBatch; onPick: Pick }) {
  return (
    <tr>
      <td className="mono" style={{ textAlign: 'left' }}>{startedOf(b)}</td>
      <td className="mono" style={{ textAlign: 'left' }}>
        {b.firstPermit}{b.permits > 1 && <span className="bd-link-sub">等 {b.permits} 張</span>}
        {b.projectName && <span className="bd-sub">預售：{b.projectName}</span>}
      </td>
      <td>{b.district ?? '—'}</td>
      <td>{b.roles.map(r => ROLE_LABEL[r] ?? r).join('・')}</td>
      <td style={{ textAlign: 'left', whiteSpace: 'normal', minWidth: 160 }}>
        <BatchPartners b={b} onPick={onPick} />
      </td>
    </tr>
  )
}

/**
 * 每年開工批數：單一數列的細直條（主色、上緣 4px 圓角、貼齊基線），只標最高那年的數字，hover 顯示明細。
 * 110 年 8–12 月的資料缺漏，加註星號。
 */
function YearBars({ years }: { years: CompanyArchive['years'] }) {
  const [hover, setHover] = useState<number | null>(null)
  if (!years.length) return null
  const byYear = new Map(years.map(y => [y.year, y]))
  const first = years[0].year, last = years[years.length - 1].year
  const all = Array.from({ length: last - first + 1 }, (_, i) => byYear.get(first + i) ?? { year: first + i, batches: 0, permits: 0 })
  const max = Math.max(...all.map(y => y.batches), 1)
  const peak = all.find(y => y.batches === max)?.year
  const H = 72
  const gap = all.some(y => y.year === 2021)
  const col = { flex: '1 1 0', maxWidth: 44 } as const
  return (
    <figure style={{ margin: 0 }}>
      <figcaption className="sr-only">每年開工建照批數</figcaption>
      {/* 長條區：底線＝基線；每欄整欄高度都是 hover 範圍（比長條本身大） */}
      <div role="list" style={{ display: 'flex', alignItems: 'stretch', gap: 6, height: H, marginTop: 18, borderBottom: '1px solid var(--border-strong)' }}>
        {all.map(y => {
          const h = y.batches ? Math.max(3, (y.batches / max) * H) : 0
          const active = hover === y.year
          return (
            <div key={y.year} role="listitem" tabIndex={0} aria-label={`${y.year - 1911} 年 ${y.batches} 批、${y.permits} 張`}
                 onMouseEnter={() => setHover(y.year)} onMouseLeave={() => setHover(null)}
                 onFocus={() => setHover(y.year)} onBlur={() => setHover(null)}
                 style={{ ...col, position: 'relative', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', outline: 'none', cursor: 'default' }}>
              {(active || y.year === peak) && (
                <span className="mono" style={{
                  position: 'absolute', bottom: h + 4, left: '50%', transform: 'translateX(-50%)', whiteSpace: 'nowrap', zIndex: 1,
                  fontSize: 'var(--text-3xs)', color: 'var(--text-default)', lineHeight: 1.4,
                  ...(active ? { background: 'var(--surface-card)', border: '1px solid var(--border-card)', borderRadius: 4, padding: '0 4px' } : {}),
                }}>
                  {active ? `${y.batches} 批・${y.permits} 張` : y.batches}
                </span>
              )}
              <div style={{ height: h, background: 'var(--accent)', opacity: hover == null || active ? 1 : 0.55,
                borderRadius: '4px 4px 0 0', transition: 'opacity .15s' }} />
            </div>
          )
        })}
      </div>
      <div aria-hidden style={{ display: 'flex', gap: 6, marginTop: 4 }}>
        {all.map(y => (
          <span key={y.year} className="mono" style={{ ...col, textAlign: 'center', fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>
            {rocYear(y.year)}{y.year === 2021 ? '*' : ''}
          </span>
        ))}
      </div>
      {gap && <p className="bd-fine" style={{ marginTop: 6 }}>* 110 年 8 月 11 日～12 月底開工的資料原始檔缺漏，該年偏低。</p>}
    </figure>
  )
}
