/** 建商查詢頁共用的格式化工具 */

/** 'YYYY-MM-DD' 或 'YYYY-MM' → 民國 'YYY/MM' */
export function roc(s: string | null | undefined): string {
  if (!s || s.length < 7) return '—'
  return `${parseInt(s.slice(0, 4)) - 1911}/${s.slice(5, 7)}`
}

export const rocYear = (y: number | null | undefined) => (y == null ? '—' : String(y - 1911))

export const fmt = (v: number | null | undefined, d = 0) =>
  v == null ? '—' : v.toLocaleString('zh-TW', { maximumFractionDigits: d, minimumFractionDigits: d })

/** 0.123 → '12%'；signed=true 時正數加 '+' */
export function pct(v: number | null | undefined, d = 0, signed = false): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const s = (v * 100).toFixed(d)
  return signed && v > 0 ? `+${s}%` : `${s}%`
}

/** 年份區間（西元 → 民國） */
export function yearRange(a: number | null | undefined, b: number | null | undefined): string {
  if (a == null) return '—'
  return a === b || b == null ? rocYear(a) : `${rocYear(a)}–${rocYear(b)}`
}
