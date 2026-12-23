'use client'

/**
 * 甜甜圈圖（純 SVG，不拉 recharts）：圓周長 100 的圓，用 stroke-dasharray 畫各段。
 * 每段之間留 0.8 的間隙，從 12 點鐘方向順時針排列；滑過一段會出現原生提示（<title>）。
 */
export interface Slice { key: string; label: string; value: number; color: string; note?: string }

const R = 15.915        // 2πr ≈ 100
const GAP = 0.8

export default function Donut({ slices, size = 120, center, sub, label }: {
  slices: Slice[]; size?: number; center: string; sub?: string; label: string
}) {
  const total = slices.reduce((s, x) => s + x.value, 0)
  const shown = slices.filter(s => s.value > 0)
  const gap = shown.length > 1 ? GAP : 0
  // 每段的起點＝前面各段占比的累計（用 reduce 算，不在 render 中改寫變數）
  const pcts = shown.map(s => (s.value / total) * 100)
  const starts = pcts.reduce<number[]>((a, p, i) => [...a, i === 0 ? 0 : a[i - 1] + pcts[i - 1]], [])
  const arcs = shown.map((s, i) => {
    const len = Math.max(pcts[i] - gap, 0.4)
    return { ...s, pct: pcts[i], dash: `${len} ${100 - len}`, offset: 25 - starts[i] }
  })
  return (
    <div style={{ position: 'relative', width: size, height: size, flex: 'none' }}>
      <svg viewBox="0 0 42 42" width={size} height={size} role="img" aria-label={label}>
        <circle cx="21" cy="21" r={R} fill="none" stroke="var(--surface-control)" strokeWidth="5" />
        {arcs.map(a => (
          <circle key={a.key} cx="21" cy="21" r={R} fill="none" stroke={a.color} strokeWidth="5"
            strokeDasharray={a.dash} strokeDashoffset={a.offset}>
            <title>{`${a.label}：${a.value} 筆（${a.pct.toFixed(1)}%）${a.note ? `・${a.note}` : ''}`}</title>
          </circle>
        ))}
      </svg>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
        <span className="rp-n" style={{ fontSize: size >= 140 ? 'var(--text-xl)' : 'var(--text-lg)', fontWeight: 600, color: 'var(--text-strong)' }}>{center}</span>
        {sub && <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>{sub}</span>}
      </div>
    </div>
  )
}
