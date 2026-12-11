'use client'

/**
 * 土地頁共用的小元件與格式化（不含 recharts，避免拉進主 bundle）
 */
import { useEffect, useState, type ReactNode } from 'react'
import { LAND_DISTRICTS, ZONE_META, type ZoneClass } from '@/lib/land'

/**
 * 跟著 key 重設的狀態：key 變了就回到 fallback（使用者改過的值只在同一個 key 下有效）。
 * 取代「useEffect 監聽 key 再 setState」的寫法，少一次多餘的 render。
 */
export function useKeyedState<T>(key: string, fallback: T): [T, (v: T) => void] {
  const [s, setS] = useState<{ key: string; v: T } | null>(null)
  return [s && s.key === key ? s.v : fallback, (v: T) => setS({ key, v })]
}

/**
 * 依 url 抓 JSON：回傳最近一次成功的資料（換條件時先保留舊資料、淡出）、錯誤訊息、是否載入中。
 * url 為 null 時不抓。
 */
export function useLandFetch<T>(url: string | null): { data: T | null; error: string | null; loading: boolean } {
  const [res, setRes] = useState<{ url: string; data: T | null; error: string | null } | null>(null)
  useEffect(() => {
    if (!url) return
    let alive = true
    fetch(url)
      .then(r => r.json())
      .then(j => { if (alive) setRes(prev => ({ url, data: j.error ? (prev?.data ?? null) : (j as T), error: j.error ?? null })) })
      .catch(() => { if (alive) setRes(prev => ({ url, data: prev?.data ?? null, error: '資料載入失敗，請稍後再試' })) })
    return () => { alive = false }
  }, [url])
  return { data: res?.data ?? null, error: res?.url === url ? res.error : null, loading: !!url && res?.url !== url }
}

/** 樣本數低於這個值就標「樣本少」 */
export const SMALL_N = 30

/** 萬/坪：≥10 取 1 位小數，農地這種 <10 的取 2 位 */
export function fmtUnit(v: number | null | undefined): string {
  if (v == null) return '—'
  return v >= 10 ? v.toFixed(1) : v.toFixed(2)
}
export const fmtInt = (v: number | null | undefined) => (v == null ? '—' : Math.round(v).toLocaleString())

/** 民國日期：'2026-08-11' → '115/8/11' */
export function rocDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.split('-').map(Number)
  return `${y - 1911}/${m}/${d}`
}

export function yoy(cur: number | null | undefined, prev: number | null | undefined): number | null {
  if (cur == null || prev == null || prev === 0) return null
  return Math.round((cur / prev - 1) * 1000) / 10
}

export function YoyChip({ v }: { v: number | null }) {
  if (v == null) return <span className="ld-yoy" style={{ color: 'var(--text-faint)' }}>年增 —</span>
  const color = v > 0 ? 'var(--positive)' : v < 0 ? 'var(--negative)' : 'var(--text-muted)'
  return <span className="ld-yoy" style={{ color }}>年增 {v > 0 ? '▲' : v < 0 ? '▼' : ''}{Math.abs(v).toFixed(1)}%</span>
}

export function NBadge({ n }: { n: number }) {
  return (
    <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)' }}>
      n={fmtInt(n)}{n < SMALL_N && <span style={{ color: 'var(--warning)' }}>・樣本少</span>}
    </span>
  )
}

export function ZoneDot({ zone }: { zone: ZoneClass }) {
  return <i aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: ZONE_META[zone].color, marginRight: 5, verticalAlign: 0 }} />
}

