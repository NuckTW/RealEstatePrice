-- ============================================================
-- 建設公司／營造廠分類（第二階段：營造廠＝承造人；第三階段：品牌歸併）
-- 用 supabase CLI 執行，本檔可重複執行：
--   ~/.local/bin/supabase db query --linked --project-ref fhnopcpxgkmdjvnledtu \
--     -f supabase/migrations/20261208_contractors_brands.sql
-- 執行後依序跑：
--   python3 scripts/import_permit_archive.py   # 承造人舊檔 → permit_archive、預售建案承造人
--   python3 scripts/enrich_companies_tax.py    # 稅籍：統編、資本額、營業地址
--   python3 scripts/build_brands.py            # 品牌歸併（同營業地址＋名稱）
--
-- 資料表：
--   permit_archive            台南建造執照舊檔（施工建案明細表，開工 105～112 年；每張建照一列）
--   permit_archive_companies  建照 ↔ 公司（起造人法人／承造人）
--   brands / company_brands   品牌歸併（自動規則產生，status 保留人工覆核）
--   companies 補欄            稅籍營業地址、同址營業人家數（擋商務中心／事務所地址）
-- 存取：只走後端 API（service role / execute_query），全部啟用 RLS、不開公開 policy
-- ============================================================

-- ── project_companies 來源加兩種 ──────────────────────────────
--   tainan_permit_archive：台南工務局施工建案明細表舊檔（以建照號對到預售建案）
--   newhouse_591         ：591 新建案頁（建照號＋行政區雙重比對才收；第三方資料）
ALTER TABLE project_companies DROP CONSTRAINT IF EXISTS project_companies_source_check;
ALTER TABLE project_companies ADD CONSTRAINT project_companies_source_check
  CHECK (source IN ('moi_buildcase', 'manual', 'license_stub', 'tainan_permit_archive', 'newhouse_591'));

-- ── companies 補欄 ────────────────────────────────────────────
ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS tax_address         text,     -- 稅籍營業地址（公司登記地址，非個資）
  ADD COLUMN IF NOT EXISTS tax_address_density integer;  -- 全國稅籍在同一地址登記的營業人家數

-- ── 建造執照舊檔 ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS permit_archive (
  permit_no          text PRIMARY KEY CHECK (permit_no ~ '^[0-9]{2,3}-[0-9]{5}(-[0-9]{2})?$'),
  district           text,
  issued_on          date,                            -- 發照日期
  started_on         date,                            -- 開工日期
  builder_individual boolean NOT NULL DEFAULT false,  -- 起造人含自然人（不存姓名）
  contractor_self    boolean NOT NULL DEFAULT false,  -- 自辦／免承造人
  batch_key          text,     -- 同起造人＋承造人＋行政區、發照日相隔 30 天內的建照視為同一批（透天常一戶一照）
  source             text NOT NULL DEFAULT 'tainan_shigong' CHECK (source IN ('tainan_shigong')),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_permit_archive_batch ON permit_archive (batch_key);

CREATE TABLE IF NOT EXISTS permit_archive_companies (
  permit_no  text   NOT NULL REFERENCES permit_archive(permit_no) ON DELETE CASCADE,
  company_id bigint NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role       text   NOT NULL CHECK (role IN ('builder', 'contractor')),
  PRIMARY KEY (permit_no, company_id, role)
);
CREATE INDEX IF NOT EXISTS idx_permit_archive_companies_company ON permit_archive_companies (company_id, role);

-- ── 品牌歸併 ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS brands (
  id         bigserial PRIMARY KEY,
  name       text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS company_brands (
  company_id bigint PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,  -- 一家公司只屬一個品牌
  brand_id   bigint NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  method     text   NOT NULL CHECK (method IN ('address_name', 'manual')),
  evidence   text   CHECK (char_length(evidence) <= 300),                    -- 例：同營業地址＋名稱首字
  status     text   NOT NULL DEFAULT 'auto' CHECK (status IN ('auto', 'confirmed', 'rejected')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_company_brands_brand ON company_brands (brand_id);

-- ── RLS：只給後端 service role ────────────────────────────────
ALTER TABLE permit_archive           ENABLE ROW LEVEL SECURITY;
ALTER TABLE permit_archive_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE brands                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_brands           ENABLE ROW LEVEL SECURITY;
