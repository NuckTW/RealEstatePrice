import type { Metadata } from 'next'
import LandSections from '@/components/land/LandSections'

export const metadata: Metadata = {
  title: '土地｜台南市不動產分析',
  description: '台南土地實價登錄：各分區地坪單價走勢、逐筆獵地清單、地段行情與銷坪地價試算。',
}

export default function LandPage() {
  return <LandSections />
}
