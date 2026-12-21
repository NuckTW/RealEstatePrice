-- ============================================================
-- 報告凍結存檔：data_reports 表＋Storage reports 空間
-- ⚠️ 請用 supabase CLI 手動執行（確認後再跑），不要用 db push：
--    supabase db query --linked --project-ref <ref> -f supabase/migrations/20261221_data_reports.sql
-- 本檔可重複執行
--
-- 流程（scripts/reports/run.ts，GitHub Actions 每批匯入當天晚上跑）：
--   1. 算出旬報內容 → JSON 上傳 Storage → 這裡記一列（content_hash 跟最新版一樣就不出新版）
--   2. 用瀏覽器開 /reports?print=1 印成 PDF → 上傳 Storage → 填 pdf_path
--   3. PDF 上傳使用者的 Google Drive → 填 drive_file_id
-- 報告內容（JSON、PDF）放 Storage 不放資料庫：資料庫免費額度只剩約 50 MB，Storage 另有 1 GB
-- 網站 /reports 有凍結版就讀凍結版，沒有才即時計算
-- ============================================================

CREATE TABLE IF NOT EXISTS data_reports (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('batch', 'month', 'cumulative')),  -- 旬報／月報／累計戰情
  period        text NOT NULL,          -- 旬報＝批次寫入日 '2026-12-21'；月報＝'2026-12'
  version       int  NOT NULL CHECK (version >= 1),
  content_hash  text NOT NULL,          -- 報告內容 sha256（不含產生時間），用來判斷要不要出新版
  json_path     text NOT NULL,          -- Storage reports 空間內的路徑，如 batch/2026-12-21/v1.json
  pdf_path      text,                   -- 同上；PDF 還沒產生時為 NULL
  drive_file_id text,                   -- Google Drive 檔案 id；還沒上傳時為 NULL（不對外公開）
  summary       jsonb,                  -- 小摘要（筆數、均價），方便列表與除錯
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, period, version)
);

COMMENT ON TABLE data_reports IS
  '報告凍結存檔（旬報／月報／累計），內容在 Storage reports 空間；同一期內容有變才出新版，舊版不覆寫';

-- 與其他表相同：開 RLS、不給 anon 政策（網站經 service role 讀取）
ALTER TABLE data_reports ENABLE ROW LEVEL SECURITY;

-- Storage：公開讀取（報告頁是公開的，PDF 要能直接下載）；只收 JSON 與 PDF，單檔上限 20 MB
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('reports', 'reports', true, 20971520, ARRAY['application/json', 'application/pdf'])
ON CONFLICT (id) DO NOTHING;
