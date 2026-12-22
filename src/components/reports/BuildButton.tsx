'use client'

/**
 * 「建立報表」按鈕：輸入密碼（與 AI 問答同一組，存在瀏覽器）→ 觸發 GitHub Actions 產生凍結存檔、PDF、上傳 Drive，
 * 之後每 15 秒問一次進度，完成就請報告頁重新讀取（onDone）。
 * 內容跟最新版一樣時 Actions 不會出新版，頁面維持原版本。
 */
import { useEffect, useRef, useState } from 'react'
import { savePassword, usePassword } from '@/lib/chatPassword'
import type { ReportKind } from '@/lib/reports'

type Phase =
  | { k: 'idle' }
  | { k: 'ask' }                                   // 還沒輸入密碼
  | { k: 'sending' }
  | { k: 'running'; since: string; label: string }
  | { k: 'done'; msg: string }
  | { k: 'error'; msg: string }

const POLL_MS = 15_000
const GIVE_UP_MS = 20 * 60_000

/** period：旬報的批次寫入日，或月報的交易月份 */
export default function BuildButton({ kind, period, archived, onDone }: { kind: ReportKind; period: string; archived: boolean; onDone: () => void }) {
  const pw = usePassword()
  const [phase, setPhase] = useState<Phase>({ k: 'idle' })
  const [input, setInput] = useState('')
  const doneRef = useRef(onDone)
  useEffect(() => { doneRef.current = onDone }, [onDone])

  // 換期別時清掉上一期的狀態（執行中的除外：Actions 照跑，換回來還是會更新）
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 期別改變時重設按鈕狀態
    setPhase(p => (p.k === 'running' || p.k === 'sending' ? p : { k: 'idle' }))
  }, [kind, period])

  async function start(password: string) {
    setPhase({ k: 'sending' })
    try {
      const res = await fetch('/api/reports/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-chat-password': password },
        body: JSON.stringify(kind === 'month' ? { month: period } : { date: period }),
      })
      const j = (await res.json().catch(() => ({}))) as { since?: string; error?: string }
      if (res.status === 401) { savePassword(''); setPhase({ k: 'error', msg: '密碼錯誤，請重新輸入' }); return }
      savePassword(password)   // 密碼正確就記住（跟 AI 問答共用）
      if (!res.ok || !j.since) { setPhase({ k: 'error', msg: j.error ?? `建立失敗（${res.status}）` }); return }
      setPhase({ k: 'running', since: j.since, label: '已送出，等待 GitHub 開始…' })
    } catch {
      setPhase({ k: 'error', msg: '連線失敗，請稍後再試' })
    }
  }

  // 執行中：輪詢進度
  const since = phase.k === 'running' ? phase.since : null
  useEffect(() => {
    if (!since || !pw) return
    let alive = true
    const t0 = Date.now()
    const tick = async () => {
      if (!alive) return
      try {
        const res = await fetch(`/api/reports/build?since=${encodeURIComponent(since)}`, { headers: { 'x-chat-password': pw } })
        const j = (await res.json()) as { status?: string; conclusion?: string | null; error?: string }
        if (!alive) return
        if (!res.ok) { setPhase({ k: 'error', msg: j.error ?? '查詢進度失敗' }); return }
        if (j.status === 'completed') {
          if (j.conclusion === 'success') {
            setPhase({ k: 'done', msg: '完成（內容沒變時沿用原本版本）' })
            doneRef.current()
          } else {
            setPhase({ k: 'error', msg: `產生失敗（${j.conclusion ?? '未知'}），請到 GitHub Actions 看執行紀錄` })
          }
          return
        }
        if (Date.now() - t0 > GIVE_UP_MS) { setPhase({ k: 'error', msg: '超過 20 分鐘還沒完成，請到 GitHub Actions 查看' }); return }
        setPhase({ k: 'running', since, label: j.status === 'in_progress' ? '產生中（約 2–4 分鐘）…' : '排隊中…' })
      } catch { /* 網路短暫失敗：下一輪再問 */ }
      setTimeout(tick, POLL_MS)
    }
    const first = setTimeout(tick, 5_000)
    return () => { alive = false; clearTimeout(first) }
  }, [since, pw])

  const busy = phase.k === 'sending' || phase.k === 'running'
  const click = () => {
    if (pw) void start(pw)
    else setPhase({ k: 'ask' })
  }

  return (
    <div className="rp-build">
      {phase.k === 'ask' ? (
        <form
          style={{ display: 'flex', gap: 6, alignItems: 'center' }}
          onSubmit={e => { e.preventDefault(); if (input) void start(input) }}
        >
          <input
            type="password" autoFocus aria-label="密碼" placeholder="密碼（同 AI 問答）" className="rp-select"
            style={{ width: 150 }} value={input} onChange={e => setInput(e.target.value)}
          />
          <button type="submit" className="rp-btn" disabled={!input}>確定</button>
          <button type="button" className="rp-btn" onClick={() => setPhase({ k: 'idle' })}>取消</button>
        </form>
      ) : (
        <button
          type="button" className="rp-btn" disabled={busy || pw === null} onClick={click}
          title="在 GitHub Actions 產生這一期的凍結存檔與 PDF，並上傳 Google Drive；內容沒變不會出新版"
        >
          {busy ? '產生中…' : archived ? '重新產生' : '建立報表'}
        </button>
      )}
      {(phase.k === 'running' || phase.k === 'done' || phase.k === 'error') && (
        <span className="rp-build-msg" data-bad={phase.k === 'error' || undefined} role="status">
          {phase.k === 'running' ? phase.label : phase.msg}
        </span>
      )}
    </div>
  )
}
