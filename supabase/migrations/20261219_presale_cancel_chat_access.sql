-- ============================================================
-- AI 問答｜開放查詢預售解約
-- ⚠️ 請確認後再用 supabase CLI 手動執行（supabase db query --linked -f 本檔），不要用 db push
-- 本檔可重複執行
--
-- 依賴：
--   20261029_chat_query_readonly.sql（chat_reader 唯讀角色、chat_query）
--   20261219_presale_cancellations.sql（presale_cancellations，PR #33；正式庫已建立）
--
-- 做法：
--   1. chat_reader 可以讀 presale_cancellations（跟 project_address_map 同一套做法）
--   2. 建 presale_cancel_rate_by_project：每個建案的解約率，口徑固定（跟網站建案排行相同），
--      AI 不用自己把成交表和解約表接起來算，比較不會算錯
--   3. view 用 security_invoker：以查詢者身分讀底層表；anon / authenticated 一律收回
-- 部署順序：先跑本檔，再部署改過提示詞的程式（否則 AI 查解約會出現權限錯誤）
-- ============================================================

-- ------------------------------------------------------------
-- 1. 解約明細
-- ------------------------------------------------------------
GRANT SELECT ON presale_cancellations TO chat_reader;
DROP POLICY IF EXISTS chat_reader_select ON presale_cancellations;
CREATE POLICY chat_reader_select ON presale_cancellations FOR SELECT TO chat_reader USING (true);

-- ------------------------------------------------------------
-- 2. 每個建案的解約率
--   sold_units   ：2023-11-11 以後簽約的戶數（含解約戶；同一戶解約後再賣只算一次）
--   cancel_units ：解約戶數
--   一戶＝棟及號（去空白、轉大寫）＋移轉層次；棟號缺漏用申報序號當獨立一戶
--   建案以 lower(btrim(project_name)) 對應；行政區取出現最多次的
--   口徑與 src/lib/queries/cancellations.ts 的 fetchCancellationStats 相同，改這裡要一起改
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public.presale_cancel_rate_by_project
WITH (security_invoker = true) AS
WITH u AS (
  SELECT lower(btrim(t.project_name)) AS pkey, btrim(t.project_name) AS project_name, t.district,
         COALESCE(NULLIF(upper(regexp_replace(COALESCE(t.unit_number, ''), '[[:space:]　]', '', 'g')), '')
                  || '|' || COALESCE(regexp_replace(t.floor, '[[:space:]　]', '', 'g'), ''), t.serial_number) AS ukey,
         false AS cancelled, t.transaction_date
  FROM transactions t
  WHERE t.is_presale AND t.project_name IS NOT NULL AND btrim(t.project_name) <> ''
    AND t.total_price > 0 AND t.building_area_sqm > 0
  UNION ALL
  SELECT lower(btrim(c.project_name)), btrim(c.project_name), c.district,
         COALESCE(NULLIF(upper(regexp_replace(COALESCE(c.unit_number, ''), '[[:space:]　]', '', 'g')), '')
                  || '|' || COALESCE(regexp_replace(c.floor, '[[:space:]　]', '', 'g'), ''), c.serial_number),
         true, c.transaction_date
  FROM presale_cancellations c
  WHERE c.project_name IS NOT NULL AND btrim(c.project_name) <> ''
),
g AS (
  SELECT mode() WITHIN GROUP (ORDER BY district)     AS district,
         mode() WITHIN GROUP (ORDER BY project_name) AS project_name,
         count(DISTINCT ukey) FILTER (WHERE transaction_date >= DATE '2023-11-11')               AS sold_units,
         count(DISTINCT ukey) FILTER (WHERE cancelled AND transaction_date >= DATE '2023-11-11') AS cancel_units,
         bool_or(NOT cancelled AND transaction_date < DATE '2023-11-11')                         AS sold_before_2023_11
  FROM u
  GROUP BY pkey
)
SELECT district,
       project_name,
       sold_units::int,
       cancel_units::int,
       ROUND(100.0 * cancel_units / NULLIF(sold_units, 0), 1) AS cancel_rate_pct,
       sold_before_2023_11
FROM g
WHERE sold_units > 0;

COMMENT ON VIEW public.presale_cancel_rate_by_project IS
  '每個預售建案的解約率（2023-11-11 以後簽約、以戶計）。AI 問答（chat_reader）專用，口徑同網站建案排行。';

REVOKE ALL ON public.presale_cancel_rate_by_project FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.presale_cancel_rate_by_project TO chat_reader;

-- ------------------------------------------------------------
-- 3. 驗證（執行後可手動跑）
-- ------------------------------------------------------------
-- SET ROLE chat_reader;
-- SELECT count(*) FROM presale_cancellations;                     -- 應為解約總筆數
-- SELECT * FROM presale_cancel_rate_by_project ORDER BY cancel_units DESC LIMIT 5;
-- RESET ROLE;
-- SELECT has_table_privilege('anon', 'public.presale_cancel_rate_by_project', 'SELECT');  -- 應為 false
