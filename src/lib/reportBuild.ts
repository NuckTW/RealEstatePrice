/**
 * 旬報與月報組裝：查 SQL → 轉成 BatchContent／MonthContent。網站 API（/api/reports）與排程腳本（scripts/reports/run.ts）共用，
 * 確保網頁即時計算與凍結存檔是同一套算法。
 * ⚠️ 不可 import next/* 或 '@/…' 別名路徑：腳本用 tsx 在 Next 之外直接跑。
 */
import {
  fetchAreaBase, fetchBatches, fetchBatchReport, fetchArrivals, fetchLandMonthly, fetchLandStats, fetchMonthReport, fetchTrend,
  REPORT_START, RESCAN_DAYS, type Row, type Runner,
} from './queries/reports'
import {
  ROOM_ORDER, TYPE_ORDER, addMonths, cleanText, monthDiff,
  type AreaContent, type BatchContent, type BatchInfo, type BuildingType, type LandClass, type LandStat, type MonthContent, type PriceStat,
  type Progress, type ReportCore, type RoomBucket, type RoomStat, type Seg, type SegSummary, type TrendPoint,
} from './reports'
import { ZONES } from './zones'

/** 分區基準往前取幾個一般批次（每月 3 批，9 批約 3 個月） */
export const BASE_BATCHES = 9

const num = (v: unknown) => (v == null ? 0 : Number(v) || 0)
const numOrNull = (v: unknown) => (v == null ? null : Number(v))
const str = (v: unknown) => (v == null ? '' : String(v))

function toBatch(r: Row): BatchInfo {
  const date = str(r.cd)
  const maxTd = r.max_td == null ? null : str(r.max_td)
  // 最新交易日比寫入日早超過 RESCAN_DAYS 天 → 補掃舊資料
  const rescan = maxTd != null && (Date.parse(date) - Date.parse(maxTd)) / 86_400_000 > RESCAN_DAYS
  return { date, exN: num(r.ex_n), preN: num(r.pre_n), maxTd, rescan }
}

/** 全部批次（新到舊） */
export async function listBatches(run: Runner): Promise<BatchInfo[]> {
  return (await fetchBatches(run)).map(toBatch)
}

/** 「上一批」：往前找第一個不是補掃的批次（batches 由新到舊） */
export function prevBatchOf(batches: BatchInfo[], date: string): BatchInfo | null {
  const idx = batches.findIndex(b => b.date === date)
  return idx < 0 ? null : batches.slice(idx + 1).find(b => !b.rescan) ?? null
}

/** 分區基準：往前最多 BASE_BATCHES 個一般批次（不含本批與補掃；batches 由新到舊） */
export function baseBatchesOf(batches: BatchInfo[], date: string): string[] {
  const idx = batches.findIndex(b => b.date === date)
  return idx < 0 ? [] : batches.slice(idx + 1).filter(b => !b.rescan).slice(0, BASE_BATCHES).map(b => b.date)
}

function buildAreas(baseDates: string[], base: Row[], landRows: Row[], unit?: 'month'): AreaContent {
  const j = (base[0]?.j ?? {}) as Record<string, unknown>
  const arr = (k: string) => (Array.isArray(j[k]) ? (j[k] as Row[]) : [])
  const district: AreaContent['district'] = {}
  for (const r of arr('dist')) {
    ;(district[str(r.district)] ??= {})[r.seg as Seg] = { n: num(r.n), avgUp: numOrNull(r.avg_up), avgTp: numOrNull(r.avg_tp) }
  }
  const land: AreaContent['land'] = { all: [], district: {} }
  for (const r of landRows) {
    const s: LandStat = {
      cls: str(r.cls) as LandClass, n: num(r.n), ok: num(r.ok),
      p25: numOrNull(r.p25), p50: numOrNull(r.p50), p75: numOrNull(r.p75), ping: numOrNull(r.ping),
    }
    if (num(r.is_all) === 1) land.all.push(s)
    else (land.district[str(r.district)] ??= []).push(s)
  }
  return {
    baseDates,
    ...(unit && { unit }),
    zones: ZONES.map(z => ({ id: z.id, name: z.name, district: z.district })),
    district,
    zoneRows: arr('zrows').map(r => ({
      zone: str(r.zone), seg: r.seg as Seg, district: str(r.district), project: r.pn == null ? null : cleanText(str(r.pn)),
      bt: str(r.bt), rooms: numOrNull(r.rooms), ping: numOrNull(r.ping), up: num(r.up), tp: num(r.tp),
    })),
    land,
  }
}

