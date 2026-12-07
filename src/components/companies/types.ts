/** 建商查詢（/projects/builders）前後端共用型別 */

export type CompanyRoleFilter = 'all' | 'builder' | 'contractor'

/** 搜尋結果列 */
export interface CompanyHit {
  id: number
  name: string
  projects: number
  builderProjects: number
  contractorProjects: number
  totalUnits: number | null
  firstYear: number | null
  lastYear: number | null
  districts: { name: string; count: number }[]
  /** 因旗下建案名命中（而非公司名）時，列出命中的建案 */
  viaProjects: string[]
}

export interface CompanyProject {
  name: string
  district: string
  totalUnits: number | null
  address: string | null
  mainUse: string | null
  material: string | null
  permitDate: string | null      // 建照核發日期 YYYY-MM-DD
  firstRegDate: string | null    // 第1次登記日期（有值＝已完工）
  buildMonths: number | null     // 建照 → 第1次登記的月數
  roles: string[]                // 'builder' | 'contractor' | 'designer' | 'sales'
  txCount: number                // 預售成交筆數
  txName: string | null          // 交易表裡的建案名寫法（連到地圖用）
  firstTx: string | null         // YYYY-MM
  lastTx: string | null
  priceMedian: number | null     // 萬/坪（排除特殊關係）
  totalMedian: number | null     // 萬
  areaMedian: number | null      // 坪
  partners: { id: number; name: string; role: string }[]
  permits: string[]
  /** 起造人另含自然人（不顯示姓名） */
  individualCoBuilder: boolean
}

export interface CompanySummary {
  projects: number
  totalUnits: number
  completed: number
  firstYear: number | null
  lastYear: number | null
  buildMonthsMedian: number | null
  priceMedianOfProjects: number | null
  districts: { name: string; count: number }[]
}

export interface CompanyDetail {
  company: { id: number; name: string; taxId: string | null; capital: number | null; establishedOn: string | null; industry: string | null }
  summary: CompanySummary
  projects: CompanyProject[]
}

export const ROLE_LABEL: Record<string, string> = {
  builder: '起造人',
  contractor: '承造人',
  designer: '設計',
  sales: '代銷',
}
