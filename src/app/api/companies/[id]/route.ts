import { NextRequest, NextResponse } from 'next/server'
import { fetchCompany, fetchCompanyProjects } from '@/lib/queries/companies'
import type { CompanyProject, CompanySummary } from '@/components/companies/types'

const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v))

/** 兩個 YYYY-MM-DD 相差幾個月（建照 → 第1次登記＝實際興建工期） */
function monthsBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null
  const [ya, ma] = a.split('-').map(Number)
  const [yb, mb] = b.split('-').map(Number)
  const m = (yb - ya) * 12 + (mb - ma)
  return m >= 0 && m < 240 ? m : null
}

function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** 公司頁：基本資料 + 歷年建案 + 摘要 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id: raw } = await ctx.params
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: '公司代號不正確' }, { status: 400 })
  }

  try {
    const [company, rows] = await Promise.all([fetchCompany(id), fetchCompanyProjects(id)])
    if (!company) return NextResponse.json({ error: '查無此公司' }, { status: 404 })

    const projects: CompanyProject[] = rows.map(r => {
      const permitDate = (r.permit_date as string | null) ?? null
      const firstRegDate = (r.first_reg_date as string | null) ?? null
      return {
        name:         String(r.project_name),
        district:     (r.district as string | null) ?? '',
        totalUnits:   num(r.total_units),
        address:      (r.address as string | null) ?? null,
        mainUse:      (r.main_use as string | null) ?? null,
        material:     (r.main_material as string | null) ?? null,
        permitDate,
        firstRegDate,
        buildMonths:  monthsBetween(permitDate, firstRegDate),
        roles:        (r.roles as string[] | null) ?? [],
        txCount:      num(r.tx_count) ?? 0,
        txName:       (r.tx_name as string | null) ?? null,
        firstTx:      (r.first_tx as string | null) ?? null,
        lastTx:       (r.last_tx as string | null) ?? null,
        priceMedian:  num(r.price_median),
        totalMedian:  num(r.total_median),
        areaMedian:   num(r.area_median),
        partners:     (r.partners as CompanyProject['partners'] | null) ?? [],
        permits:      (r.permits as string[] | null) ?? [],
        individualCoBuilder: Boolean(r.builder_individual),
      }
    })

    const districts = new Map<string, number>()
    for (const p of projects) if (p.district) districts.set(p.district, (districts.get(p.district) ?? 0) + 1)
    const years = projects.map(p => p.permitDate?.slice(0, 4)).filter(Boolean).map(Number)

    const summary: CompanySummary = {
      projects:     projects.length,
      totalUnits:   projects.reduce((s, p) => s + (p.totalUnits ?? 0), 0),
      completed:    projects.filter(p => p.firstRegDate).length,
      firstYear:    years.length ? Math.min(...years) : null,
      lastYear:     years.length ? Math.max(...years) : null,
      buildMonthsMedian: median(projects.map(p => p.buildMonths).filter((m): m is number => m != null)),
      priceMedianOfProjects: median(projects.map(p => p.priceMedian).filter((m): m is number => m != null)),
      districts:    [...districts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    }

    return NextResponse.json({
      company: {
        id,
        name:          String(company.name),
        taxId:         (company.tax_id as string | null) ?? null,
        capital:       num(company.capital),
        establishedOn: (company.established_on as string | null) ?? null,
        industry:      (company.industry as string | null) ?? null,
      },
      summary,
      projects,
    })
  } catch (err) {
    console.error('[/api/companies/[id]]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
