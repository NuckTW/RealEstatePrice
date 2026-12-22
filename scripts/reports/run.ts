/**
 * 旬報、月報凍結存檔 → PDF → Google Drive（GitHub Actions：.github/workflows/reports.yml；本機也可跑）
 *
 * 用法（在專案根目錄）：
 *   npx tsx scripts/reports/run.ts                       最新一批旬報；21 日那批再加兩份月報（新主月初估＋上個主月修正版）
 *   npx tsx scripts/reports/run.ts --date 2026-12-21     指定一批
 *   npx tsx scripts/reports/run.ts --since 2026-06-11    回補：這天（含）以後的每一批
 *   npx tsx scripts/reports/run.ts --month 2026-10       只做這個交易月的月報
 * 選項：
 *   --serve            本機自己開 Next 開發伺服器來印 PDF（Actions 直接印正式站，不另外建置）
 *   --base-url <網址>  印 PDF 用的網站（預設環境變數 REPORT_BASE_URL，再沒有就用正式站）
 *   --no-pdf、--no-drive  跳過該步驟
 *   --dry-run          只計算與比對，不寫入任何東西
 *
 * 每一份的流程（每步都可重跑，做過的會跳過）：
 *   1. 算報告內容（與網站 /api/reports 同一套 reportBuild.ts）→ 內容雜湊跟最新版一樣就沿用；
 *      不一樣就出新版：JSON 上傳 Storage（reports/batch/<日期>/v<N>.json、reports/month/<年月>/v<N>.json）＋ data_reports 記一列
 *   2. 該版還沒有 PDF：瀏覽器開 /reports?date=…&v=N&print=1（淺色主題）印成 A4 橫式 → 上傳 Storage
 *   3. 該版還沒傳 Drive：上傳到 我的雲端硬碟/實價登錄報告/旬報（或月報）/<民國年>年/（沒設 Drive 憑證就跳過並警告）
 * 任何一份失敗不影響其他份，最後有失敗就以代碼 1 結束（Actions 會寄失敗通知）。
 */
import { createHash } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { parseArgs } from 'node:util'
import { chromium, type Browser } from 'playwright-core'
import { ROOT, need, runner, supabaseAdmin } from './env'
import { DRIVE_ROOT, driveCredsFromEnv, uploadPdf } from './drive'
import { fetchArchives, type Row } from '../../src/lib/queries/reports'
import { asOfDate, buildBatchContent, buildMonthContent, dueMonths, listBatches, listMonths } from '../../src/lib/reportBuild'
import {
  REPORT_BUCKET, archivePath, pdfFileName, rocDate, storagePublicUrl,
  type BatchContent, type BatchInfo, type MonthContent, type ReportKind,
} from '../../src/lib/reports'

const PROD_URL = 'https://tainan-realestate-ai.vercel.app'
const SERVE_PORT = 3123

const { values: opt } = parseArgs({
  options: {
    date: { type: 'string' },
    since: { type: 'string' },
    month: { type: 'string' },
    serve: { type: 'boolean', default: false },
    'base-url': { type: 'string' },
    'no-pdf': { type: 'boolean', default: false },
    'no-drive': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
})
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
for (const k of ['date', 'since'] as const) {
  if (opt[k] && !DATE_RE.test(opt[k]!)) throw new Error(`--${k} 要是 YYYY-MM-DD`)
}
if (opt.month && !/^\d{4}-\d{2}$/.test(opt.month)) throw new Error('--month 要是 YYYY-MM')

const sb = supabaseAdmin()
const run = runner(sb)
const SUPABASE_URL = need('NEXT_PUBLIC_SUPABASE_URL')
const log = (...a: unknown[]) => console.log('[reports]', ...a)

/** 鍵排序後的 JSON：內容雜湊不受物件鍵順序影響 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

async function upload(path: string, data: Uint8Array, contentType: string) {
  // upsert：版本號由資料庫那一列決定；上次傳了檔但沒寫成資料庫，重跑時覆蓋同一個沒人用的檔即可
  const { error } = await sb.storage.from(REPORT_BUCKET).upload(path, data, { contentType, upsert: true })
  if (error) throw new Error(`Storage 上傳失敗（${path}）：${error.message}`)
}

async function updateRow(kind: ReportKind, period: string, version: number, patch: Record<string, unknown>) {
  const { error } = await sb.from('data_reports').update(patch).eq('kind', kind).eq('period', period).eq('version', version)
  if (error) throw new Error(`data_reports 更新失敗：${error.message}`)
}

/* ───────── 印 PDF：瀏覽器與（本機）開發伺服器都等到要用才開 ───────── */

let server: ChildProcess | null = null
let browser: Browser | null = null

async function baseUrl(): Promise<string> {
  if (!opt.serve) return (opt['base-url'] ?? process.env.REPORT_BASE_URL ?? PROD_URL).replace(/\/$/, '')
  const url = `http://localhost:${SERVE_PORT}`
  if (!server) {
    log(`開本機開發伺服器 ${url}（第一次編譯約 30 秒）`)
    server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-p', String(SERVE_PORT)], {
      cwd: ROOT, stdio: 'ignore', detached: true,
    })
    const until = Date.now() + 180_000
    for (;;) {
      try { if ((await fetch(`${url}/api/reports`)).ok) break } catch { /* 還沒起來 */ }
      if (Date.now() > until) throw new Error('本機開發伺服器 3 分鐘內沒有回應')
      await new Promise(r => setTimeout(r, 2000))
    }
  }
  return url
}

