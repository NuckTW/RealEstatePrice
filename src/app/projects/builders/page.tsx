import { Suspense } from 'react'
import type { Metadata } from 'next'
import BuildersPanel from '@/components/companies/BuildersPanel'

export const metadata: Metadata = {
  title: '建商查詢｜台南市不動產分析',
  description: '搜尋台南建設公司、營造廠，查看歷年預售建案、戶數、建照與完工時間、預售成交價。',
}

export default function BuildersPage() {
  // BuildersPanel 透過 useSearchParams 讀 ?q=&role=&c=，靜態預產需要 Suspense 邊界
  return (
    <Suspense fallback={<div style={{ padding: 40, color: 'var(--text-faint)', fontSize: 'var(--text-sm)' }}>載入中…</div>}>
      <BuildersPanel />
    </Suspense>
  )
}
