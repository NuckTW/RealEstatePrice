/**
 * 報告頁的分區：行政區、重劃區／生活圈的比較與單區切換（前端用凍結內容裡的逐筆資料計算，不再查資料庫）。
 *
 * 口徑：
 *   - 基準「前 N 批」＝往前最多 9 個一般批次逐筆合併，不含本期與補掃，預售、新成屋分開
 *   - 行政區單區頁以本期為主、附前 N 批對照；重劃區單期幾乎沒量，價格與圓餅改用前 N 批
 *   - 1–2 筆列實際價格（不叫平均）、3–9 筆標「樣本少」；本期與基準都滿 10 筆才標漲跌
 */
import { isLandDistrict } from './land'
import {
  ROOM_ORDER, SMALL_N, TYPE_ORDER, fmt1, fmtInt,
  type AnchorRow, type AnyReport, type AreaStat, type BuildingType, type DetailRow, type ProjectChg, type ProjectNew, type ProjectRank,
  type RoomBucket, type RoomStat, type Seg, type SegSummary,
} from './reports'

/** null＝全市 */
export type Area = { kind: 'district' | 'zone'; id: string } | null

/** 少於這個筆數不算平均，直接列實際價格 */
export const FEW_N = 3
/** 行政區表常駐門檻：前 9 批合計筆數（批次不足 9 批時按比例降） */
const TOP_MIN = 20
const FULL_BASE = 9
const FULL_BASE_MONTHS = 3

/* ───────── 網址 ?district=永康區、?zone=pingshi ───────── */

export function areaFromQuery(q: URLSearchParams): Area {
  const d = q.get('district'), z = q.get('zone')
  if (isLandDistrict(d)) return { kind: 'district', id: d }
  if (z && /^[a-z]{1,20}$/.test(z)) return { kind: 'zone', id: z }
  return null
}
export function areaToQuery(q: URLSearchParams, a: Area) {
  q.delete('district'); q.delete('zone')
  if (a) q.set(a.kind, a.id)
}
/** 選單的 value：''＝全市、'district:永康區'、'zone:pingshi' */
export const areaKey = (a: Area) => (a ? `${a.kind}:${a.id}` : '')
export function areaFromKey(k: string): Area {
  const i = k.indexOf(':')
  return i < 0 ? null : { kind: k.slice(0, i) as 'district' | 'zone', id: k.slice(i + 1) }
}

/* ───────── 小計算 ───────── */

interface Priced { up: number; tp: number }
interface StatRow extends Priced { seg: Seg; bt: string; rooms: number | null; ping: number | null }

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null)
/** 與 SQL 的 percentile_cont(0.5) 相同 */
function median(v: number[]): number | null {
  if (!v.length) return null
  const s = [...v].sort((a, b) => a - b), m = (s.length - 1) / 2
  return (s[Math.floor(m)] + s[Math.ceil(m)]) / 2
}
const nums = (v: (number | null)[]) => v.filter((x): x is number => x != null)
const round1 = (v: number) => Number(v.toFixed(1))

/** 實際價格的範圍：一筆就是那個數，兩筆不同時寫「34.7–42.2」 */
function range(v: number[], f: (n: number) => string): string {
  const lo = f(Math.min(...v)), hi = f(Math.max(...v))
  return lo === hi ? lo : `${lo}–${hi}`
}

/** 表格一格的價格：0 筆「—」、1–2 筆列實價、3–9 筆標樣本少 */
export function priceCell(rows: Priced[]): { up: string; tp: string; tag: '' | '實價' | '樣本少' } {
  if (!rows.length) return { up: '—', tp: '', tag: '' }
  const ups = rows.map(r => r.up), tps = rows.map(r => r.tp)
  if (rows.length < FEW_N) return { up: range(ups, fmt1), tp: range(tps, fmtInt), tag: '實價' }
  return { up: fmt1(mean(ups)), tp: fmtInt(mean(tps)), tag: rows.length < SMALL_N ? '樣本少' : '' }
}

/** 本期平均比基準高或低多少（用畫面上四捨五入後的數字相減）；任一邊不滿 10 筆回 null */
export function diffOf(rows: Priced[], base: AreaStat | undefined): number | null {
  const m = mean(rows.map(r => r.up))
  if (rows.length < SMALL_N || !base || base.n < SMALL_N || m == null || base.avgUp == null) return null
  return round1(round1(m) - round1(base.avgUp))
}

const stat = (rows: StatRow[]) => ({
  n: rows.length,
  avgUp: mean(rows.map(r => r.up)), medUp: median(rows.map(r => r.up)),
  avgTp: mean(rows.map(r => r.tp)), medTp: median(rows.map(r => r.tp)),
  avgPing: mean(nums(rows.map(r => r.ping))),
})
const roomBucket = (n: number | null): RoomBucket => (!n || n < 1 ? '0' : n >= 4 ? '4+' : (String(n) as RoomBucket))