async function printPdf(kind: ReportKind, period: string, version: number): Promise<Uint8Array> {
  const url = `${await baseUrl()}/reports?${kind === 'month' ? 'month' : 'date'}=${period}&v=${version}&print=1`
  // 用電腦已安裝的 Chrome（GitHub 的 ubuntu 機器也有），不另外下載瀏覽器
  browser ??= await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({ locale: 'zh-TW', timezoneId: 'Asia/Taipei', viewport: { width: 1320, height: 900 } })
  try {
    // 網站主題存在 localStorage：列印一律淺色、標準字級
    await ctx.addInitScript(() => {
      try { localStorage.setItem('tra-theme', 'light'); localStorage.removeItem('tra-fontsize') } catch { /* 無痕模式 */ }
    })
    const page = await ctx.newPage()
    await page.goto(url, { waitUntil: 'load', timeout: 120_000 })
    await page.waitForSelector('.rp[data-ready="true"]', { timeout: 120_000 })
    // 確認畫面上是剛存的這一版（正式站還沒部署新版程式時會讀不到凍結檔）
    const shown = await page.locator('.rp').getAttribute('data-archive-version')
    if (shown !== String(version)) throw new Error(`頁面顯示的不是第 ${version} 版（${shown ?? '即時計算'}），網站可能還沒部署報告存檔功能：${url}`)
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(500)
    // 頁尾只用英數字：頁首頁尾範本吃不到網頁字型，中文在沒裝中文字型的機器會變方塊
    return await page.pdf({
      format: 'A4', landscape: true, printBackground: true, scale: 0.8,
      margin: { top: '10mm', bottom: '14mm', left: '10mm', right: '10mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;text-align:center;font-size:8px;color:#888;font-family:sans-serif;">${rocDate(period)} v${version} &middot; <span class="pageNumber"></span> / <span class="totalPages"></span></div>`,
    })
  } finally {
    await ctx.close()
  }
}

/* ───────── 一份報告的流程（旬報、月報共用） ───────── */

interface Job {
  kind: ReportKind
  period: string
  /** 紀錄用：旬報 2026-12-21、月報 2026-10 */
  label: string
  build: () => Promise<BatchContent | MonthContent>
}

let warnedNoDrive = false

function summary(c: BatchContent | MonthContent) {
  return {
    exN: c.recv.ex, preN: c.recv.pre, land: c.recv.land, cancel: c.recv.cancel,
    newN: c.neu.n, newAvgUp: c.neu.avgUp, preOkN: c.pre.n, preAvgUp: c.pre.avgUp, rows: c.rows.length,
    ...('month' in c && { asOf: c.asOf, newShare: c.progress.new.share }),
  }
}

async function processJob({ kind, period, label, build }: Job) {
  const content = await build()
  const hash = sha256(canonical(content))
  const versions = await fetchArchives(run, kind, period)
  let cur: Row | undefined = versions[0]

  if (cur && cur.content_hash === hash) {
    log(`${label}：內容沒變，沿用第 ${cur.version} 版`)
  } else {
    const version = (cur ? Number(cur.version) : 0) + 1
    if (opt['dry-run']) {
      log(`${label}：（試算）會產生第 ${version} 版：新成屋 ${content.neu.n} 筆、預售 ${content.pre.n} 筆、明細 ${content.rows.length} 筆`)
      return
    }
    const file = { schema: 1, kind, period, version, generatedAt: new Date().toISOString(), content }
    const jsonPath = archivePath(kind, period, version, 'json')
    await upload(jsonPath, Buffer.from(JSON.stringify(file)), 'application/json')
    const { data, error } = await sb.from('data_reports')
      .insert({ kind, period, version, content_hash: hash, json_path: jsonPath, summary: summary(content) })
      .select('version, content_hash, json_path, pdf_path, drive_file_id')
      .single()
    if (error) throw new Error(`data_reports 寫入失敗：${error.message}`)
    cur = data as Row
    log(`${label}：已存第 ${version} 版（${jsonPath}）`)
  }
  if (opt['dry-run']) return

  const version = Number(cur.version)
  const name = pdfFileName(kind, period, version)
  let pdf: Uint8Array | null = null

  if (!cur.pdf_path && !opt['no-pdf']) {
    pdf = await printPdf(kind, period, version)
    const pdfPath = archivePath(kind, period, version, 'pdf')
    await upload(pdfPath, pdf, 'application/pdf')
    await updateRow(kind, period, version, { pdf_path: pdfPath })
    cur = { ...cur, pdf_path: pdfPath }
    log(`${label}：PDF 已存（${(pdf.length / 1024).toFixed(0)} KB）`)
  }

  if (cur.pdf_path && !cur.drive_file_id && !opt['no-drive']) {
    const creds = driveCredsFromEnv()
    if (!creds) {
      if (!warnedNoDrive) {
        // ::warning:: 會顯示在 Actions 的執行摘要上
        console.log('::warning::沒有 Google Drive 憑證（GDRIVE_*），PDF 只存在網站上、沒傳 Drive；授權方式見 scripts/reports/drive-auth.ts')
        warnedNoDrive = true
      }
      return
    }
    if (!pdf) {
      const res = await fetch(storagePublicUrl(SUPABASE_URL, String(cur.pdf_path)))
      if (!res.ok) throw new Error(`讀不到 Storage 上的 PDF：${res.status}`)
      pdf = new Uint8Array(await res.arrayBuffer())
    }
    const folder = [kind === 'month' ? '月報' : '旬報', `${Number(period.slice(0, 4)) - 1911}年`]
    const id = await uploadPdf(creds, [DRIVE_ROOT, ...folder], name, pdf)
    await updateRow(kind, period, version, { drive_file_id: id })
    log(`${label}：已上傳 Google Drive（${[DRIVE_ROOT, ...folder, name].join('/')}）`)
  }
}

async function main() {
  const batches = await listBatches(run)
  if (!batches.length) throw new Error('查無批次')
  const batchJob = (b: BatchInfo): Job => ({ kind: 'batch', period: b.date, label: `旬報 ${b.date}`, build: () => buildBatchContent(run, b, batches) })
  const asOf = asOfDate(batches)
  const monthJob = (m: string): Job => ({ kind: 'month', period: m, label: `月報 ${m}`, build: () => buildMonthContent(run, m, asOf) })

  let jobs: Job[]
  if (opt.month) {
    if (!listMonths(asOf).includes(opt.month)) throw new Error(`${opt.month} 還不能出月報（最新可出 ${listMonths(asOf)[0]}）`)
    jobs = [monthJob(opt.month)]
  } else if (opt.since) jobs = batches.filter(b => b.date >= opt.since!).reverse().map(batchJob)   // 舊到新
  else if (opt.date) {
    const b = batches.find(x => x.date === opt.date)
    if (!b) throw new Error(`${opt.date} 不是一個批次（寫入少於 50 筆或不在報告起算日之後）`)
    jobs = [batchJob(b)]
  } else jobs = [batchJob(batches[0]), ...dueMonths(asOf).map(monthJob)]
  log(`要處理 ${jobs.length} 份：${jobs.map(j => j.label).join('、')}`)

  const failures: string[] = []
  for (const j of jobs) {
    try {
      await processJob(j)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      failures.push(`${j.label}：${msg}`)
      console.log(`::error::${j.label} 失敗：${msg}`)
    }
  }
  if (failures.length) {
    console.error(`[reports] ${failures.length} 份失敗：\n${failures.join('\n')}`)
    process.exitCode = 1
  } else log('完成')
}

main()
  .catch(err => { console.error('[reports]', err instanceof Error ? err.message : err); process.exitCode = 1 })
  .finally(async () => {
    await browser?.close().catch(() => {})
    // detached：連同 next dev 底下的子行程整組關掉
    if (server?.pid) { try { process.kill(-server.pid, 'SIGTERM') } catch { /* 已結束 */ } }
  })
