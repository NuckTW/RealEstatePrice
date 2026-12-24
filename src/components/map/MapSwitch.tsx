import Link from 'next/link'

/** 兩張地圖的切換：成交行情（首頁）／在售建案（/selling） */
export default function MapSwitch({ active }: { active: 'deals' | 'selling' }) {
  const items = [['deals', '/', '成交行情'], ['selling', '/selling', '在售建案']] as const
  return (
    <nav aria-label="切換地圖" className="ms-seg">
      {items.map(([k, href, label]) => (
        <Link key={k} href={href} aria-current={k === active ? 'page' : undefined}>{label}</Link>
      ))}
      <style>{`
        .ms-seg { display:inline-flex; padding:3px; gap:2px; border-radius:999px; background:var(--surface-overlay);
          border:1px solid var(--border-control); box-shadow:var(--shadow-pop); }
        .ms-seg a { height:30px; padding:0 12px; border-radius:999px; display:inline-flex; align-items:center; text-decoration:none;
          color:var(--text-muted); font-size:var(--text-xs); font-family:var(--font-sans); white-space:nowrap; }
        .ms-seg a[aria-current] { background:var(--accent); color:var(--on-accent); font-weight:var(--weight-semibold); }
        .ms-seg a:focus-visible { outline:2px solid var(--focus-ring); outline-offset:2px; }
      `}</style>
    </nav>
  )
}