function toStat(r: Row | undefined): PriceStat {
  return {
    n: num(r?.n),
    avgUp: numOrNull(r?.avg_up), medUp: numOrNull(r?.med_up),
    avgTp: numOrNull(r?.avg_tp), medTp: numOrNull(r?.med_tp),
    avgPing: numOrNull(r?.avg_ping),
  }
}

function segSummary(seg: Seg, kpi: Row[], prev: Row[]): SegSummary {
  const total = kpi.find(k => k.seg === seg && k.bt == null)
  const byType = TYPE_ORDER
    .map(bt => ({ bt, r: kpi.find(k => k.seg === seg && k.bt === bt) }))
    .filter(x => x.r)
    .map(x => ({ bt: x.bt as BuildingType, ...toStat(x.r) }))
  const p = prev.find(v => v.seg === seg)
  return {
    ...toStat(total),
    byType,
    prev: p ? { n: num(p.n), avgUp: numOrNull(p.avg_up), avgTp: numOrNull(p.avg_tp) } : null,
  }
}

/** 一批的完整旬報內容（batches：全部批次、新到舊，用來找上一批與分區基準） */
export async function buildBatchContent(run: Runner, batch: BatchInfo, batches: BatchInfo[]): Promise<BatchContent> {
  const prevDate = prevBatchOf(batches, batch.date)?.date ?? null
  const baseDates = baseBatchesOf(batches, batch.date)
  const [rows, base, landRows] = await Promise.all([
    fetchBatchReport(run, batch.date, prevDate),
    fetchAreaBase(run, { batches: baseDates }),
    fetchLandStats(run, { batch: batch.date }),
  ])
  return { batch, prevDate, ...buildCore(rows, buildAreas(baseDates, base, landRows)) }
}

/** 旬報與月報共用的部分 */
function buildCore(rows: Row[], areas: AreaContent): ReportCore {
  const j = (rows[0]?.j ?? {}) as Record<string, unknown>
  const arr = (k: string) => (Array.isArray(j[k]) ? (j[k] as Row[]) : [])

  const kpi = arr('kpi')
  const prev = arr('prev')

  // 房數：預售／新成屋 × 大樓／華廈，固定照 ROOM_ORDER 排（凍結版的內容雜湊要穩定）
  const rooms: ReportCore['rooms'] = { pre: {}, new: {} }
  for (const r of arr('rooms')) {
    const seg = r.seg as Seg
    const bt = r.bt as '住宅大樓' | '華廈'
    const stat: RoomStat = { rb: str(r.rb) as RoomBucket, n: num(r.n), avgUp: numOrNull(r.avg_up), avgTp: numOrNull(r.avg_tp), avgPing: numOrNull(r.avg_ping) }
    ;(rooms[seg][bt] ??= []).push(stat)
  }
  for (const seg of ['pre', 'new'] as Seg[]) {
    for (const list of Object.values(rooms[seg])) list?.sort((a, b) => ROOM_ORDER.indexOf(a.rb) - ROOM_ORDER.indexOf(b.rb))
  }

  const bandsRaw = arr('bands')
  const band = (g: string) => {
    const r = bandsRaw.find(b => b.g === g)
    return r ? { n: num(r.n), avgUp: numOrNull(r.avg_up), medUp: numOrNull(r.med_up) } : undefined
  }
  const recv = (j.recv ?? {}) as Row

  return {
    recv: { ex: num(recv.ex), pre: num(recv.pre), land: num(j.land), cancel: num(j.cancel) },
    pre: segSummary('pre', kpi, prev),
    neu: segSummary('new', kpi, prev),
    rooms,
    // json_object_agg 的鍵順序不固定，排序後再放
    funnel: Object.fromEntries(Object.entries((j.funnel ?? {}) as Row).map(([k, v]) => [k, num(v)] as const).sort(([a], [b]) => (a < b ? -1 : 1))),
    bands: { mid: band('mid'), old: band('old'), late: band('late') },
    newProjects: arr('newp').map(r => ({
      district: str(r.district), name: cleanText(str(r.pn)), n: num(r.n),
      avgUp: num(r.avg_up), avgTp: num(r.avg_tp), pmin: num(r.pmin), pmax: num(r.pmax), bt: str(r.bt),
    })),
    changes: arr('chg').map(r => ({
      district: str(r.district), name: cleanText(str(r.pn)), n: num(r.n),
      avgUp: num(r.avg_up), histUp: num(r.hist_up), histN: num(r.hn), diffPct: num(r.diff_pct),
    })),
    anchors: arr('anchor').map(r => ({
      district: str(r.district), address: str(r.address), bt: str(r.bt), floor: r.floor == null ? null : str(r.floor),
      age: numOrNull(r.age), ping: num(r.ping), up: num(r.up), tp: num(r.tp),
    })),
    rows: arr('rows').map(r => {
      const pn = r.pn == null ? '' : str(r.pn)
      return {
        id: str(r.id), seg: r.seg as Seg, date: str(r.d), district: str(r.district),
        name: pn ? cleanText(pn) : str(r.address), isProject: !!pn,
        bt: str(r.bt), floor: r.floor == null ? null : str(r.floor), rooms: numOrNull(r.rooms), age: numOrNull(r.age),
        ping: numOrNull(r.ping), up: num(r.up), tp: num(r.tp), zone: r.zone == null ? null : str(r.zone),
      }
    }),
    areas,
  }
}

