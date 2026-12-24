-- ============================================================
-- 在售建案地圖（第 1 期：預售備查案＋備查案完工後的新成屋）
-- ⚠️ 請用 supabase CLI 手動執行（確認後再跑），不要用 db push；本檔可重複執行：
--   ~/.local/bin/supabase db query --linked --project-ref fhnopcpxgkmdjvnledtu \
--     -f supabase/migrations/20261224_sales_projects.sql
-- 執行後跑：python3 scripts/build_sales_projects.py          （先試算，不寫入）
--           python3 scripts/build_sales_projects.py --write
--
-- 資料表：
--   sales_projects         程式算出來的在售判斷，每旬重算（只更新有變動的列）
--   sales_project_reviews  人工確認（在售／完銷／查無、位置修正），程式永遠不會寫這張表
-- 兩張分開放，重算就不可能蓋掉人工確認的結果；合併規則在 src/lib/selling.ts
-- 存取：只走後端 API（service role / execute_query），啟用 RLS、不開公開 policy
-- ============================================================

CREATE TABLE IF NOT EXISTS sales_projects (
  project_key       text PRIMARY KEY,            -- 'P:'＋備查建案名；之後先建後售批次用別的前綴
  source            text NOT NULL CHECK (source IN ('moi_buildcase', 'new_house_batch')),
  project_name      text NOT NULL,
  tx_name           text,                        -- 成交表裡的建案名寫法（連到成交明細用）
  district          text NOT NULL,
  address           text,
  builder           text,                        -- 只有法人名稱
  building_type     text,                        -- 成交紀錄裡最多的型態
  -- 銷售
  auto_status       text NOT NULL CHECK (auto_status IN
                      ('presale', 'new_filing', 'new_house', 'unsure', 'sold_out', 'closed')),
  auto_confidence   text NOT NULL CHECK (auto_confidence IN ('high', 'medium', 'low')),
  auto_reason       text NOT NULL,               -- 給人看的判斷依據
  total_units       int,                         -- 備查戶數（含地主戶、保留戶）
  sold_presale      int NOT NULL DEFAULT 0,      -- 預售申報成交（已扣掉解約）
  cancel_count      int NOT NULL DEFAULT 0,
  last_presale_date date,
  first_sales_after int NOT NULL DEFAULT 0,      -- 完工後以成屋成交、且該戶之前沒有成交紀錄（推估建商首售）
  last_first_sale   date,
  unit_price        numeric(6,1),                -- 近一年成交均價（萬/坪）；近一年沒有就用全部成交
  declare_date      date,
  selling_start     date,
  selling_end       date,
  selling_period    text,                        -- 備查原文
  -- 工程
  build_status      text NOT NULL CHECK (build_status IN ('completed', 'started', 'unknown')),
  permit_nos        text[] NOT NULL DEFAULT '{}',
  permit_date       date,
  started_on        date,                        -- 已申報開工日（只有民國 105–112 年的舊檔查得到）
  first_reg_date    date,                        -- 第一次登記日（有值＝已完工）
  -- 位置
  land_lots         text,
  lat               numeric(9,6),
  lon               numeric(9,6),
  loc_precision     text CHECK (loc_precision IN ('parcel', 'parcel_near', 'road', 'section')),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE sales_projects IS
  '在售建案（程式每旬重算，scripts/build_sales_projects.py）；人工確認在 sales_project_reviews';
COMMENT ON COLUMN sales_projects.auto_status IS
  'presale 預售在售／new_filing 新備查尚無成交／new_house 新成屋在售／unsure 待確認／sold_out 推估完銷／closed 完工逾 2 年不列入';
COMMENT ON COLUMN sales_projects.loc_precision IS
  'parcel 地號中心／parcel_near 同母號鄰近地號／road 路段代表點／section 地段中心';

CREATE TABLE IF NOT EXISTS sales_project_reviews (
  project_key      text PRIMARY KEY,             -- 對應 sales_projects.project_key；不設外鍵，程式重算刪列時人工紀錄仍保留
  status           text CHECK (status IN ('selling', 'sold_out', 'not_found', 'not_started')),
  note             text CHECK (char_length(note) <= 200),
  lat              numeric(9,6),                 -- 人工修正的位置（優先於程式算的）
  lon              numeric(9,6),
  checked_at       timestamptz,                  -- 狀態確認時間
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((lat IS NULL) = (lon IS NULL)),
  CHECK (lat IS NULL OR (lat BETWEEN 22.5 AND 23.6 AND lon BETWEEN 119.8 AND 120.8))
);

COMMENT ON TABLE sales_project_reviews IS
  '在售建案的人工確認結果；只存自己的判斷與日期，不存 591、樂居等網站的內容';

ALTER TABLE sales_projects        ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_project_reviews ENABLE ROW LEVEL SECURITY;
