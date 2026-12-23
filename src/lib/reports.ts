/**
 * 報告頁（/reports）共用型別與格式化（前後端都會用，不可 import 伺服器端模組）
 */

export type Seg = 'pre' | 'new'
export type BuildingType = '住宅大樓' | '華廈' | '透天厝' | '公寓' | '套房'
/** 房數分組：'0' = 未標示（0 房或空白） */
export type RoomBucket = '1' | '2' | '3' | '4+' | '0'

export interface BatchInfo {
  date: string          // 寫入日（台灣日期，YYYY-MM-DD）
  exN: number           // 收到的成屋筆數（未篩選）
  preN: number          // 收到的預售筆數（未篩選）
  maxTd: string | null  // 本批最新交易日
  rescan: boolean       // 補掃舊資料（不當「上一批」比較）
}

export interface PriceStat {
  n: number
  avgUp: number | null; medUp: number | null
  avgTp: number | null; medTp: number | null
  avgPing: number | null
}

export interface SegSummary extends PriceStat {
  byType: ({ bt: BuildingType } & PriceStat)[]
  prev: { n: number; avgUp: number | null; avgTp: number | null } | null
}

export interface RoomStat { rb: RoomBucket; n: number; avgUp: number | null; avgTp: number | null; avgPing: number | null }

export interface ProjectNew { district: string; name: string; n: number; avgUp: number; avgTp: number; pmin: number; pmax: number; bt: string }
export interface ProjectChg { district: string; name: string; n: number; avgUp: number; histUp: number; histN: number; diffPct: number }
export interface AnchorRow { district: string; address: string; bt: string; floor: string | null; age: number | null; ping: number; up: number; tp: number }
export interface DetailRow {
  id: string; seg: Seg; date: string; district: string; name: string; isProject: boolean
  bt: string; floor: string | null; rooms: number | null; age: number | null
  ping: number | null; up: number; tp: number
  /** 重劃區／生活圈代號（zones.ts）；2026-12-22 以前的存檔沒有這欄 */
  zone?: string | null
}

/* ── 分區（2026-12-22 加入，較早的凍結檔沒有） ── */

export interface AreaStat { n: number; avgUp: number | null; avgTp: number | null }
/** 前 N 批落在重劃區／生活圈的一筆 */
export interface ZoneBaseRow {
  zone: string; seg: Seg; district: string; project: string | null
  bt: string; rooms: number | null; ping: number | null; up: number; tp: number
}
/** 土地使用分區：住、商、工、丁種建地、甲乙丙建地、都市農業、農牧、公設道路、其他 */
export type LandClass = 'res' | 'com' | 'ind' | 'nind' | 'nbld' | 'uagr' | 'nagr' | 'pub' | 'oth'
/** ok＝可比筆數；p25/p50/p75＝地坪單價（萬/坪）、ping＝面積中位數（坪），都只算可比的 */
export interface LandStat { cls: LandClass; n: number; ok: number; p25: number | null; p50: number | null; p75: number | null; ping: number | null }
export interface AreaContent {
  /** 基準用的期間（新到舊）。旬報：前面最多 9 個一般批次的寫入日，不含本批與補掃；月報：前 3 個交易月 */
  baseDates: string[]
  /** 沒有值＝批次（旬報） */
  unit?: 'month'
  /** 產生當時的重劃區清單（之後改規則不影響舊報告） */
  zones: { id: string; name: string; district: string }[]
  /** 行政區 → 市場 → 前 N 批合計 */
  district: Record<string, Partial<Record<Seg, AreaStat>>>
  zoneRows: ZoneBaseRow[]
  land: { all: LandStat[]; district: Record<string, LandStat[]> }
}

/** 凍結存檔資訊（網站顯示用；Google Drive 檔案 id 是使用者私人的，不對外） */
export interface ArchiveInfo {
  version: number
  versions: number[]       // 這一期全部版本（新到舊）
  generatedAt: string      // 產生時間（資料庫 timestamptz 字串）
  pdfUrl: string | null    // Storage 公開下載網址；PDF 還沒產生時為 null
}

/** 旬報與月報共用的內容 */
export interface ReportCore {
  recv: { ex: number; pre: number; land: number; cancel: number }
  pre: SegSummary
  neu: SegSummary
  rooms: Record<Seg, Partial<Record<'住宅大樓' | '華廈', RoomStat[]>>>
  /** 成屋互斥漏斗（key 見 queries/reports.ts 的 g 分類） */
  funnel: Record<string, number>
  /** 參考：屋齡 6–10、11 年以上、補登舊件 */
  bands: Record<'mid' | 'old' | 'late', { n: number; avgUp: number | null; medUp: number | null } | undefined>
  newProjects: ProjectNew[]
  changes: ProjectChg[]
  anchors: AnchorRow[]
  rows: DetailRow[]
  /** 分區資料；2026-12-22 以前的凍結檔沒有 */
  areas?: AreaContent
}

