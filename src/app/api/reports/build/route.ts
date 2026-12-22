import { NextRequest, NextResponse } from 'next/server'
import { checkAccess } from '@/lib/aiGuard'
import { cachedQuery } from '@/lib/queries/client'
import { asOfDate, listBatches, listMonths } from '@/lib/reportBuild'

/**
 * 網站上的「建立報表」：驗密碼（與 AI 問答同一組）→ 觸發 GitHub Actions 的 reports.yml。
 * 凍結存檔、印 PDF、上傳 Google Drive 都在 Actions 跑（scripts/reports/run.ts），網站只負責觸發與查進度。
 *
 *   POST { date } 或 { month }  觸發該批旬報或該月月報；已經有報表在排隊或執行就不重複觸發（409）
 *   GET  ?since=<ISO 時間>  查 since 之後從網站觸發的那次執行狀態（前端每 15 秒問一次）
 *
 * 需要 Vercel 環境變數 GITHUB_DISPATCH_TOKEN：GitHub fine-grained token，
 * 只給 NuckTW/RealEstatePrice 這個 repo 的「Actions：讀寫」權限（不能動程式碼、不能讀 secrets）。
 */
const REPO = 'NuckTW/RealEstatePrice'
const WORKFLOW = 'reports.yml'
const GH = `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}`

interface Run { id: number; status: string; conclusion: string | null; created_at: string; display_title: string; event: string }

function gh(path: string, init: RequestInit = {}) {
  return fetch(`${GH}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_DISPATCH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'tainan-realestate-reports',
      ...(init.headers ?? {}),
    },
  })
}

async function recentRuns(): Promise<Run[]> {
  const res = await gh('/runs?per_page=10')
  if (!res.ok) throw new Error(`GitHub ${res.status}`)
  return ((await res.json()) as { workflow_runs: Run[] }).workflow_runs
}

/** 驗密碼＋確認網站有設定 GitHub 金鑰；不通過時回傳錯誤回應 */
function guard(req: NextRequest): NextResponse | null {
  const access = checkAccess(req)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })
  if (!process.env.GITHUB_DISPATCH_TOKEN) {
    return NextResponse.json({ error: '網站還沒設定 GitHub 金鑰（GITHUB_DISPATCH_TOKEN），無法建立報表' }, { status: 503 })
  }
  return null
}

export async function POST(req: NextRequest) {
  const denied = guard(req)
  if (denied) return denied
  try {
    const { date, month } = (await req.json().catch(() => ({}))) as { date?: unknown; month?: unknown }
    // 只接受真的存在的批次、可以出月報的月份（同時擋掉亂填的輸入）
    const batches = await listBatches(cachedQuery)
    let inputs: { date: string } | { month: string }
    if (typeof month === 'string') {
      if (!batches.length || !listMonths(asOfDate(batches)).includes(month)) return NextResponse.json({ error: '查無這個月份的月報' }, { status: 400 })
      inputs = { month }
    } else {
      if (typeof date !== 'string' || !batches.some(b => b.date === date)) return NextResponse.json({ error: '查無這個批次' }, { status: 400 })
      inputs = { date }
    }
    const busy = (await recentRuns()).find(r => r.status !== 'completed')
    if (busy) return NextResponse.json({ error: `已經有報表在產生中（${busy.display_title}），完成後再試` }, { status: 409 })

    const since = new Date().toISOString()
    const res = await gh('/dispatches', { method: 'POST', body: JSON.stringify({ ref: 'main', inputs }) })
    if (res.status !== 204) {
      console.error('[/api/reports/build] dispatch', res.status, await res.text())
      return NextResponse.json({ error: `GitHub 拒絕觸發（${res.status}）` }, { status: 502 })
    }
    return NextResponse.json({ ok: true, since }, { status: 202 })
  } catch (err) {
    console.error('[/api/reports/build]', err)
    return NextResponse.json({ error: '觸發失敗，請稍後再試' }, { status: 500 })
  }
}

export async function GET(req: NextRequest) {
  const denied = guard(req)
  if (denied) return denied
  const since = Date.parse(req.nextUrl.searchParams.get('since') ?? '')
  if (Number.isNaN(since)) return NextResponse.json({ error: 'since 格式錯誤' }, { status: 400 })
  try {
    // 觸發後 GitHub 要幾秒才建立 run；容許 1 分鐘的時鐘誤差
    const run = (await recentRuns())
      .filter(r => r.event === 'workflow_dispatch' && Date.parse(r.created_at) >= since - 60_000)
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0]
    if (!run) return NextResponse.json({ status: 'pending' })
    return NextResponse.json({ status: run.status, conclusion: run.conclusion, title: run.display_title })
  } catch (err) {
    console.error('[/api/reports/build]', err)
    return NextResponse.json({ error: '查詢進度失敗' }, { status: 500 })
  }
}
