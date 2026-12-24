import { NextRequest, NextResponse } from 'next/server'
import {
  fetchArchiveBatches, fetchArchiveStats, fetchCompany, fetchCompanyBrand, fetchCompanyProjects, fetchDataEnd, fetchPartners,
} from '@/lib/queries/companies'
import type { Row } from '@/lib/queries/client'
import type {
  ArchiveBatch, CompanyArchive, CompanyBrand, CompanyPartner, CompanyProject, CompanyRef, CompanySummary, ProjectPartner,
  ProjectResale, ProjectSales,
} from '@/components/companies/types'

const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v))
const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v))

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

const DAY = 86_400_000
/** 實價登錄約 45～60 天後才揭露：資料截止日往前 60 天才算「資料完整」 */
const LAG_DAYS = 60
/** 轉手比較至少要有的樣本數（太少的話剛好幾戶高樓層或邊間就會失真） */
const MIN_SAMPLE = 5

/** 去化 */
function salesOf(r: Row, totalUnits: number | null, dataEnd: string | null): ProjectSales | null {
  const unitsSold = num(r.units_sold)
  if (!unitsSold) return null
  const firstSale = str(r.first_sale)
  const complete = dataEnd ? Date.parse(dataEnd) - LAG_DAYS * DAY : null
  const full6m = !!(firstSale && complete && Date.parse(firstSale) + 183 * DAY <= complete)
  return {
    unitsSold,
    ratio:        totalUnits ? unitsSold / totalUnits : null,
    ratio6m:      totalUnits && full6m ? (num(r.sold_6m) ?? 0) / totalUnits : null,
    monthsToHalf: monthsBetween(firstSale, str(r.half_sale)),
    firstSale,
  }
}

/** 轉手 vs 預售 */
function resaleOf(r: Row): ProjectResale | null {
  const n = num(r.re_n) ?? 0
  if (!n) return null
  const price = num(r.re_price)
  const prePrice = num(r.pre_price)
  const enough = n >= MIN_SAMPLE && (num(r.pre_n) ?? 0) >= MIN_SAMPLE && !!price && !!prePrice
  const premium = enough ? price! / prePrice! - 1 : null
  const reDate = str(r.re_date), preDate = str(r.pre_date)
  const years = enough && reDate && preDate ? (Date.parse(reDate) - Date.parse(preDate)) / (365.25 * DAY) : null
  const annualized = premium != null && years != null && years >= 1 ? Math.pow(1 + premium, 1 / years) - 1 : null
  return { n, price, prePrice, premium, annualized, years }
}