/** 旬報的凍結內容 */
export interface BatchContent extends ReportCore {
  batch: BatchInfo
  prevDate: string | null
}

/* ── 月報（以交易月份為單位） ── */

/** 資料到齊程度：用過去各月「同一時點」已收到的比例估計 */
export interface Progress {
  /** 估計已收到的比例（0–1，過去同期的中位數）；null＝沒有可參考的月份 */
  share: number | null
  lo: number | null; hi: number | null
  /** 參考了幾個月 */
  refs: number
  /** 過去同一時點的平均單價，與最後結果的差（萬/坪，最小、最大） */
  errLo: number | null; errHi: number | null
  /** 上個月在同一時點的筆數與均價（同進度比較用）；null＝沒有紀錄 */
  prevThen: { n: number; avgUp: number; avgTp: number } | null
}
/** 收到這個比例以上就視為到齊 */
export const SETTLED = 0.95
/** 還沒到齊＝初估 */
export const isEarly = (p: Pick<Progress, 'share'>) => p.share != null && p.share < SETTLED

/** share：這個月估計已收到的比例，1＝到齊、null＝無從估計 */
export interface TrendPoint { month: string; seg: Seg; bt: 'all' | 'tower'; n: number; avgUp: number | null; medUp: number | null; avgTp: number | null; share: number | null }
export interface ProjectRank {
  district: string; name: string; bt: string; n: number; avgUp: number; avgTp: number
  /** 本月以前的均價與戶數；null＝首次成交 */
  histUp: number | null; histN: number; diffPct: number | null
}
export interface MonthContent extends ReportCore {
  /** 交易月份 YYYY-MM */
  month: string
  /** 資料收到哪一批（寫入日） */
  asOf: string
  progress: Record<Seg, Progress>
  /** 土地筆數的平常水準：過去 12 個月的中位數 */
  landUsual: number | null
  /** 近 13 個月（含本月） */
  trend: TrendPoint[]
  projects: ProjectRank[]
}

interface Served {
  /** 有凍結存檔時為該版資訊；null＝即時計算 */
  archive: ArchiveInfo | null
}
/** batches／months：期別選單（永遠即時查，不凍結） */
export interface BatchReport extends BatchContent, Served { batches: BatchInfo[] }
export interface MonthReport extends MonthContent, Served { months: string[] }
export type AnyReport = BatchReport | MonthReport

/** Storage 上的凍結檔（JSON）格式；schema 改版時要讓網站還能讀舊版 */
interface Archived<K extends string, C> {
  schema: 1
  kind: K
  /** 旬報：批次寫入日 YYYY-MM-DD；月報：交易月份 YYYY-MM */
  period: string
  version: number
  generatedAt: string
  content: C
}
export type ArchivedBatch = Archived<'batch', BatchContent>
export type ArchivedMonth = Archived<'month', MonthContent>
export type ReportKind = 'batch' | 'month'

/** Storage 空間名稱與檔案路徑：batch/2026-12-21/v1.json、month/2026-10/v1.pdf */
export const REPORT_BUCKET = 'reports'
export const archivePath = (kind: ReportKind, period: string, version: number, ext: 'json' | 'pdf') => `${kind}/${period}/v${version}.${ext}`
/** 下載與 Drive 上的檔名：旬報_115-12-21.pdf、月報_115-10.pdf，第 2 版起加「_第2版」 */
export function pdfFileName(kind: ReportKind, period: string, version: number): string {
  return `${kind === 'month' ? '月報' : '旬報'}_${rocDate(period).replace(/\//g, '-')}${version > 1 ? `_第${version}版` : ''}.pdf`
}
/** Storage 公開網址；download 有值時瀏覽器會用這個檔名下載 */
export function storagePublicUrl(supabaseUrl: string, path: string, download?: string): string {
  const base = `${supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${REPORT_BUCKET}/${path}`
  return download ? `${base}?download=${encodeURIComponent(download)}` : base
}

/** 型態顯示順序與色票（系列色，見 globals.css） */
export const TYPE_META: Record<BuildingType, { short: string; color: string }> = {
  住宅大樓: { short: '大樓', color: 'var(--series-3)' },
  華廈:     { short: '華廈', color: 'var(--series-4)' },
  透天厝:   { short: '透天', color: 'var(--series-8)' },
  公寓:     { short: '公寓', color: 'var(--series-7)' },
  套房:     { short: '套房', color: 'var(--text-muted)' },
}
export const TYPE_ORDER = Object.keys(TYPE_META) as BuildingType[]

