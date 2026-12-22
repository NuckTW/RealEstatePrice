/**
 * Google Drive 上傳（只用 drive.file 權限：只看得到、只能動這個程式自己建的資料夾與檔案）。
 * 不用 googleapis 套件，直接打 REST API。
 *
 * 憑證（GitHub secrets；一次性授權見 drive-auth.ts）：
 *   GDRIVE_CLIENT_ID、GDRIVE_CLIENT_SECRET：Google Cloud 專案 NUCK002 的「電腦版應用程式」OAuth 用戶端
 *   GDRIVE_REFRESH_TOKEN：使用者按同意後拿到的長期授權（專案已是「實際運作中」，不會 7 天過期）
 */

export interface DriveCreds { clientId: string; clientSecret: string; refreshToken: string }

/** Drive 上的資料夾：我的雲端硬碟/實價登錄報告/旬報/115年 */
export const DRIVE_ROOT = '實價登錄報告'

const FOLDER = 'application/vnd.google-apps.folder'
const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3'

export function driveCredsFromEnv(): DriveCreds | null {
  const { GDRIVE_CLIENT_ID: clientId, GDRIVE_CLIENT_SECRET: clientSecret, GDRIVE_REFRESH_TOKEN: refreshToken } = process.env
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null
}

/** 用 refresh token 換 1 小時的 access token */
export async function accessToken(c: DriveCreds): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: 'refresh_token',
    }),
  })
  const j = (await res.json()) as { access_token?: string; error?: string; error_description?: string }
  // invalid_grant＝授權被撤銷或失效，要重跑 drive-auth.ts
  if (!res.ok || !j.access_token) throw new Error(`Google 授權失敗：${j.error ?? res.status} ${j.error_description ?? ''}`.trim())
  return j.access_token
}

async function api<T>(token: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`Drive API ${res.status}：${(await res.text()).slice(0, 300)}`)
  return (await res.json()) as T
}

const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

/** 在 parent 底下找同名的檔案或資料夾（只會找到這個程式自己建的） */
async function findChild(token: string, parent: string, name: string, mime?: string): Promise<string | null> {
  const cond = [`name = '${q(name)}'`, `'${parent}' in parents`, 'trashed = false']
  if (mime) cond.push(`mimeType = '${mime}'`)
  const u = `${API}/files?${new URLSearchParams({ q: cond.join(' and '), fields: 'files(id)', spaces: 'drive', pageSize: '1' })}`
  const j = await api<{ files: { id: string }[] }>(token, u)
  return j.files[0]?.id ?? null
}

async function ensureFolder(token: string, parent: string, name: string): Promise<string> {
  const found = await findChild(token, parent, name, FOLDER)
  if (found) return found
  const j = await api<{ id: string }>(token, `${API}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }),
  })
  return j.id
}

/**
 * 上傳 PDF 到 我的雲端硬碟/<folders…>/<fileName>，回傳檔案 id。
 * 同一資料夾已有同名檔（上次傳成功但沒寫回資料庫）就直接沿用，不會重複上傳。
 */
export async function uploadPdf(c: DriveCreds, folders: string[], fileName: string, pdf: Uint8Array): Promise<string> {
  const token = await accessToken(c)
  let parent = 'root'
  for (const name of folders) parent = await ensureFolder(token, parent, name)

  const existing = await findChild(token, parent, fileName)
  if (existing) return existing

  // multipart/related：第一段是檔案資訊（JSON），第二段是 PDF 內容
  const boundary = `rp${Date.now().toString(36)}`
  const meta = JSON.stringify({ name: fileName, parents: [parent], mimeType: 'application/pdf' })
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`),
    Buffer.from(pdf),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  const j = await api<{ id: string }>(token, `${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  })
  return j.id
}
