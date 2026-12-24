import type { Metadata } from 'next'
import SellingClient from '@/components/selling/SellingClient'

export const metadata: Metadata = {
  title: '在售建案地圖｜台南市不動產分析',
  description: '台南目前在售的預售屋與新成屋：由預售備查、實價登錄與建照資料推估銷售與工程狀態，標在地圖上。',
}

export default function SellingPage() {
  return <SellingClient />
}
