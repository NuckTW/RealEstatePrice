'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { LandMarketResponse } from '@/lib/land'
import { LAND_CSS, useLandFetch } from './landUi'
import LandMarket from './LandMarket'
import LandDeals, { DEFAULT_DEAL_FILTER, type DealFilter } from './LandDeals'
import LandSectionsTable, { DEFAULT_SECTION_FILTER, type SectionFilter } from './LandSectionsTable'
import LandCalculator from './LandCalculator'

const SECTIONS = [
  { id: 'market',   label: '行情',     desc: '各分區地坪單價季走勢與各區比較（行情交易：已排除持分、特殊關係、協議價購、公設保留地、道路用地、政府標讓售、未滿 10 坪）' },
  { id: 'deals',    label: '獵地清單', desc: '逐筆土地交易，依行政區、分區、面積、期間篩選；可切換看全部交易' },
  { id: 'sections', label: '地段行情', desc: '同一地段的成交價區間，點地段名稱看逐筆交易' },
  { id: 'calc',     label: '銷坪試算', desc: '地坪單價換成每銷坪土地成本，對照該區預售行情' },
] as const

function Section({ id, children }: { id: (typeof SECTIONS)[number]['id']; children: ReactNode }) {
  const s = SECTIONS.find(x => x.id === id)!
  return (
    <section id={id} aria-labelledby={`${id}-h`} style={{ scrollMarginTop: 'calc(var(--nav-h) + 56px)', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <h2 id={`${id}-h`} style={{ margin: 0, fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-bold)', color: 'var(--text-strong)' }}>{s.label}</h2>
        <p style={{ margin: '2px 0 0', fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>{s.desc}</p>
      </div>
      {children}
    </section>
  )
}

/**
 * 土地頁：行情 → 獵地清單 → 地段行情 → 銷坪試算，一頁錨點分段（同市場頁）。
 * 不吃全站交易篩選列（那是房地交易用的），各段自帶篩選；上方行政區會同步帶到下面各段。
 */
export default function LandSections() {
  const [active, setActive] = useState<string>('market')
  const [district, setDistrict] = useState('')
  const [deals, setDeals] = useState<DealFilter>(DEFAULT_DEAL_FILTER)
  const [sections, setSections] = useState<SectionFilter>(DEFAULT_SECTION_FILTER)

  const m = useLandFetch<LandMarketResponse>(`/api/land/market${district ? `?district=${encodeURIComponent(district)}` : ''}`)
  // 換行政區時舊資料是別區的，先顯示骨架（各區表與預售對照不分區，試算可以沿用）
  const market = m.loading ? null : m.data
  const marketErr = m.error

  // 上方行政區一換，獵地清單與地段行情跟著換（地段條件清掉，避免跨區殘留）
  const pickDistrict = useCallback((d: string) => {
    setDistrict(d)
    setDeals(f => ({ ...f, district: d, section: '' }))
    setSections(f => ({ ...f, district: d }))
  }, [])

  // 從地段行情點地段：切獵地清單並捲過去
  const pickSection = useCallback((section: string, d: string) => {
    setDeals(f => ({ ...f, section, district: d, zone: sections.zone, years: sections.years }))
    document.getElementById('deals')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [sections.zone, sections.years])

  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (!id) return
    const t = setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 60)
    return () => clearTimeout(t)
  }, [])

  // 捲動時標示目前段落：callback 只帶「狀態有變」的段落，所以自己記住所有可見段落，取最上面那段
  useEffect(() => {
    const visible = new Set<string>()
    const io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.isIntersecting) visible.add(e.target.id)
        else visible.delete(e.target.id)
      }
      pick()
    }, { rootMargin: '-120px 0px -55% 0px' })
    // 最後一段比較短，捲到頁底時上一段還在判斷區內，頁底一律標最後一段
    const atBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
    const pick = () => {
      const id = atBottom() ? SECTIONS[SECTIONS.length - 1].id : SECTIONS.find(s => visible.has(s.id))?.id
      if (id) setActive(id)
    }
    SECTIONS.forEach(s => { const el = document.getElementById(s.id); if (el) io.observe(el) })
    window.addEventListener('scroll', pick, { passive: true })
    return () => { io.disconnect(); window.removeEventListener('scroll', pick) }
  }, [])

  return (
    <div style={{ maxWidth: 1400, margin: '0 auto', paddingLeft: 'max(20px, env(safe-area-inset-left, 0px))', paddingRight: 'max(20px, env(safe-area-inset-right, 0px))', paddingBottom: 40 }}>
      <div style={{ padding: '20px 0 4px' }}>
        <h1 style={{ margin: 0, fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', color: 'var(--text-strong)' }}>土地</h1>
      </div>

      <nav aria-label="土地頁段落" className="ld-anchors">
        {SECTIONS.map(s => (
          <a key={s.id} href={`#${s.id}`} data-on={active === s.id || undefined} aria-current={active === s.id ? 'location' : undefined}>{s.label}</a>
        ))}
      </nav>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 40, paddingTop: 12 }}>
        <Section id="market">
          {marketErr
            ? <div style={{ padding: 24, color: 'var(--text-faint)', fontSize: 'var(--text-sm)' }}>{marketErr}</div>
            : <LandMarket data={market} district={district} onDistrict={pickDistrict} />}
        </Section>
        <Section id="deals"><LandDeals filter={deals} onChange={setDeals} /></Section>
        <Section id="sections"><LandSectionsTable filter={sections} onChange={setSections} onPick={pickSection} /></Section>
        <Section id="calc"><LandCalculator market={m.data} district={district} /></Section>
      </div>

      <p style={{ marginTop: 40, paddingTop: 16, borderTop: '1px solid var(--border-card)', fontSize: 'var(--text-2xs)', color: 'var(--text-faint)', textAlign: 'center' }}>
        資料來源：內政部不動產交易實價查詢服務網（土地交易，108 年第 3 季起） ｜ 僅供參考，不構成投資建議
      </p>

      <style>{`
        .ld-anchors { position: sticky; top: var(--nav-h); z-index: 1500; display: flex; gap: 4px;
          padding: 8px 0; margin: 0 -4px; background: var(--bg-app); border-bottom: 1px solid var(--border-card); overflow-x: auto; }
        .ld-anchors a { flex-shrink: 0; height: 30px; display: inline-flex; align-items: center; padding: 0 14px; border-radius: 999px;
          font-size: var(--text-xs); font-weight: var(--weight-semibold); color: var(--text-muted); text-decoration: none; }
        .ld-anchors a:hover { color: var(--text-default); background: var(--surface-hover); }
        .ld-anchors a[data-on] { color: var(--accent-tint); background: var(--accent-wash); }
        .ld-kpi-top { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
        .ld-zone-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; padding-top: 10px; border-top: 1px solid var(--border-card); }
        .ld-zone { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .ld-big { font-size: var(--text-xl); font-weight: var(--weight-bold); color: var(--text-strong); font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
        .ld-calc { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 16px; }
        .ld-calc-in { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 14px 16px; align-content: start; }
        .ld-calc-out { display: flex; flex-direction: column; gap: 12px; padding: 12px 14px; border-radius: var(--radius-lg); background: var(--surface-control); }
        @media (max-width: 900px) {
          .ld-zone-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
          .ld-calc { grid-template-columns: 1fr; }
        }
        @media (max-width: 520px) {
          .ld-zone-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .ld-big { font-size: var(--text-lg); }
        }
        ${LAND_CSS}
      `}</style>
    </div>
  )
}
