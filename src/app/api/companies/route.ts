import { NextRequest, NextResponse } from 'next/server'
import { searchCompanies, type CompanyRole } from '@/lib/queries/companies'

const ROLES: CompanyRole[] = ['all', 'builder', 'contractor']

/** 搜尋建設公司／營造廠：?q=關鍵字（公司名或建案名）&role=all|builder|contractor */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  const q = (p.get('q') ?? '').trim().slice(0, 40)
  const role = ROLES.includes(p.get('role') as CompanyRole) ? (p.get('role') as CompanyRole) : 'all'

  try {
    const rows = await searchCompanies(q, role)
    const companies = rows.map(r => ({
      id:                 Number(r.id),
      name:               String(r.name),
      projects:           Number(r.projects) || 0,
      builderProjects:    Number(r.builder_projects) || 0,
      contractorProjects: Number(r.contractor_projects) || 0,
      totalUnits:         r.total_units == null ? null : Number(r.total_units),
      firstYear:          r.first_year == null ? null : Number(r.first_year),
      lastYear:           r.last_year == null ? null : Number(r.last_year),
      districts:          topDistricts((r.districts as string[] | null) ?? []),
      viaProjects:        ((r.via_projects as string[] | null) ?? []).slice(0, 3),
    }))
    return NextResponse.json({ companies })
  } catch (err) {
    console.error('[/api/companies]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}

/** 行政區依案數排序，取前 3 */
function topDistricts(list: string[]): { name: string; count: number }[] {
  const m = new Map<string, number>()
  for (const d of list) if (d) m.set(d, (m.get(d) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, count]) => ({ name, count }))
}
