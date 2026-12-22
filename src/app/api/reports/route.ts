import { NextRequest, NextResponse } from 'next/server'
import { cachedQuery, runQuery } from '@/lib/queries/client'
import { fetchArchives } from '@/lib/queries/reports'
import { buildBatchContent, listBatches, prevBatchOf } from '@/lib/reportBuild'
import { pdfFileName, storagePublicUrl, type ArchiveInfo, type ArchivedBatch, type BatchContent, type BatchReport } from '@/lib/reports'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''

/**
 * 讀凍結存檔（data_reports＋Storage 上的 JSON）。沒有存檔、或讀取失敗都回 null，由呼叫端改用即時計算。
 * want：指定版本（PDF 列印時用，確保印的是剛存的那一版）；null＝最新版。
 */
async function loadArchive(period: string, want: number | null): Promise<{ content: BatchContent; info: ArchiveInfo } | null> {
  try {
    const rows = await fetchArchives(runQuery, 'batch', period)
    if (!rows.length) return null
    const row = want == null ? rows[0] : rows.find(r => Number(r.version) === want)
    if (!row) return null
    const version = Number(row.version)
    // 同一版的檔案不會再改（新內容一律出新版），可以長期快取
    const res = await fetch(storagePublicUrl(SUPABASE_URL, String(row.json_path)), { cache: 'force-cache' })
    if (!res.ok) throw new Error(`Storage ${res.status}`)
    const file = (await res.json()) as ArchivedBatch
    if (file.schema !== 1 || !file.content) throw new Error('凍結檔格式不符')
    return {
      content: file.content,
      info: {
        version,
        versions: rows.map(r => Number(r.version)),
        generatedAt: String(row.created_at),
        pdfUrl: row.pdf_path ? storagePublicUrl(SUPABASE_URL, String(row.pdf_path), pdfFileName(period, version)) : null,
      },
    }
  } catch (err) {
    console.error('[/api/reports] 讀凍結存檔失敗，改用即時計算', err)
    return null
  }
}

/**
 * 旬報：?date=YYYY-MM-DD（寫入日），省略時取最新一批；?v=N 指定凍結版本。
 * 有凍結存檔就讀存檔（內容固定、可下載 PDF），沒有才即時計算（cachedQuery 快取 1 小時）。
 */
export async function GET(req: NextRequest) {
  try {
    const batches = await listBatches(cachedQuery)
    if (!batches.length) return NextResponse.json({ error: '查無批次資料' }, { status: 500 })

    const want = req.nextUrl.searchParams.get('date')
    const batch = want ? batches.find(b => b.date === want) : batches[0]
    if (!batch) return NextResponse.json({ error: '查無這個批次' }, { status: 404 })

    const vParam = req.nextUrl.searchParams.get('v')
    const wantVersion = vParam && /^\d{1,4}$/.test(vParam) ? Number(vParam) : null

    const archived = await loadArchive(batch.date, wantVersion)
    if (archived) {
      const body: BatchReport = { ...archived.content, batches, archive: archived.info }
      return NextResponse.json(body)
    }
    if (wantVersion != null) return NextResponse.json({ error: '查無這個版本' }, { status: 404 })

    const content = await buildBatchContent(cachedQuery, batch, prevBatchOf(batches, batch.date)?.date ?? null)
    const body: BatchReport = { ...content, batches, archive: null }
    return NextResponse.json(body)
  } catch (err) {
    console.error('[/api/reports]', err)
    return NextResponse.json({ error: '資料查詢失敗' }, { status: 500 })
  }
}
