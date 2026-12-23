/**
 * 土地的分區分組與行情口徑（SQL 片段）。土地頁（queries/land.ts）與旬報（queries/reports.ts）共用。
 * ⚠️ 不可 import next/* 或 '@/…'：旬報的排程腳本會在 Next 之外載入這個檔（相對路徑可以）。
 */
import { MIN_SCOPE_PING, SQM_PER_PING } from '../land'

/**
 * 分區分組（見 lib/land.ts 的 ZoneClass）。都市土地的分區欄有兩種寫法：
 * 單字（住、商、工、農）與「都市：其他:第五種住宅區」這類全名；道路公設要先判斷，
 * 避免「道路用地(兼供河川使用)」之類被歸到其他類。
 */
export const ZONE_CLASS_SQL = (p = '') => `
  CASE
    WHEN ${p}urban_zone IS NOT NULL THEN CASE
      WHEN ${p}urban_zone ~ '(道路|道$|道路地|公共設施|停車場|綠地|公園|廣場|河川|學校|機關|市場|鐵路|溝|排水|堤防|水利|墓|變電|加油|郵政|電信|自來水|污水|垃圾|體育|社教|文教|醫療|抽水|滯洪|人行|兒童遊樂)' THEN 'pub'
      WHEN ${p}urban_zone IN ('住', '都市：住') OR ${p}urban_zone LIKE '%住宅%' THEN 'res'
      WHEN ${p}urban_zone IN ('商', '都市：商') OR ${p}urban_zone LIKE '%商業%' THEN 'com'
      WHEN ${p}urban_zone IN ('工', '都市：工') OR ${p}urban_zone LIKE '%工業%' THEN 'ind'
      WHEN ${p}urban_zone IN ('農', '都市：農') OR ${p}urban_zone ~ '(農業|保護區)' THEN 'uagr'
      ELSE 'uoth' END
    WHEN ${p}non_urban_category IN ('甲種建築用地', '乙種建築用地', '丙種建築用地', '丁種建築用地') THEN 'nbld'
    WHEN ${p}non_urban_category IN ('農牧用地', '養殖用地', '林業用地') THEN 'nagr'
    WHEN ${p}non_urban_category IS NOT NULL OR ${p}non_urban_zone IS NOT NULL THEN 'noth'
    ELSE 'unk' END`

/** 備註排除關鍵字（與 lib/land.ts NOTE_TAGS 裡 excluded=true 的項目一致） */
const EXCLUDED_NOTES_RE = '(特殊關係|共有土地|協議價購|債權債務|債務抵償|公共設施保留地|政府機關|標讓售|承購|地清)'

/**
 * 行情口徑（布林運算式）：全筆移轉、價格面積有效、非道路公設、備註無排除關鍵字、
 * 面積至少 MIN_SCOPE_PING 坪（未滿多半是鄰地合併、畸零小塊、巷道邊角，單價極端）
 */
export const LAND_SCOPE_SQL = (p = '') => `(
  ${p}share_type = '全筆'
  AND ${p}unit_price_sqm > 0 AND ${p}total_price > 0 AND ${p}land_area_sqm >= ${MIN_SCOPE_PING * SQM_PER_PING}
  AND (${ZONE_CLASS_SQL(p)}) <> 'pub'
  AND COALESCE(${p}notes, '') !~ '${EXCLUDED_NOTES_RE}'
)`