/** 公司頁：基本資料 + 歷年建案 + 摘要 +（第二階段）建照舊檔、常合作、品牌 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id: raw } = await ctx.params
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: '公司代號不正確' }, { status: 400 })
  }

  try {
    // 第二階段的查詢失敗（資料表還沒建）時回 null，頁面只顯示第一階段內容
    const optional = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null)
    const [company, rows, dataEnd, stats, batchRows, partnerRows, brandRow] = await Promise.all([
      fetchCompany(id), fetchCompanyProjects(id), optional(fetchDataEnd()),
      optional(fetchArchiveStats(id)), optional(fetchArchiveBatches(id)), optional(fetchPartners(id)), optional(fetchCompanyBrand(id)),
    ])
    if (!company) return NextResponse.json({ error: '查無此公司' }, { status: 404 })

    const projects: CompanyProject[] = rows.map(r => {
      const permitDate = str(r.permit_date)
      const firstRegDate = str(r.first_reg_date)
      const totalUnits = num(r.total_units)
      const all = (r.partners as ProjectPartner[] | null) ?? []
      return {
        name:         String(r.project_name),
        district:     str(r.district) ?? '',
        totalUnits,
        address:      str(r.address),
        mainUse:      str(r.main_use),
        material:     str(r.main_material),
        permitDate,
        firstRegDate,
        buildMonths:  monthsBetween(permitDate, firstRegDate),
        roles:        (r.roles as string[] | null) ?? [],
        txCount:      num(r.tx_count) ?? 0,
        txName:       str(r.tx_name),
        firstTx:      str(r.first_tx),
        lastTx:       str(r.last_tx),
        priceMedian:  num(r.price_median),
        totalMedian:  num(r.total_median),
        areaMedian:   num(r.area_median),
        partners:     all.filter(x => x.role !== 'contractor'),
        contractors:  all.filter(x => x.role === 'contractor'),
        permits:      (r.permits as string[] | null) ?? [],
        individualCoBuilder: Boolean(r.builder_individual),
        sales:        salesOf(r, totalUnits, dataEnd),
        resale:       resaleOf(r),
      }
    })

    const districts = new Map<string, number>()
    for (const p of projects) if (p.district) districts.set(p.district, (districts.get(p.district) ?? 0) + 1)
    const years = projects.map(p => p.permitDate?.slice(0, 4)).filter(Boolean).map(Number)
    const resaleOk = projects.filter(p => p.resale?.premium != null)

    const summary: CompanySummary = {
      projects:     projects.length,
      totalUnits:   projects.reduce((s, p) => s + (p.totalUnits ?? 0), 0),
      completed:    projects.filter(p => p.firstRegDate).length,
      firstYear:    years.length ? Math.min(...years) : null,
      lastYear:     years.length ? Math.max(...years) : null,
      buildMonthsMedian: median(projects.map(p => p.buildMonths).filter((m): m is number => m != null)),
      priceMedianOfProjects: median(projects.map(p => p.priceMedian).filter((m): m is number => m != null)),
      districts:    [...districts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
      ratio6mMedian:      median(projects.map(p => p.sales?.ratio6m).filter((m): m is number => m != null)),
      monthsToHalfMedian: median(projects.map(p => p.sales?.monthsToHalf).filter((m): m is number => m != null)),
      resaleProjects:     resaleOk.length,
      annualizedMedian:   median(resaleOk.map(p => p.resale?.annualized).filter((m): m is number => m != null)),
    }

    const archive: CompanyArchive | null = stats && batchRows && num(stats.batches)
      ? {
          batches:   num(stats.batches) ?? 0,
          permits:   num(stats.permits) ?? 0,
          years:     (stats.years as CompanyArchive['years'] | null) ?? [],
          districts: (stats.districts as CompanyArchive['districts'] | null) ?? [],
          list:      batchRows.map((b): ArchiveBatch => ({
            key:         String(b.batch_key),
            roles:       (b.roles as string[] | null) ?? [],
            permits:     num(b.permits) ?? 1,
            firstPermit: String(b.first_permit),
            issuedOn:    str(b.issued_on),
            startedFrom: str(b.started_from),
            startedTo:   str(b.started_to),
            district:    str(b.district),
            individual:  Boolean(b.individual),
            projectName: str(b.project_name),
            partners:    (b.partners as ProjectPartner[] | null) ?? [],
          })),
        }
      : null

    const partners: CompanyPartner[] | null = partnerRows
      ? partnerRows.map(p => ({
          id: Number(p.id), name: String(p.name), role: String(p.role),
          cases: num(p.cases) ?? 0, firstYear: num(p.first_year), lastYear: num(p.last_year),
        }))
      : null

    const b = brandRow?.brand as { brand_id: number; name: string; status: string; evidence: string | null } | null | undefined
    const brand: CompanyBrand | null = b
      ? { id: Number(b.brand_id), name: b.name, status: b.status, evidence: b.evidence,
          members: (brandRow?.members as CompanyBrand['members'] | null) ?? [] }
      : null
    const sameAddress = (brandRow?.same_address as CompanyRef[] | null) ?? []

    return NextResponse.json({
      company: {
        id,
        name:          String(company.name),
        taxId:         str(company.tax_id),
        capital:       num(company.capital),
        establishedOn: str(company.established_on),
        industry:      str(company.industry),
      },
      summary,
      projects,
      archive,
      partners,
      brand,
      sameAddress,
      dataEnd,
    })
  } catch (err) {
    console.error('[/api/companies/[id]]', err)
    return NextResponse.json({ error: '查詢失敗' }, { status: 500 })
  }
}
