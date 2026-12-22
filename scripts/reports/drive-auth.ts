/**
 * 一次性：授權 GitHub Actions 把報告 PDF 上傳到你的 Google Drive。
 *
 * 用法（在專案根目錄）：
 *   npx tsx scripts/reports/drive-auth.ts <OAuth 用戶端 JSON 檔路徑>
 *
 *   OAuth 用戶端 JSON：Google Cloud Console → 專案 NUCK002 → API 和服務 → 憑證 →
 *   「電腦版應用程式」類型的 OAuth 用戶端 → 下載 JSON（就是 nuck_os 的 credentials.json 那種檔案）
 *
 * 流程：
 *   1. 開瀏覽器到 Google 同意畫面，只要求 drive.file 權限（只能管理這個程式自己上傳的檔案，看不到你其他檔案）
 *      → 由你自己按「允許」
 *   2. 拿到長期授權後，用 gh 直接寫進這個 repo 的 GitHub secrets：
 *      GDRIVE_CLIENT_ID、GDRIVE_CLIENT_SECRET、GDRIVE_REFRESH_TOKEN
 *      （經由標準輸入傳給 gh，不會印在畫面上，也不會寫成任何檔案）
 *   3. 把已經產生、還沒上傳的報告 PDF 傳到 Drive，順便驗證整條流程
 */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { runner, supabaseAdmin, need } from './env'
import { DRIVE_ROOT, uploadPdf, type DriveCreds } from './drive'
import { pdfFileName, storagePublicUrl } from '../../src/lib/reports'

const SCOPE = 'https://www.googleapis.com/auth/drive.file'

const file = process.argv[2]
if (!file) {
  console.error('用法：npx tsx scripts/reports/drive-auth.ts <OAuth 用戶端 JSON 檔路徑>')
  process.exit(1)
}
const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { client_id?: string; client_secret?: string }>
const client = raw.installed ?? raw.web
if (!client?.client_id || !client.client_secret) {
  console.error('這個 JSON 不是 OAuth 用戶端檔（找不到 client_id / client_secret）')
  process.exit(1)
}
if (!raw.installed) console.warn('⚠️ 這不是「電腦版應用程式」用戶端，Google 可能拒絕 127.0.0.1 回呼網址')
const clientId = client.client_id
const clientSecret = client.client_secret

/** 本機回呼伺服器：等 Google 把授權碼送回 http://127.0.0.1:<port> */
function waitForCode(): Promise<{ code: string; redirectUri: string; verifier: string }> {
  return new Promise((resolve, reject) => {
    const state = randomBytes(16).toString('hex')
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const timer = setTimeout(() => { srv.close(); reject(new Error('5 分鐘內沒有完成授權')) }, 5 * 60_000)
    let redirectUri = ''

    const srv = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      const code = u.searchParams.get('code')
      const err = u.searchParams.get('error')
      if (!code && !err) { res.writeHead(404).end(); return }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(err ? `<p>授權沒有完成：${err}。可以關閉這個分頁。</p>` : '<p>授權完成，可以關閉這個分頁，回到終端機。</p>')
      clearTimeout(timer)
      srv.close()
      if (err) reject(new Error(`Google 回覆：${err}`))
      else if (u.searchParams.get('state') !== state) reject(new Error('state 不符，放棄這次授權'))
      else resolve({ code: code!, redirectUri, verifier })
    })
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port
      redirectUri = `http://127.0.0.1:${port}`
      const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE,
        access_type: 'offline', prompt: 'consent', state,
        code_challenge: challenge, code_challenge_method: 'S256',
      })}`
      console.log('\n請在開啟的瀏覽器分頁登入 Google 並按「允許」（只會要求「查看及管理這個應用程式使用的 Drive 檔案」）。')
      console.log('沒有自動開啟的話，複製這個網址到瀏覽器：\n' + url + '\n')
      spawn('open', [url], { stdio: 'ignore' }).on('error', () => { /* 非 Mac：請手動開網址 */ })
    })
  })
}

function setGithubSecret(name: string, value: string) {
  // 值經由標準輸入給 gh，不會出現在指令列或畫面上
  const r = spawnSync('gh', ['secret', 'set', name], { input: value, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`gh secret set ${name} 失敗：${(r.stderr || '').trim()}`)
  console.log(`✓ GitHub secret ${name} 已設定`)
}

async function main() {
  const { code, redirectUri, verifier } = await waitForCode()
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri,
      grant_type: 'authorization_code', code_verifier: verifier,
    }),
  })
  const tok = (await res.json()) as { refresh_token?: string; scope?: string; error?: string; error_description?: string }
  if (!res.ok) throw new Error(`換授權失敗：${tok.error} ${tok.error_description ?? ''}`)
  if (!tok.refresh_token) throw new Error('Google 沒有給長期授權（refresh token），請到 Google 帳戶的「第三方存取」移除這個應用程式後重跑')
  if (!tok.scope?.includes(SCOPE)) throw new Error('授權範圍不含 drive.file，請重跑並勾選 Drive 權限')
  console.log('✓ Google 授權完成')

  setGithubSecret('GDRIVE_CLIENT_ID', clientId)
  setGithubSecret('GDRIVE_CLIENT_SECRET', clientSecret)
  setGithubSecret('GDRIVE_REFRESH_TOKEN', tok.refresh_token)

  // 已有 PDF、還沒傳 Drive 的報告：現在補傳（用記憶體裡的授權，不落地）
  const creds: DriveCreds = { clientId, clientSecret, refreshToken: tok.refresh_token }
  const sb = supabaseAdmin()
  const rows = await runner(sb)(`
    SELECT kind, period, version, pdf_path FROM data_reports
    WHERE kind IN ('batch', 'month') AND pdf_path IS NOT NULL AND drive_file_id IS NULL
    ORDER BY kind, period, version
  `)
  if (!rows.length) console.log('目前沒有待上傳的 PDF；之後每批由 GitHub Actions 自動上傳。')
  for (const r of rows) {
    const kind = r.kind === 'month' ? 'month' as const : 'batch' as const
    const period = String(r.period), version = Number(r.version)
    const pdfRes = await fetch(storagePublicUrl(need('NEXT_PUBLIC_SUPABASE_URL'), String(r.pdf_path)))
    if (!pdfRes.ok) throw new Error(`讀不到 ${r.pdf_path}：${pdfRes.status}`)
    const year = `${Number(period.slice(0, 4)) - 1911}年`
    const name = pdfFileName(kind, period, version)
    const id = await uploadPdf(creds, [DRIVE_ROOT, kind === 'month' ? '月報' : '旬報', year], name, new Uint8Array(await pdfRes.arrayBuffer()))
    const { error } = await sb.from('data_reports').update({ drive_file_id: id })
      .eq('kind', kind).eq('period', period).eq('version', version)
    if (error) throw new Error(`data_reports 更新失敗：${error.message}`)
    console.log(`✓ 已上傳：我的雲端硬碟/${DRIVE_ROOT}/旬報/${year}/${name}`)
  }
}

main().catch(err => { console.error('✗', err instanceof Error ? err.message : err); process.exitCode = 1 })