export const ROOM_META: Record<RoomBucket, { label: string; color: string }> = {
  '1':  { label: '1房',    color: 'var(--series-7)' },
  '2':  { label: '2房',    color: 'var(--series-5)' },
  '3':  { label: '3房',    color: 'var(--series-6)' },
  '4+': { label: '4房以上', color: 'var(--text-muted)' },
  '0':  { label: '未標示',  color: 'var(--text-faint)' },
}
export const ROOM_ORDER: RoomBucket[] = ['1', '2', '3', '4+', '0']

/** 市場識別色：預售 brass、新成屋 clay */
export const SEG_META: Record<Seg, { label: string; color: string; tint: string; wash: string }> = {
  pre: { label: '預售', color: 'var(--brass-500)', tint: 'var(--brass-400)', wash: 'rgba(217,145,42,0.12)' },
  new: { label: '新成屋', color: 'var(--clay-500)', tint: 'var(--clay-400)', wash: 'rgba(192,97,61,0.14)' },
}

/** 樣本少於這個數：表格標「樣本少」、不畫圓餅（改列件數） */
export const SMALL_N = 10
/** 平均高於中位數這個比例以上，標「高價案拉動」 */
export const SKEW_FLAG = 0.08
/** 既有建案異動門檻：本批均價偏離本案歷史 ±5% */
export const CHG_FLAG_PCT = 5

/** 民國日期：'2026-12-21' → '115/12/21'；只有年月時 '2026-10' → '115/10' */
export function rocDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.split('-').map(Number)
  return `${y - 1911}/${String(m).padStart(2, '0')}${d ? `/${String(d).padStart(2, '0')}` : ''}`
}
/** '2026-10' → '115 年 10 月' */
export function rocMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return `${y - 1911} 年 ${m} 月`
}
/** 月份加減：addMonths('2026-01', -1) → '2025-12' */
export function addMonths(ym: string, k: number): string {
  const [y, m] = ym.split('-').map(Number)
  const t = y * 12 + (m - 1) + k
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
}
export const monthDiff = (a: string, b: string) => {
  const [ay, am] = a.split('-').map(Number), [by, bm] = b.split('-').map(Number)
  return (ay - by) * 12 + (am - bm)
}

/** ISO 時間 → 台灣時間民國格式：'2026-12-21T12:03:00Z' → '115/12/21 20:03' */
export function rocDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return '—'
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(t).map(x => [x.type, x.value]))
  return `${Number(p.year) - 1911}/${p.month}/${p.day} ${p.hour}:${p.minute}`
}

export const fmt1 = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(1))
export const fmtInt = (v: number | null | undefined) => (v == null ? '—' : Math.round(v).toLocaleString())

/** 全形數字、英文轉半形，建案名的「?」（原始資料遺失的罕用字）換成 ▢ */
export function cleanText(s: string): string {
  return s.normalize('NFKC').replace(/\?/g, '▢').replace(/\s+/g, ' ').trim()
}

/** 地址：去掉「臺南市」與開頭的行政區（表格另有行政區欄） */
export function shortAddress(address: string, district: string): string {
  let a = cleanText(address).replace(/^(臺南市|台南市)/, '')
  if (district && a.startsWith(district)) a = a.slice(district.length)
  return a
}

const ZH_DIGIT: Record<string, number> = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
/** 中文數字（到百位）轉數字：'十二' → 12、'二十一' → 21 */
function zhNumber(s: string): number | null {
  if (!s) return null
  if (/^\d+$/.test(s)) return Number(s)
  let total = 0, cur = 0
  for (const ch of s) {
    if (ch in ZH_DIGIT) cur = ZH_DIGIT[ch]
    else if (ch === '十') { total += (cur || 1) * 10; cur = 0 }
    else if (ch === '百') { total += (cur || 1) * 100; cur = 0 }
    else return null
  }
  return total + cur
}

/** 樓層：'十二層' → '12F'、'全' 原樣；多層（'二層，三層'）取第一個再加「+」 */
export function fmtFloor(floor: string | null | undefined): string {
  if (!floor) return '—'
  const f = cleanText(floor)
  if (f.startsWith('全')) return '全'
  const parts = f.split(/[，,、]/)
  const m = parts[0].match(/^(地下)?([零一二兩三四五六七八九十百\d]+)層/)
  if (!m) return f.length > 6 ? `${f.slice(0, 6)}…` : f
  const n = zhNumber(m[2])
  if (n == null) return f
  return `${m[1] ? 'B' : ''}${n}F${parts.length > 1 ? '+' : ''}`
}

/** 平均偏離中位數的比例（> SKEW_FLAG 要標示） */
export function skew(avg: number | null, med: number | null): number | null {
  if (avg == null || med == null || med === 0) return null
  return avg / med - 1
}
