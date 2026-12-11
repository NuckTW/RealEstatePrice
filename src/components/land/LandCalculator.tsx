'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { NON_URBAN_FAR, ZONE_META, type LandMarketResponse } from '@/lib/land'
import { Card, Select, Seg, DISTRICT_OPTIONS, fmtUnit, useKeyedState } from './landUi'

type CalcZone = 'res' | 'com' | 'nbld'
const NBLD_CATS = Object.keys(NON_URBAN_FAR)

/** 數字輸入：空字串＝未填 */
function NumField({ label, value, onChange, unit, hint, step = 'any', width = 96 }: {
  label: string; value: string; onChange: (v: string) => void; unit: string; hint?: ReactNode; step?: string; width?: number
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
      <span>{label}</span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input type="number" inputMode="decimal" min={0} step={step} value={value} onChange={e => onChange(e.target.value)}
          style={{ width, height: 32, padding: '0 8px', borderRadius: 8, border: '1px solid var(--border-control)', background: 'var(--surface-control)',
            color: 'var(--text-strong)', fontSize: 'var(--text-sm)', fontFamily: 'var(--font-mono)' }} />
        <span style={{ color: 'var(--text-faint)' }}>{unit}</span>
      </span>
      {hint && <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', lineHeight: 1.5 }}>{hint}</span>}
    </label>
  )
}

const pos = (s: string) => { const v = Number(s); return s !== '' && Number.isFinite(v) && v > 0 ? v : null }
const nonneg = (s: string) => { const v = Number(s); return s !== '' && Number.isFinite(v) && v >= 0 ? v : null }

/**
 * 銷坪地價試算：把地坪單價換算成「每銷售坪分攤多少土地成本」，再和該區預售行情比。
 *
 *   銷坪倍數       ＝ 容積率 ×（1＋容積獎勵）× 銷坪係數
 *   每銷坪土地成本 ＝ 地坪單價 ÷ 銷坪倍數
 *   土地成本占比   ＝ 每銷坪土地成本 ÷ 預售單價
 *   容積單價       ＝ 地坪單價 ÷ 容積率（跨分區比較用，不含獎勵）
 *
 * 都市土地容積率依各都市計畫而定，網站沒有可靠的對照表，一律由使用者填；
 * 非都市建地用法定上限（非都市土地使用管制規則第 9 條）。
 */
export default function LandCalculator({ market, district: pageDistrict }: { market: LandMarketResponse | null; district: string }) {
  const firstDistrict = market?.districtTable?.rows[0]?.district ?? '安南區'
  // 頁面上方切行政區時跟著換；試算裡自己選的區只在頁面行政區不變時有效
  const [district, setDistrict] = useKeyedState(pageDistrict, pageDistrict || firstDistrict)
  const [zone, setZone] = useState<CalcZone>('res')
  const [nbldCat, setNbldCat] = useState('乙種建築用地')
  const [bonus, setBonus] = useState('0')
  const [coef, setCoef] = useState('1.7')
  const [target, setTarget] = useState('30')

  const refLand = market?.districtTable?.rows.find(r => r.district === district)?.zones[zone] ?? null
  const refPresale = market?.presale?.rows.find(r => r.district === district) ?? null

  // 換區／換分區時帶入行情中位數（使用者改過的值，換區或換分區後就回到新的中位數）
  const [land, setLand] = useKeyedState(`${district}|${zone}`, refLand?.p50 != null && refLand.n >= 5 ? String(refLand.p50) : '')
  const [presale, setPresale] = useKeyedState(district, refPresale?.p50 != null ? String(refPresale.p50) : '')
  // 非都市建地帶法定容積率；都市土地留空讓使用者填（換區時保留，換分區時清掉）
  const [far, setFar] = useKeyedState(`${zone}|${nbldCat}`, zone === 'nbld' ? String(NON_URBAN_FAR[nbldCat].far) : '')

  const r = useMemo(() => {
    const L = pos(land), F = pos(far), B = nonneg(bonus), C = pos(coef), P = pos(presale), T = pos(target)
    if (L == null || F == null || B == null || C == null) return null
    const mult = (F / 100) * (1 + B / 100) * C
    const perSale = L / mult
    return {
      mult,
      perSale,
      share: P ? (perSale / P) * 100 : null,
      farUnit: L / (F / 100),
      maxLand: P && T ? P * (T / 100) * mult : null,
      P, T,
    }
  }, [land, far, bonus, coef, presale, target])

  const zoneOpts = [
    { id: 'res' as const, label: ZONE_META.res.short },
    { id: 'com' as const, label: ZONE_META.com.short },
    { id: 'nbld' as const, label: ZONE_META.nbld.short },
  ]

  return (
    <Card
      title="銷坪地價試算"
      sub="把地價換成「每賣一坪要攤多少土地成本」，和該區預售行情比"
      foot={<>
        銷坪係數＝銷售坪數 ÷ 容積樓地板面積，反映公設、陽台、梯廳等不計容積但可銷售的面積，依產品規劃差異很大（1.7 只是起始值，請依自己的規劃調整）。
        預售單價為該區預售「住宅大樓＋華廈」中位數，不分屋齡地段，個案定價可能高低差很多。試算不含營建、稅費、資金成本，不構成投資建議。
      </>}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
        <Select label="行政區" value={district} onChange={setDistrict} options={DISTRICT_OPTIONS} />
        <Seg label="分區" value={zone} onChange={setZone} options={zoneOpts} />
        {zone === 'nbld' && <Select label="編定" value={nbldCat} onChange={setNbldCat} options={NBLD_CATS.map(c => ({ id: c, label: c.replace('建築用地', '建') }))} />}
      </div>

      <div className="ld-calc">
        <div className="ld-calc-in">
          <NumField label="地坪單價" value={land} onChange={setLand} unit="萬/坪"
            hint={refLand ? <>行情中位 {fmtUnit(refLand.p50)}（{market?.districtTable?.from}–{market?.districtTable?.to}，{refLand.n} 筆{refLand.n < 5 ? '，太少不帶入' : ''}）</> : '這區這個分區近一年沒有行情交易，請自填'} />
          <NumField label="容積率" value={far} onChange={setFar} unit="%" step="10"
            hint={zone === 'nbld'
              ? `${nbldCat}法定上限 ${NON_URBAN_FAR[nbldCat].far}%（建蔽 ${NON_URBAN_FAR[nbldCat].coverage}%）`
              : '依土地使用分區證明或都市計畫書填寫（同為住宅區，各計畫區容積率不同）'} />
          <NumField label="容積獎勵" value={bonus} onChange={setBonus} unit="%" step="5" hint="危老、容積移轉、綜合設計等，沒有填 0" />
          <NumField label="銷坪係數" value={coef} onChange={setCoef} unit="倍" step="0.05" width={80} hint="銷售坪 ÷ 容積樓地板" />
          <NumField label="預售單價" value={presale} onChange={setPresale} unit="萬/坪"
            hint={refPresale ? <>{district}預售大樓＋華廈中位 {fmtUnit(refPresale.p50)}（{market?.presale?.from}–{market?.presale?.to}，{refPresale.n} 筆）</> : '這區近一年沒有預售大樓成交，請自填'} />
        </div>

        <div className="ld-calc-out">
          {!r ? (
            <div style={{ color: 'var(--text-faint)', fontSize: 'var(--text-xs)', lineHeight: 1.7 }}>
              填入地坪單價與容積率就會算出結果。{zone !== 'nbld' && '都市土地的容積率請自行查詢後填寫。'}
            </div>
          ) : (
            <>
              <Out label="每銷坪土地成本" value={fmtUnit(r.perSale)} unit="萬/銷坪" big
                formula={`${fmtUnit(Number(land))} ÷ ${r.mult.toFixed(2)}（銷坪倍數 = ${far}% × ${(1 + Number(bonus) / 100).toFixed(2)} × ${coef}）`} />
              <Out label="土地成本占預售單價" value={r.share == null ? '—' : r.share.toFixed(1)} unit="%" big
                formula={r.P ? `${fmtUnit(r.perSale)} ÷ ${fmtUnit(r.P)}` : '需要預售單價'} />
              <Out label="容積單價" value={fmtUnit(r.farUnit)} unit="萬/容積坪"
                formula={`${fmtUnit(Number(land))} ÷ ${far}%（不含獎勵，用來比較不同容積率的土地）`} />
              <div style={{ borderTop: '1px dashed var(--border-card)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                  反推：土地成本想壓在預售單價的
                  <input type="number" inputMode="decimal" min={1} max={100} value={target} onChange={e => setTarget(e.target.value)}
                    aria-label="目標土地成本占比"
                    style={{ width: 56, height: 28, padding: '0 6px', borderRadius: 6, border: '1px solid var(--border-control)', background: 'var(--surface-control)', color: 'var(--text-strong)', fontFamily: 'var(--font-mono)' }} />
                  % 以內
                </span>
                <Out label="可承受地坪單價" value={r.maxLand == null ? '—' : fmtUnit(r.maxLand)} unit="萬/坪"
                  formula={r.maxLand == null ? '需要預售單價與目標占比' : `${fmtUnit(r.P)} × ${r.T}% × ${r.mult.toFixed(2)}；目標占比請依自己的成本結構設定`} />
              </div>
            </>
          )}
        </div>
      </div>
    </Card>
  )
}

function Out({ label, value, unit, formula, big }: { label: string; value: string; unit: string; formula: string; big?: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-muted)' }}>{label}</span>
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
        <span style={{ fontSize: big ? 'var(--text-xl)' : 'var(--text-base)', fontWeight: 'var(--weight-bold)', color: 'var(--text-strong)', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>{value}</span>
        <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-faint)' }}>{unit}</span>
      </span>
      <span style={{ fontSize: 'var(--text-3xs)', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)' }}>{formula}</span>
    </div>
  )
}
