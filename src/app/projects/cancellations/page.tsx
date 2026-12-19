import { Suspense } from 'react'
import type { Metadata } from 'next'
import CancellationList from '@/components/projects/CancellationList'

export const metadata: Metadata = {
  title: '預售解約名單｜台南市不動產分析',
  description: '台南預售屋實價登錄解約件總表：建案、棟號樓層、簽約與解約日、原約價格與再售價差，可篩選、下載。',
}

export default function CancellationsPage() {
  // CancellationList 透過 useGlobalFilters（useSearchParams）取得篩選，靜態預產需要 Suspense 邊界
  return (
    <Suspense fallback={<div style={{ padding: 40, color: 'var(--text-faint)', fontSize: 'var(--text-sm)' }}>載入中…</div>}>
      <CancellationList />
    </Suspense>
  )
}
