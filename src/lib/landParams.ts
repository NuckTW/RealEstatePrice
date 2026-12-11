/**
 * /api/land/* 共用的參數驗證：一律白名單或長度限制，組 SQL 前就把不合法的值擋掉
 */
import { isLandDistrict, isZoneClass, isSizeBand, SIZE_BANDS, type ZoneClass } from '@/lib/land'
import type { LandWhereInput } from '@/lib/queries/land'

/** 期間選項（年）；0 = 全部（2020 年起） */
export const LAND_YEARS = [1, 2, 3, 5, 0] as const

/** 地段名稱：中文／英數、最長 30 字；控制字元、引號以外的符號一律拒絕 */
function cleanText(v: string | null, max: number): string | null {
  if (!v) return null
  const s = v.trim()
  if (!s || s.length > max) return null
  return /^[\p{Script=Han}\p{L}\p{N}\s\-()（）・]+$/u.test(s) ? s : null
}

/** lastDate（YYYY-MM-DD）往前推 years 年 */
export function yearsBefore(lastDate: string, years: number): string | null {
  if (!years) return null
  const [y, m, d] = lastDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y - years, m - 1, d + 1))
  return dt.toISOString().slice(0, 10)
}

export function parseLandWhere(p: URLSearchParams, lastDate: string, defaultYears = 2): LandWhereInput & { years: number } {
  const district = p.get('district')
  const zone = p.get('zone')
  const size = p.get('size')
  const yRaw = Number(p.get('years') ?? defaultYears)
  const years = (LAND_YEARS as readonly number[]).includes(yRaw) ? yRaw : defaultYears
  const band = isSizeBand(size) ? SIZE_BANDS.find(b => b.id === size)! : null
  return {
    district: isLandDistrict(district) ? district : null,
    zone: isZoneClass(zone) ? (zone as ZoneClass) : null,
    minPing: band ? band.min || null : null,
    maxPing: band ? band.max : null,
    from: yearsBefore(lastDate, years) ?? '2020-01-01',
    section: cleanText(p.get('section'), 30),
    q: cleanText(p.get('q'), 20),
    scope: p.get('scope') === 'all' ? 'all' : 'clean',
    years,
  }
}
