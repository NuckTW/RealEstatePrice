/** 建商查詢（/projects/builders）前後端共用型別 */

export type CompanyRoleFilter = 'all' | 'builder' | 'contractor'

export interface CompanyRef { id: number; name: string }

/** 搜尋結果列 */
export interface CompanyHit {
  id: number
  name: string
  projects: number               // 預售建案數
  builderProjects: number
  contractorProjects: number
  totalUnits: number | null
  firstYear: number | null       // 預售建照年與舊檔開工年取最早／最晚
  lastYear: number | null
  batches: number                // 建照舊檔批數（105～112 年開工；一批＝同起造、同承造、發照日相近的建照）
  builderBatches: number
  contractorBatches: number
  districts: { name: string; count: number }[]
  /** 因旗下建案名命中（而非公司名）時，列出命中的建案 */
  viaProjects: string[]
  brand: { id: number; name: string; size: number } | null
}

export interface ProjectPartner { id: number; name: string; role: string; source?: string }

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
  partners: ProjectPartner[]     // 同案其他公司（不含承造人）
  contractors: ProjectPartner[]  // 承造人（本公司不是承造人時才有）
  permits: string[]
  /** 起造人另含自然人（不顯示姓名） */
  individualCoBuilder: boolean
  sales: ProjectSales | null
  resale: ProjectResale | null
}

/** 去化：預售成交戶數（戶別去重）／備查總戶數；合建地主戶、保留戶不會出現在實價登錄，比例偏低屬正常 */
export interface ProjectSales {
  unitsSold: number
  ratio: number | null           // 成交戶數 / 總戶數
  ratio6m: number | null         // 開賣 6 個月內成交戶數 / 總戶數（開賣未滿 6 個月＋資料延遲期間不算）
  monthsToHalf: number | null    // 第一筆成交到成交戶數達總戶數一半的月數
  firstSale: string | null
}

/** 轉手：完工後成屋轉手中位單價 vs 預售中位單價（同口徑排除車位、店面、特殊關係） */
export interface ProjectResale {
  n: number                      // 成屋轉手筆數
  price: number | null           // 萬/坪
  prePrice: number | null
  premium: number | null         // 轉手 / 預售 − 1（樣本不足為 null）
  annualized: number | null      // 年化（兩邊中位成交日相隔 ≥ 1 年才算）
  years: number | null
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
  ratio6mMedian: number | null           // 各案「開賣半年去化率」中位數
  monthsToHalfMedian: number | null
  resaleProjects: number                 // 有足夠轉手樣本的建案數
  annualizedMedian: number | null        // 各案轉手年化報酬中位數
}

/** 建照舊檔的一批（透天常一戶一照，同起造人、承造人、發照日相近的建照併成一批） */
export interface ArchiveBatch {
  key: string
  roles: string[]
  permits: number
  firstPermit: string
  issuedOn: string | null
  startedFrom: string | null
  startedTo: string | null
  district: string | null
  individual: boolean            // 起造人為自然人（不顯示姓名）
  projectName: string | null     // 對到的預售建案
  partners: ProjectPartner[]
}

export interface CompanyArchive {
  batches: number
  permits: number
  years: { year: number; batches: number; permits: number }[]
  districts: { name: string; count: number }[]
  list: ArchiveBatch[]
}

/** 常合作公司（起造人看承造人，承造人看起造人） */
export interface CompanyPartner {
  id: number
  name: string
  role: string
  cases: number
  firstYear: number | null
  lastYear: number | null
}

export interface CompanyBrand {
  id: number
  name: string
  status: string                 // auto | confirmed
  evidence: string | null
  members: { id: number; name: string; projects: number; units: number; batches: number; contractorBatches?: number }[]
}

export interface CompanyDetail {
  company: { id: number; name: string; taxId: string | null; capital: number | null; establishedOn: string | null; industry: string | null }
  summary: CompanySummary
  projects: CompanyProject[]
  /** 以下需第二階段資料表；尚未建立時為 null */
  archive: CompanyArchive | null
  partners: CompanyPartner[] | null
  brand: CompanyBrand | null
  sameAddress: CompanyRef[]
  dataEnd: string | null
}

export const ROLE_LABEL: Record<string, string> = {
  builder: '起造人',
  contractor: '承造人',
  designer: '設計',
  sales: '代銷',
}

export const SOURCE_LABEL: Record<string, string> = {
  moi_buildcase: '預售備查',
  tainan_permit_archive: '工務局施工明細',
  newhouse_591: '591 新建案',
  manual: '人工補登',
  license_stub: '執照存根',
}
