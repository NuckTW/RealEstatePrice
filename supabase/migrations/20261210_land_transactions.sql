-- ============================================================
-- 土地交易入庫：land_transactions（主表）＋ land_parcels（每筆交易的各筆地號）
-- ⚠️ 請用 supabase CLI 手動執行（確認後再跑），不要用 db push：
--    supabase db query --linked --project-ref <ref> -f supabase/migrations/20261210_land_transactions.sql
-- 本檔可重複執行
--
-- 為什麼另開表、不塞進 transactions：
--   全站統計、地圖、AI 問答都假設 transactions 每一筆都是「房地／建物」交易，
--   土地一混進去，所有中位數、件數都要改條件，漏一處就算錯。分表最安全。
--
-- 資料來源：內政部實價登錄 a 檔（交易標的＝土地）＋ a_land 子表（每筆地號的面積、分區、持分）
--   - 匯入程式：scripts/land_import.py（排程 fetch_latest.py 會一起跑）
--   - 編號在官方檔裡跨季唯一，所以直接當主鍵（不像 transactions 要配季別）
--   - 這兩張表沒有人工回填的欄位，季檔重抓時直接覆寫，官方的回溯更正會自動套用
-- ============================================================

CREATE TABLE IF NOT EXISTS land_transactions (
  serial_number       VARCHAR(30) PRIMARY KEY,   -- 編號
  source_season       VARCHAR(10) NOT NULL,      -- 來源季別（季檔＝發布季；批次／本期＝依交易日推算）
  district            VARCHAR(20),               -- 鄉鎮市區
  location            TEXT,                      -- 土地位置，e.g. '三德段1012地號'（多筆時官方只列一筆）
  section             TEXT,                      -- 地段（從 location 拆出），e.g. '三德段'、'埤子頭段五汴頭小段'
  transaction_date    DATE,                      -- 交易年月日
  parcel_count        SMALLINT,                  -- 交易筆棟數的「土地 N 筆」
  land_area_sqm       NUMERIC(12,2),             -- 土地移轉總面積（㎡，持分移轉時已乘上持分）
  urban_zone          TEXT,                      -- 都市土地使用分區（住／商／工／農／都市：其他:道路用地…）
  non_urban_zone      VARCHAR(20),               -- 非都市土地使用分區（特定農業區、鄉村區…）
  non_urban_category  VARCHAR(20),               -- 非都市土地使用編定（農牧用地、乙種建築用地…）
  total_price         BIGINT,                    -- 總價（元）
  unit_price_sqm      NUMERIC(12,2),             -- 單價（元/㎡）
  notes               TEXT,                      -- 備註（特殊關係、協議價購、公設保留地…統計時要排除的線索）
  share_type          VARCHAR(4),                -- 持分型態：全筆／持分／混合（由子表彙整；子表缺漏時為 NULL）
  created_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_land_tx_date          ON land_transactions(transaction_date);
CREATE INDEX IF NOT EXISTS idx_land_tx_district_date ON land_transactions(district, transaction_date);

CREATE TABLE IF NOT EXISTS land_parcels (
  serial_number  VARCHAR(30) NOT NULL REFERENCES land_transactions(serial_number) ON DELETE CASCADE,
  seq            SMALLINT    NOT NULL,           -- 同一筆交易內的順序（照官方檔排列）
  section        TEXT,                           -- 土地位置（地段）
  parcel_no      VARCHAR(10),                    -- 地號，官方 8 碼：前 4 碼母號＋後 4 碼子號（'01380003' = 138-3）
  area_sqm       NUMERIC(12,2),                  -- 土地移轉面積（㎡，已乘持分）
  zoning         TEXT,                           -- 使用分區或編定（原文）
  share_num      BIGINT,                         -- 權利人持分分子
  share_den      BIGINT,                         -- 權利人持分分母
  transfer       VARCHAR(4),                     -- 移轉情形：全筆／持分
  PRIMARY KEY (serial_number, seq)
);

-- 之後做地圖定位時用：同地段＋地號找交易
CREATE INDEX IF NOT EXISTS idx_land_parcels_section_no ON land_parcels(section, parcel_no);

-- ------------------------------------------------------------
-- 權限：跟其他核心表一樣，開 RLS、收回 anon / authenticated（網站與排程用 service role，不受影響）
-- AI 問答（chat_reader）暫不開放，等土地獵地功能一起處理
-- ------------------------------------------------------------
ALTER TABLE land_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE land_parcels      ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON land_transactions FROM anon, authenticated;
REVOKE ALL ON land_parcels      FROM anon, authenticated;
