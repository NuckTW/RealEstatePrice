/**
 * 旬報組裝：查 SQL → 轉成 BatchContent。網站 API（/api/reports）與排程腳本（scripts/reports/run.ts）共用，
 * 確保網頁即時計算與凍結存檔是同一套算法。
 * ⚠️ 不可 import next/* 或 '@/…' 別名路徑：腳本用 tsx 在 Next 之外直接跑。
 */
import { fetchAreaBase, fetchBatches, fetchBatchLand, fetchBatchReport, RESCAN_DAYS, type Row, type Runner } from './queries/reports'
import {
  ROOM_ORDER, TYPE_ORDER, cleanText,
  type AreaContent, type BatchContent, type BatchInfo, type BuildingType, type LandClass, type LandStat, type PriceStat, type RoomBucket, type RoomStat, type Seg, type SegSummary,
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

function buildAreas(baseDates: string[], base: Row[], landRows: Row[]): AreaContent {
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
    fetchAreaBase(run, baseDates),
    fetchBatchLand(run, batch.date),
  ])
  const j = (rows[0]?.j ?? {}) as Record<string, unknown>
  const arr = (k: string) => (Array.isArray(j[k]) ? (j[k] as Row[]) : [])

  const kpi = arr('kpi')
  const prev = arr('prev')

  // 房數：預售／新成屋 × 大樓／華廈，固定照 ROOM_ORDER 排（凍結版的內容雜湊要穩定）
  const rooms: BatchContent['rooms'] = { pre: {}, new: {} }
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
    batch,
    prevDate,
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
    areas: buildAreas(baseDates, base, landRows),
  }
}
