'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

/** 建案頁的子頁籤：建案排行 ／ 建商查詢 */
const TABS = [
  { href: '/projects',          label: '建案排行' },
  { href: '/projects/builders', label: '建商查詢' },
]

export default function ProjectsTabs() {
  const pathname = usePathname()
  return (
    <nav aria-label="建案子頁" style={{ display: 'flex', gap: 4, padding: 3, borderRadius: 999, background: 'var(--surface-control)', width: 'fit-content' }}>
      {TABS.map(t => {
        const on = pathname === t.href
        return (
          <Link key={t.href} href={t.href} aria-current={on ? 'page' : undefined}
            style={{
              height: 28, display: 'inline-flex', alignItems: 'center', padding: '0 14px', borderRadius: 999,
              fontSize: 'var(--text-2xs)', fontWeight: on ? 700 : 500, textDecoration: 'none',
              background: on ? 'var(--surface-card)' : 'transparent',
              color: on ? 'var(--text-strong)' : 'var(--text-muted)',
              boxShadow: on ? 'var(--shadow-card, 0 1px 2px rgba(0,0,0,.12))' : 'none',
            }}>
            {t.label}
          </Link>
        )
      })}
    </nav>
  )
}
