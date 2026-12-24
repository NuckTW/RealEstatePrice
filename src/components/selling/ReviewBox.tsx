'use client'

import { useCallback, useEffect, useState } from 'react'
import { savePassword, usePassword } from '@/lib/chatPassword'
import { REVIEW_META, lookupLinks, rocDay, type ReviewStatus, type SellingProject } from '@/lib/selling'
import type { LatLon } from './SellingMap'

/**
 * 人工確認區：外部網站查詢連結（自己點開看）＋「在售／完銷／查無／還沒開賣」按鈕＋調整位置。
 * 只存自己的判斷與日期；需要密碼（與 AI 問答同一組，記在瀏覽器）。
 */
export default function ReviewBox({ p, draft, onEdit, onSaved }: {
  p: SellingProject
  /** 調整位置中的草稿；null＝沒有在調整 */
  draft: LatLon | null
  onEdit: (on: boolean) => void
  onSaved: () => Promise<void>
}) {
  const pw = usePassword()
  /** 備註是內部筆記，要密碼才讀得到；saved＝null 代表還沒讀到，這時不開放編輯，免得蓋掉舊的 */
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null)
  /** 還沒輸入密碼時，先記住要送什麼，輸入後直接送出；空物件＝只是要看備註 */
  const [pending, setPending] = useState<Record<string, unknown> | null>(null)
  const [input, setInput] = useState('')

  const loadNote = useCallback(async (password: string) => {
    try {
      const res = await fetch(`/api/selling/review?key=${encodeURIComponent(p.project_key)}`, { headers: { 'x-chat-password': password }, cache: 'no-store' })
      const j = (await res.json().catch(() => ({}))) as { note?: string | null; error?: string }
      if (res.status === 401) { savePassword(''); setPending({}); setMsg({ bad: true, text: '密碼錯誤，請重新輸入' }); return }
      if (!res.ok) { setMsg({ bad: true, text: j.error ?? '讀取備註失敗' }); return }
      setSaved(j.note ?? ''); setNote(j.note ?? '')
      setPending(null); setInput(''); setMsg(null)
      savePassword(password)
    } catch { setMsg({ bad: true, text: '讀取備註失敗，請稍後再試' }) }
  }, [p.project_key])
  const needNote = saved === null
  // eslint-disable-next-line react-hooks/set-state-in-effect -- 有密碼時讀一次備註
  useEffect(() => { if (pw && needNote) void loadNote(pw) }, [pw, needNote, loadNote])

  async function send(patch: Record<string, unknown>, password: string) {
    setBusy(true); setMsg(null)
    try {
      const res = await fetch('/api/selling/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-chat-password': password },
        body: JSON.stringify({ key: p.project_key, ...patch }),
      })
      const j = (await res.json().catch(() => ({}))) as { error?: string }
      if (res.status === 401) { savePassword(''); setPending(patch); setMsg({ bad: true, text: '密碼錯誤，請重新輸入' }); return }
      if (!res.ok) { setMsg({ bad: true, text: j.error ?? `儲存失敗（${res.status}）` }); return }
      savePassword(password)
      setPending(null); setInput('')
      if ('note' in patch) setSaved((patch.note as string | null) ?? '')
      if ('position' in patch) onEdit(false)
      await onSaved()
      setMsg({ bad: false, text: '已儲存' })
    } catch {
      setMsg({ bad: true, text: '連線失敗，請稍後再試' })
    } finally { setBusy(false) }
  }
  const submit = (patch: Record<string, unknown>) => { if (pw) void send(patch, pw); else { setMsg(null); setPending(patch) } }

  const current = p.review?.status ?? null
  const noteChanged = saved !== null && note.trim() !== saved
  return (
    <section aria-label="人工確認" className="sr-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <h3 className="sr-h">人工確認</h3>
        <span className="sr-sub">{current ? `${REVIEW_META[current]}・${rocDay(p.review?.checkedAt)}` : '還沒有人確認過'}</span>
      </div>
      {p.recheck && <p className="sr-warn">需要重新確認：{p.recheck}</p>}

      <div className="sr-row">
        <span className="sr-sub">先查一下：</span>
        {lookupLinks(p).map(l => <a key={l.label} href={l.href} target="_blank" rel="noreferrer" className="sr-link">{l.label} ↗</a>)}
      </div>

      <div className="sr-row" role="group" aria-label="確認結果">
        {(Object.keys(REVIEW_META) as ReviewStatus[]).map(s => (
          <button key={s} type="button" className="sr-btn" data-on={current === s || undefined} aria-pressed={current === s} disabled={busy}
            onClick={() => submit({ status: s, ...(noteChanged ? { note: note.trim() || null } : {}) })}>{REVIEW_META[s]}</button>
        ))}
        {current && <button type="button" className="sr-btn sr-ghost" disabled={busy} onClick={() => submit({ status: null })}>清除</button>}
      </div>

      <div className="sr-row">
        {saved === null && !pw ? (
          <button type="button" className="sr-btn sr-ghost" onClick={() => { setMsg(null); setPending({}) }}>輸入密碼看備註</button>
        ) : (
          <>
            <input className="sr-input" value={note} maxLength={200} disabled={saved === null} onChange={e => setNote(e.target.value)}
              placeholder={saved === null ? '讀取備註中…' : '內部備註（要密碼才看得到，例：剩 3 戶）'} aria-label="內部備註" />
            <button type="button" className="sr-btn" disabled={busy || !noteChanged} onClick={() => submit({ note: note.trim() || null })}>存備註</button>
          </>
        )}
      </div>

      <div className="sr-row">
        {draft ? (
          <>
            <span className="sr-sub">拖曳圖釘或點地圖選位置</span>
            <button type="button" className="sr-btn" data-on disabled={busy} onClick={() => submit({ position: draft })}>存這個位置</button>
            <button type="button" className="sr-btn sr-ghost" disabled={busy} onClick={() => onEdit(false)}>取消</button>
          </>
        ) : (
          <>
            <button type="button" className="sr-btn" disabled={busy} onClick={() => onEdit(true)}>{p.lat == null ? '標出位置' : '調整位置'}</button>
            {p.loc_precision === 'manual' && <button type="button" className="sr-btn sr-ghost" disabled={busy} onClick={() => submit({ position: null })}>改回自動定位</button>}
          </>
        )}
      </div>

      {pending && (
        <form className="sr-row" onSubmit={e => { e.preventDefault(); if (input) void (Object.keys(pending).length ? send(pending, input) : loadNote(input)) }}>
          <input className="sr-input" type="password" autoFocus value={input} onChange={e => setInput(e.target.value)} placeholder="密碼（同 AI 問答）" aria-label="密碼" />
          <button type="submit" className="sr-btn" data-on disabled={!input || busy}>確定</button>
          <button type="button" className="sr-btn sr-ghost" onClick={() => { setPending(null); setInput(''); setMsg(null) }}>取消</button>
        </form>
      )}
      {(busy || msg) && <p role="status" className={msg?.bad ? 'sr-warn' : 'sr-sub'} style={{ margin: 0 }}>{busy ? '儲存中…' : msg!.text}</p>}

      <style>{`
        .sr-box { display:flex; flex-direction:column; gap:10px; padding:12px; border:1px solid var(--border-control); border-radius:var(--radius-lg); background:var(--surface-card); }
        .sr-h { margin:0; font-size:var(--text-sm); font-weight:var(--weight-semibold); color:var(--text-strong); }
        .sr-sub { font-size:var(--text-2xs); color:var(--text-muted); }
        .sr-warn { margin:0; font-size:var(--text-2xs); color:var(--negative); }
        .sr-row { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
        .sr-link { font-size:var(--text-xs); color:var(--accent-tint); font-weight:var(--weight-semibold); text-decoration:none; padding:4px 2px; }
        .sr-link:hover { text-decoration:underline; }
        .sr-btn { min-height:32px; padding:0 12px; border-radius:var(--radius-md); border:1px solid var(--border-control); background:var(--surface-control);
          color:var(--text-default); font-size:var(--text-xs); font-family:var(--font-sans); cursor:pointer; }
        .sr-btn[data-on] { background:var(--accent); border-color:var(--accent); color:var(--on-accent); font-weight:var(--weight-semibold); }
        .sr-btn.sr-ghost { background:transparent; color:var(--text-muted); }
        .sr-btn:disabled { opacity:.5; cursor:not-allowed; }
        .sr-input { flex:1 1 180px; min-width:0; height:32px; padding:0 10px; border-radius:var(--radius-md); border:1px solid var(--border-control);
          background:var(--surface-control); color:var(--text-default); font-size:var(--text-xs); font-family:var(--font-sans); }
        .sr-btn:focus-visible, .sr-input:focus-visible, .sr-link:focus-visible { outline:2px solid var(--focus-ring); outline-offset:2px; }
        @media (max-width: 767px) { .sr-btn { min-height:40px; } .sr-input { height:40px; font-size:16px; } }
      `}</style>
    </section>
  )
}
