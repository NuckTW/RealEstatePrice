-- ============================================================
-- 移除 village_migration_monthly.raw（原始欄位 jsonb，約占 65 MB）
-- ⚠️ 請在「fetch_ris_village.py 不再寫 raw」的版本合併到 main 之後，再用 supabase CLI 手動執行：
--    supabase db query --linked --project-ref <ref> -f supabase/migrations/20261210_drop_village_migration_raw.sql
--    （順序反過來的話，每月 5 號的排程寫入會因為找不到欄位而失敗）
-- 本檔可重複執行
--
-- 為什麼：正式庫是 Supabase 免費方案（上限 500 MB），2026-12-10 已到 456 MB。
--   raw 只有匯入腳本在寫，網站與指數計算都沒讀。
--   2026-12-10 已先把內容清空並 VACUUM FULL（456 → 381 MB），備份在本機
--   data/village_migration_raw_backup_20261210.json（不進版控）；要還原也可用
--   fetch_ris_village.py --backfill 從官方 API 重抓。
-- ============================================================

ALTER TABLE village_migration_monthly DROP COLUMN IF EXISTS raw;
