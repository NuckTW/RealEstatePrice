'use client'

import dynamic from 'next/dynamic'

/** Leaflet 需要 window → 只在瀏覽器掛載（ssr:false 不能寫在 Server Component 裡，所以要這一層） */
const SellingWorkbench = dynamic(() => import('./SellingWorkbench'), {
  ssr: false,
  loading: () => (
    <div style={{
      height: 'calc(100dvh - var(--nav-h) - var(--tabbar-h))', display: 'flex', alignItems: 'center', justifyContent: 'center',
      color: 'var(--text-faint)', fontSize: 'var(--text-sm)', background: 'var(--bg-sunken)',
    }}>地圖載入中…</div>
  ),
})

export default function SellingClient() {
  return <SellingWorkbench />
}
