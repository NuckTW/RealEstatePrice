import { NextRequest, NextResponse } from 'next/server'
import { searchCompanies, type CompanyRole } from '@/lib/queries/companies'
import type { Row } from '@/lib/queries/client'
import type { CompanyHit } from '@/components/companies/types'

const ROLES: CompanyRole[] = ['all', 'builder', 'contractor']
const num = (v: unknown): number => Number(v) || 0
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v))

/** 搜尋建設公司／營造廠：?q=關鍵字（公司名或建案名）&role=all|builder|contractor */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  const q = (p.get('q') ?? '').trim().slice(0, 40)
  const role = ROLES.includes(p.get('role') as CompanyRole) ? (p.get('role') as CompanyRole) : 'all'

  try {
    let rows: Row[]
    try {
      rows = await searchCompanies(q, role)
    } catch (err) {
      // 第二階段資料表（建照舊檔、品牌）還沒建：退回只看預售建案的查詢
      console.warn('[/api/companies] v2 查詢失敗，改用第一階段查詢：', (err as Error)?.message ?? err)
      rows = await searchCompanies(q, role, 60, false)
    }
    const companies: CompanyHit[] = rows.map(r => ({
      id:                 Number(r.id),
      name:               String(r.name),
      projects:           num(r.projects),
      builderProjects:    num(r.builder_projects),
      contractorProjects: num(r.contractor_projects),
      totalUnits:         numOrNull(r.total_units),
      firstYear:          numOrNull(r.first_year),
      lastYear:           numOrNull(r.last_year),
      batches:            num(r.batches),
      builderBatches:     num(r.builder_batches),
      contractorBatches:  num(r.contractor_batches),
      districts:          r.districts_raw ? topDistricts(r.districts_raw as string[]) : parseDistricts((r.districts as string[] | null) ?? []),
      viaProjects:        ((r.via_projects as string[] | null) ?? []).slice(0, 3),
      brand:              r.brand_id ? { id: Number(r.brand_id), name: String(r.brand_name), size: num(r.brand_size) } : null,
    }))
    return NextResponse.json({ companies })
  } catch (err) {
    console.error('[/api/companies]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}

/** 第一階段：行政區清單依案數排序，取前 3 */
function topDistricts(list: string[]): { name: string; count: number }[] {
  const m = new Map<string, number>()
  for (const d of list) if (d) m.set(d, (m.get(d) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, count]) => ({ name, count }))
}

/** v2：SQL 已排序取前 3，格式 '區:數量' */
function parseDistricts(list: string[]): { name: string; count: number }[] {
  return list.map(s => {
    const i = s.lastIndexOf(':')
    return { name: s.slice(0, i), count: Number(s.slice(i + 1)) || 0 }
  })
}