/* ───────── 月報 ───────── */

/** 分區基準：前幾個交易月 */
export const BASE_MONTHS = 3
/** 月份選單最早到（民國 114 年 1 月；更早的可以查到，但旬報與月報都用不到） */
const FIRST_MONTH = '2025-01'
/** 交易月過了這麼多個月視為到齊，不再估計；也用來挑「已經到齊、可當參考」的月份 */
const MATURE_MONTHS = 5
/** 匯入日會延遲一兩天（例：12/11 那批 12/12 才進來），比對同一時點時放寬 */
const SLACK_DAYS = 2

const addDays = (d: string, k: number) => new Date(Date.parse(d) + k * 86_400_000).toISOString().slice(0, 10)

/** 資料收到哪一批：最新的一般批次 */
export const asOfDate = (batches: BatchInfo[]) => (batches.find(b => !b.rescan) ?? batches[0]).date

/**
 * 可以出月報的月份（新到舊）。21 日那批進來後，前兩個月就成為最新的主月
 * （預售到齊、新成屋約收到六成）；在那之前最新的是前三個月。
 */
export function listMonths(asOf: string): string[] {
  const latest = addMonths(asOf.slice(0, 7), Number(asOf.slice(8)) >= 20 ? -2 : -3)
  return Array.from({ length: Math.max(monthDiff(latest, FIRST_MONTH) + 1, 1) }, (_, i) => addMonths(latest, -i))
}

/** 21 日那批之後自動要出的月報：新主月（初估）＋上一個主月（新成屋補到八成多的修正版） */
export function dueMonths(batchDate: string): string[] {
  return Number(batchDate.slice(8)) >= 20 ? listMonths(batchDate).slice(0, 2) : []
}

function median(v: number[]): number | null {
  if (!v.length) return null
  const s = [...v].sort((a, b) => a - b), m = (s.length - 1) / 2
  return (s[Math.floor(m)] + s[Math.ceil(m)]) / 2
}
const round = (v: number, d: number) => Number(v.toFixed(d))

/**
 * 某個交易月到 asOf 為止大約收到幾成：
 * 拿更早、已經到齊的月份，看它們在「同一時點」（asOf 往前平移相同月數）收到了現在的幾成，取中位數。
 */
