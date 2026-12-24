import type { Metadata } from 'next'
import ReportView from '@/components/reports/ReportView'

export const metadata: Metadata = {
  title: '報告｜台南市不動產分析',
  description: '實價登錄旬報（每批資料）與月報（交易月份）：預售與新成屋（屋齡 0–5 年）平均單價、總價、產品結構、新案雷達與逐筆明細。',
}

export default function ReportsPage() {
  return <ReportView />
}
