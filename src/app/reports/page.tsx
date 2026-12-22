import type { Metadata } from 'next'
import ReportView from '@/components/reports/ReportView'

export const metadata: Metadata = {
  title: '報告｜台南市不動產分析',
  description: '每批實價登錄資料的旬報：預售與新成屋（屋齡 0–5 年）平均單價、總價、產品結構、新案雷達與逐筆明細。',
}

export default function ReportsPage() {
  return <ReportView />
}
