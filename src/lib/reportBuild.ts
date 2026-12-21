/**
 * 旬報組裝：查 SQL → 轉成 BatchContent。網站 API（/api/reports）與排程腳本（scripts/reports/run.ts）共用，
 * 確保網頁即時計算與凍結存檔是同一套算法。
 * ⚠️ 不可 import next/* 或 '@/…' 別名路徑：腳本用 tsx 在 Next 之外直接跑。
 */
import { fetchBatches, fetchBatchReport, RESCAN_DAYS, type Row, type Runner } from './queries/reports'
import {
  ROOM_ORDER, TYPE_ORDER, cleanText,
  type BatchContent, type BatchInfo, type BuildingType, type PriceStat, type RoomBucket, type RoomStat, type Seg, type SegSummary,
} from './reports'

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

/** 一批的完整旬報內容 */
export async function buildBatchContent(run: Runner, batch: BatchInfo, prevDate: string | null): Promise<BatchContent> {
  const rows = await fetchBatchReport(run, batch.date, prevDate)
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
        ping: numOrNull(r.ping), up: num(r.up), tp: num(r.tp),
      }
    }),
  }
}