function segSummary(rows: StatRow[]): SegSummary {
  return {
    ...stat(rows),
    byType: TYPE_ORDER.map(bt => ({ bt: bt as BuildingType, ...stat(rows.filter(r => r.bt === bt)) })).filter(t => t.n > 0),
    prev: null,
  }
}
function roomStats(rows: StatRow[]): Partial<Record<'住宅大樓' | '華廈', RoomStat[]>> {
  const of = (bt: string) => ROOM_ORDER
    .map(rb => ({ rb, v: rows.filter(r => r.bt === bt && roomBucket(r.rooms) === rb) }))
    .filter(x => x.v.length)
    .map(({ rb, v }) => { const s = stat(v); return { rb, n: s.n, avgUp: s.avgUp, avgTp: s.avgTp, avgPing: s.avgPing } })
  return { 住宅大樓: of('住宅大樓'), 華廈: of('華廈') }
}

/* ───────── 行政區排序 ───────── */

/**
 * 行政區表：前 N 批合計滿門檻的常駐（成交量大到小），其他只在本期有成交時收成一列。
 * 最早一批沒有基準（N = 0）：本期有成交的全部列出。
 */
export function rankDistricts(r: AnyReport): { top: string[]; others: string[]; min: number } {
  const a = r.areas
  if (!a) return { top: [], others: [], min: 0 }
  const full = a.unit === 'month' ? FULL_BASE_MONTHS : FULL_BASE
  const min = Math.ceil((TOP_MIN * Math.min(a.baseDates.length, full)) / full)
  const cur = new Map<string, number>()
  for (const x of r.rows) cur.set(x.district, (cur.get(x.district) ?? 0) + 1)
  const base = (d: string) => (a.district[d]?.pre?.n ?? 0) + (a.district[d]?.new?.n ?? 0)
  const by = (f: (d: string) => number) => (p: string, q: string) => f(q) - f(p) || (p < q ? -1 : 1)
  const all = [...new Set([...Object.keys(a.district), ...cur.keys()])]
  const count = (d: string) => cur.get(d) ?? 0
  if (!min) return { top: all.filter(count).sort(by(count)), others: [], min }
  const top = all.filter(d => base(d) >= min).sort(by(base))
  return { top, others: all.filter(d => base(d) < min && count(d)).sort(by(count)), min }
}

/** 「前 9 批」「前 3 個月」；沒有更早的批次時回空字串 */
export const baseLabel = (r: AnyReport) => (r.areas?.baseDates.length ? `前 ${r.areas.baseDates.length} ${r.areas.unit === 'month' ? '個月' : '批'}` : '')
/** 本期的稱呼：旬報「本期」、月報直接寫月份「10 月」 */
export const curLabel = (r: AnyReport) => ('month' in r ? `${Number(r.month.slice(5))} 月` : '本期')

/* ───────── 單區檢視 ───────── */

export interface AreaView {
  area: NonNullable<Area>
  name: string
  /** 重劃區所在行政區；行政區頁就是自己 */
  district: string
  /** 上面兩排（價格、圓餅）用的期間：本期或前 N 批 */
  period: string
  useBase: boolean
  pre: SegSummary; neu: SegSummary
  rooms: AnyReport['rooms']
  /** 本期逐筆（這一區） */
  rows: DetailRow[]
  newProjects: ProjectNew[]; changes: ProjectChg[]; anchors: AnchorRow[]
  /** 建案成交排行（月報才有） */
  projects: ProjectRank[]
  /** 1–2 筆時顯示的實際價格 */
  few: Partial<Record<Seg, { up: string; tp: string }>>
}

/** 找不到這一區（網址亂打、或這份存檔還沒有分區）回 null，畫面顯示全市 */
export function buildAreaView(r: AnyReport, area: Area): AreaView | null {
  const a = r.areas
  if (!a || !area) return null
  const zone = area.kind === 'zone' ? a.zones.find(z => z.id === area.id) : undefined
  if (area.kind === 'zone' && !zone) return null
  const name = zone?.name ?? area.id
  const district = zone?.district ?? area.id

  const rows = r.rows.filter(x => (zone ? x.zone === zone.id : x.district === district))
  const useBase = !!zone && a.baseDates.length > 0
  const main: StatRow[] = useBase ? a.zoneRows.filter(x => x.zone === zone!.id) : rows
  const seg = (s: Seg) => main.filter(x => x.seg === s)

  // 建案屬於哪個重劃區：看本期逐筆裡同名建案的標記
  const inArea = (p: { district: string; name: string }) => (zone
    ? rows.some(x => x.isProject && x.district === p.district && x.name === p.name)
    : p.district === district)

  const few: AreaView['few'] = {}
  for (const s of ['pre', 'new'] as Seg[]) {
    const v = seg(s)
    if (v.length && v.length < FEW_N) { const c = priceCell(v); few[s] = { up: c.up, tp: c.tp } }
  }
  return {
    area, name, district, useBase,
    period: useBase ? baseLabel(r) : curLabel(r),
    pre: segSummary(seg('pre')), neu: segSummary(seg('new')),
    rooms: { pre: roomStats(seg('pre')), new: roomStats(seg('new')) },
    rows, few,
    newProjects: r.newProjects.filter(inArea),
    changes: r.changes.filter(inArea),
    projects: 'month' in r ? r.projects.filter(inArea) : [],
    anchors: rows
      .filter(x => x.seg === 'new' && (x.bt === '住宅大樓' || x.bt === '華廈'))
      .sort((p, q) => q.up - p.up || (p.id < q.id ? -1 : 1))
      .slice(0, 5)
      .map(x => ({ district: x.district, address: x.name, bt: x.bt, floor: x.floor, age: x.age, ping: x.ping ?? 0, up: x.up, tp: x.tp })),
  }
}