export function Card({ title, sub, right, children, foot }: {
  title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; foot?: ReactNode
}) {
  return (
    <div className="ld-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-strong)' }}>{title}</div>
          {sub && <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', marginTop: 2 }}>{sub}</div>}
        </div>
        {right}
      </div>
      {children}
      {foot && <div style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', lineHeight: 1.6 }}>{foot}</div>}
    </div>
  )
}

/** 小型切換鈕群 */
export function Seg<T extends string>({ value, options, onChange, label }: {
  value: T; options: readonly { id: T; label: string }[]; onChange: (v: T) => void; label: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className="ld-seg">
      {options.map(o => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} data-on={value === o.id || undefined} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** 下拉選單（原生 select，手機好用） */
export function Select({ label, value, onChange, options, allLabel }: {
  label: string; value: string; onChange: (v: string) => void
  options: readonly { id: string; label: string }[]; allLabel?: string
}) {
  return (
    <label className="ld-select">
      <span>{label}</span>
      <select value={value} onChange={e => onChange(e.target.value)}>
        {allLabel != null && <option value="">{allLabel}</option>}
        {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  )
}

export const DISTRICT_OPTIONS = LAND_DISTRICTS.map(d => ({ id: d, label: d }))

export const YEAR_OPTIONS = [
  { id: '1', label: '近 1 年' }, { id: '2', label: '近 2 年' }, { id: '3', label: '近 3 年' },
  { id: '5', label: '近 5 年' }, { id: '0', label: '2020 年起' },
] as const

/** 頁面共用樣式 */
export const LAND_CSS = `
  .ld-card { min-width: 0; display: flex; flex-direction: column; gap: 10px; padding: 12px 14px;
    border-radius: var(--radius-lg); border: 1px solid var(--border-card); background: var(--surface-card); box-shadow: var(--shadow-card); }
  .ld-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 520px), 1fr)); gap: 12px; }
  .ld-yoy { font-size: var(--text-3xs); font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
  .ld-seg { display: inline-flex; padding: 2px; gap: 2px; border-radius: 999px; background: var(--surface-control); border: 1px solid var(--border-control); flex-wrap: wrap; }
  .ld-seg button { height: 26px; padding: 0 10px; border: 0; border-radius: 999px; background: transparent; cursor: pointer;
    font-size: var(--text-2xs); font-weight: var(--weight-semibold); font-family: var(--font-sans); color: var(--text-muted); white-space: nowrap; }
  .ld-seg button[data-on] { background: var(--accent-wash); color: var(--accent-tint); }
  .ld-select { display: inline-flex; align-items: center; gap: 6px; font-size: var(--text-2xs); color: var(--text-muted); }
  .ld-select select { height: 30px; padding: 0 8px; border-radius: var(--radius-md, 8px); border: 1px solid var(--border-control);
    background: var(--surface-control); color: var(--text-default); font-size: var(--text-xs); font-family: var(--font-sans); }
  .ld-filters { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; }
  .ld-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
  .ld-table { width: 100%; border-collapse: collapse; font-size: var(--text-2xs); }
  .ld-table th { text-align: right; font-weight: var(--weight-medium); color: var(--text-faint); padding: 6px 8px; border-bottom: 1px solid var(--border-card); white-space: nowrap; }
  .ld-table th.l, .ld-table td.l { text-align: left; }
  .ld-table td { padding: 6px 8px; border-bottom: 1px solid var(--border-card); color: var(--text-default); white-space: nowrap; text-align: right; vertical-align: top; }
  .ld-table td.num { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
  .ld-table td.wrap { white-space: normal; min-width: 160px; }
  .ld-table tr[data-out] td { color: var(--text-faint); }
  .ld-table th button { all: unset; cursor: pointer; }
  .ld-table th button[data-on] { color: var(--accent-tint); font-weight: var(--weight-semibold); }
  .ld-link { all: unset; cursor: pointer; color: var(--accent-tint); }
  .ld-link:hover { text-decoration: underline; }
  .ld-tag { display: inline-block; margin: 1px 4px 1px 0; padding: 0 5px; border-radius: 4px; font-size: var(--text-3xs); line-height: 1.6;
    color: var(--text-muted); background: var(--surface-control); }
  .ld-tag[data-out] { color: var(--warning); background: color-mix(in srgb, var(--warning) 14%, transparent); }
  .ld-tag[data-good] { color: var(--positive); background: color-mix(in srgb, var(--positive) 14%, transparent); }
  .ld-btn { height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--border-control); background: var(--surface-control);
    color: var(--text-default); font-size: var(--text-2xs); font-family: var(--font-sans); cursor: pointer; }
  .ld-btn:disabled { opacity: 0.4; cursor: default; }
  .ld-chip { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 4px 0 10px; border-radius: 999px;
    background: var(--accent-wash); color: var(--accent-tint); font-size: var(--text-2xs); font-weight: var(--weight-semibold); }
  .ld-chip button { all: unset; cursor: pointer; width: 20px; height: 20px; border-radius: 999px; text-align: center; line-height: 20px; }
  .ld-chip button:hover { background: var(--surface-hover); }
  .ld-notes { font-size: var(--text-2xs); color: var(--text-muted); }
  .ld-notes summary { cursor: pointer; color: var(--text-default); font-weight: var(--weight-semibold); }
  .ld-notes ul { margin: 6px 0 0; padding-left: 18px; line-height: 1.7; }
  .ld-skeleton { border-radius: var(--radius-lg); background: var(--surface-card); opacity: 0.5; }
`
