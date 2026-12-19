-- ============================================================
-- 成屋門牌 → 推估建案名稱 對照表
-- ⚠️ 請在 Supabase SQL Editor 或 supabase CLI 手動執行（確認後再跑）
-- 本檔可重複執行
--
-- 資料由 scripts/build_project_address_map.py --write 寫入（service role，整表同步）。
-- location_key 與成屋地圖標記同格式：transactions.address 去掉樓層
--   REGEXP_REPLACE(address, '[0-9零一二三四五六七八九十百千]+樓.*$', '')
-- 裸路名地址（沒寫臺南市X區）在不同行政區可能同字串，所以主鍵帶 district。
--
-- 部署順序：先跑本檔、再跑腳本寫入，最後才部署會 JOIN 這張表的網站程式
--   （表不存在時成屋地圖查詢會直接失敗）。
-- ============================================================

CREATE TABLE IF NOT EXISTS project_address_map (
  location_key  text        NOT NULL,  -- 去樓層原始地址（與成屋標記、building_locations 同格式）
  district      text        NOT NULL,
  door_key      text        NOT NULL,  -- 正規化門牌號（半形數字、補臺南市X區、去里鄰）
  project_name  text        NOT NULL,  -- 推估建案名稱（預售 project_name 的代表寫法）
  confidence    text        NOT NULL CHECK (confidence IN ('高', '中', '低')),
  method        text        NOT NULL,  -- 精確配對／放寬配對／同路段擴散／同區擴散
  evidence      int,                   -- 第 1、2 層：配到的成屋筆數；第 3、4 層：同使照的已知門牌數
  alt_projects  text,                  -- 其他候選建案（低信心時才有）
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (location_key, district)
);

CREATE INDEX IF NOT EXISTS idx_project_address_map_project ON project_address_map (project_name);
CREATE INDEX IF NOT EXISTS idx_project_address_map_door    ON project_address_map (door_key);

-- 跟其他核心表一致：開 RLS、收回 anon / authenticated；網站後端與腳本走 service role 不受影響
ALTER TABLE project_address_map ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON project_address_map FROM anon, authenticated;

-- AI 問答的唯讀角色（20261029_chat_query_readonly.sql 建的 chat_reader）存在才授權
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chat_reader') THEN
    GRANT SELECT ON project_address_map TO chat_reader;
    DROP POLICY IF EXISTS chat_reader_select ON project_address_map;
    CREATE POLICY chat_reader_select ON project_address_map FOR SELECT TO chat_reader USING (true);
  END IF;
END $$;
