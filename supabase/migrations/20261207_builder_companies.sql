-- ============================================================
-- 建設公司／營造廠分類（第一階段：建設公司＝預售備查的起造人）
-- ⚠️ 請用 supabase CLI 手動執行（確認後再跑），本檔可重複執行：
--   ~/.local/bin/supabase db query --linked --project-ref fhnopcpxgkmdjvnledtu \
--     -f supabase/migrations/20261207_builder_companies.sql
-- 執行後跑：python3 scripts/fetch_buildcase.py
--
-- 資料表：
--   presale_projects   補存備查 CSV 原本沒存的欄位（建照日期、第1次登記日期、地號…）
--   companies          公司主檔（正規化後的法人名稱；不收自然人）
--   project_companies  建案 ↔ 公司（角色：起造人／承造人／設計／代銷，附來源與查證日期）
--   project_permits    建案 ↔ 建造執照號（一案常有多張建照；第二階段查承造人用）
--   project_name_map   交易表的建案名寫法 → 備查建案名（全形半形、標點、中文期數差異）
-- 存取：只走後端 API（service role / execute_query），全部啟用 RLS、不開公開 policy
-- ============================================================

-- ── presale_projects 補欄 ───────────────────────────────────
ALTER TABLE presale_projects
  ADD COLUMN IF NOT EXISTS builder_individual boolean NOT NULL DEFAULT false, -- 起造人含自然人（不顯示姓名）
  ADD COLUMN IF NOT EXISTS use_zoning     text,   -- 使用分區
  ADD COLUMN IF NOT EXISTS main_use       text,   -- 主要用途
  ADD COLUMN IF NOT EXISTS main_material  text,   -- 主要建材
  ADD COLUMN IF NOT EXISTS selling_period text,   -- 銷售期間（自售／代銷）
  ADD COLUMN IF NOT EXISTS land_lots      text,   -- 坐落基地（地號）
  ADD COLUMN IF NOT EXISTS permit_date    date,   -- 建照核發日期（西元）
  ADD COLUMN IF NOT EXISTS first_reg_date date,   -- 第1次登記日期（西元，有值＝已完工）
  ADD COLUMN IF NOT EXISTS source_no      text;   -- 備查 CSV 編號

COMMENT ON COLUMN presale_projects.builder IS '起造人（已正規化：只留法人名稱，去除代表人姓名；自然人不存姓名）';

-- ── 公司主檔 ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS companies (
  id             bigserial PRIMARY KEY,
  name           text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 2 AND 100), -- 正規化法人名稱
  name_key       text NOT NULL,                  -- 搜尋鍵（NFKC、去空白、小寫）
  tax_id         text,                           -- 統一編號（稅籍登記比對，可空）
  capital        bigint,                         -- 資本額（元）
  established_on date,                           -- 設立日期
  industry       text,                           -- 稅籍登記行業名稱
  tax_matched_at date,                           -- 稅籍比對日期（null＝未比對或查無）
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_companies_name_key ON companies (name_key);

-- ── 建案 ↔ 公司 ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS project_companies (
  project_name text   NOT NULL REFERENCES presale_projects(project_name) ON DELETE CASCADE ON UPDATE CASCADE,
  company_id   bigint NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role         text   NOT NULL CHECK (role IN ('builder', 'contractor', 'designer', 'sales')),
  source       text   NOT NULL CHECK (source IN ('moi_buildcase', 'manual', 'license_stub')),
  source_note  text   CHECK (char_length(source_note) <= 300),  -- 例：建照號、查詢管道
  verified_on  date,                                            -- 查證日期
  PRIMARY KEY (project_name, company_id, role)
);
CREATE INDEX IF NOT EXISTS idx_project_companies_company ON project_companies (company_id, role);

-- ── 建案 ↔ 建造執照號 ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS project_permits (
  project_name text NOT NULL REFERENCES presale_projects(project_name) ON DELETE CASCADE ON UPDATE CASCADE,
  permit_no    text NOT NULL,   -- 正規化：民國年-流水號，例 '110-02162'、'110-01030-01'
  permit_raw   text,            -- 原始字串，例 '(110)南工造字第02162號'
  PRIMARY KEY (project_name, permit_no)
);
CREATE INDEX IF NOT EXISTS idx_project_permits_no ON project_permits (permit_no);

-- ── 交易表建案名 → 備查建案名 ─────────────────────────────────
CREATE TABLE IF NOT EXISTS project_name_map (
  district     text NOT NULL,
  tx_name      text NOT NULL,   -- transactions.project_name 原字串
  project_name text NOT NULL REFERENCES presale_projects(project_name) ON DELETE CASCADE ON UPDATE CASCADE,
  method       text NOT NULL CHECK (method IN ('exact', 'normalized')),
  PRIMARY KEY (district, tx_name)
);
CREATE INDEX IF NOT EXISTS idx_project_name_map_project ON project_name_map (project_name);

-- ── RLS：只給後端 service role ────────────────────────────────
ALTER TABLE companies         ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_permits   ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_name_map  ENABLE ROW LEVEL SECURITY;