function progressOf(month: string, seg: Seg, asOf: string, arrivals: Row[]): Progress {
  const now = asOf.slice(0, 7)
  const none = { lo: null, hi: null, refs: 0, errLo: null, errHi: null, prevThen: null }
  if (monthDiff(now, month) >= MATURE_MONTHS) return { share: 1, ...none }
  const sum = (rows: Row[]) => {
    const n = rows.reduce((a, r) => a + num(r.n), 0)
    return n ? { n, avgUp: rows.reduce((a, r) => a + num(r.s_up), 0) / n, avgTp: rows.reduce((a, r) => a + num(r.s_tp), 0) / n } : null
  }
  /** 往前 k 個月的那個交易月：同一時點、現在 */
  const at = (k: number) => {
    const day = Math.min(Number(asOf.slice(8)), 28)
    const cut = addDays(`${addMonths(now, -k)}-${String(day).padStart(2, '0')}`, SLACK_DAYS)
    if (cut < REPORT_START) return null
    const rows = arrivals.filter(r => r.tm === addMonths(month, -k) && r.seg === seg)
    return { then: sum(rows.filter(r => str(r.cd) <= cut)), all: sum(rows) }
  }
  const refs: { share: number; err: number }[] = []
  for (let k = 1; k <= 12; k++) {
    if (monthDiff(now, addMonths(month, -k)) < MATURE_MONTHS) continue
    const r = at(k)
    if (r?.then && r.all) refs.push({ share: r.then.n / r.all.n, err: r.then.avgUp - r.all.avgUp })
  }
  const prev = at(1)?.then ?? null
  const share = refs.map(r => r.share), err = refs.map(r => r.err)
  return {
    share: refs.length ? round(median(share)!, 3) : null,
    lo: refs.length ? round(Math.min(...share), 3) : null, hi: refs.length ? round(Math.max(...share), 3) : null,
    refs: refs.length,
    errLo: refs.length ? round(Math.min(...err), 1) : null, errHi: refs.length ? round(Math.max(...err), 1) : null,
    prevThen: prev && { n: prev.n, avgUp: round(prev.avgUp, 1), avgTp: Math.round(prev.avgTp) },
  }
}

/** 一個交易月的完整月報內容 */
export async function buildMonthContent(run: Runner, month: string, asOf: string): Promise<MonthContent> {
  const baseMonths = Array.from({ length: BASE_MONTHS }, (_, i) => addMonths(month, -1 - i))
  const months = Array.from({ length: 13 }, (_, i) => addMonths(month, i - 12))
  const [rows, base, landRows, trendRows, arrivals, landMonthly] = await Promise.all([
    fetchMonthReport(run, month),
    fetchAreaBase(run, { months: baseMonths }),
    fetchLandStats(run, { month }),
    fetchTrend(run, months),
    fetchArrivals(run, months),
    fetchLandMonthly(run, months.slice(0, -1)),
  ])
  const core = buildCore(rows, buildAreas(baseMonths, base, landRows, 'month'))
  const shares = new Map<string, Progress>()
  for (const m of months) for (const s of ['pre', 'new'] as Seg[]) shares.set(`${m} ${s}`, progressOf(m, s, asOf, arrivals))
  const landUsual = median(landMonthly.map(r => num(r.n)))
  const trend: TrendPoint[] = trendRows.map(r => ({
    month: str(r.tm), seg: r.seg as Seg, bt: r.bt as 'all' | 'tower', n: num(r.n),
    avgUp: numOrNull(r.avg_up), medUp: numOrNull(r.med_up), avgTp: numOrNull(r.avg_tp),
    share: shares.get(`${str(r.tm)} ${str(r.seg)}`)?.share ?? null,
  }))
  // 「較上月」直接取走勢的上個月
  const prevOf = (seg: Seg) => {
    const p = trend.find(t => t.month === addMonths(month, -1) && t.seg === seg && t.bt === 'all')
    return p ? { n: p.n, avgUp: p.avgUp, avgTp: p.avgTp } : null
  }
  const j = (rows[0]?.j ?? {}) as Record<string, unknown>
  return {
    ...core,
    pre: { ...core.pre, prev: prevOf('pre') },
    neu: { ...core.neu, prev: prevOf('new') },
    month, asOf,
    progress: { pre: shares.get(`${month} pre`)!, new: shares.get(`${month} new`)! },
    landUsual: landUsual == null ? null : Math.round(landUsual),
    trend,
    projects: (Array.isArray(j.proj) ? (j.proj as Row[]) : []).map(r => ({
      district: str(r.district), name: cleanText(str(r.pn)), bt: str(r.bt), n: num(r.n), avgUp: num(r.avg_up), avgTp: num(r.avg_tp),
      histUp: numOrNull(r.hist_up), histN: num(r.hn), diffPct: numOrNull(r.diff_pct),
    })),
  }
}
