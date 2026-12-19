-- ============================================================
-- 預售解約件另存：presale_cancellations
-- ⚠️ 請用 supabase CLI 手動執行（確認後再跑），不要用 db push：
--    supabase db query --linked --project-ref <ref> -f supabase/migrations/20261219_presale_cancellations.sql
-- 本檔可重複執行
--
-- 為什麼另開表、不在 transactions 加「解約日」欄位：
--   全站約 40 處查詢、AI 問答都假設 transactions 每一筆都是有效成交，
--   解約件留在原表就得每處加排除條件，漏一處就算錯。改成「搬」到這張表最安全。
--
-- 不重複的保證（一個編號只會在其中一張表）：
--   1. 搬移一律走 move_presale_cancellations()：同一個交易內「寫進解約表 → 從 transactions 刪掉」
--   2. presale_cancellations.serial_number 唯一
--   3. transactions 的 BEFORE INSERT 觸發器：解約表已有的預售編號，不會再被寫回成交表
--
-- 資料來源：內政部實價登錄預售 b 檔的「解約情形」欄（113S1 起才有，格式如「1140722全部解約」）
--   - 排程：scripts/fetch_history.py（季檔、批次檔都會把解約件搬過來）
--   - 回填：scripts/backfill_presale_cancellations.py
-- ============================================================

-- 欄位跟 transactions 一樣（LIKE），另加解約資訊
CREATE TABLE IF NOT EXISTS presale_cancellations (
  LIKE transactions INCLUDING DEFAULTS,
  cancel_date          date,                      -- 解約日（解約情形前 7 碼民國年月日）
  cancel_note          text,                      -- 官方「解約情形」原文
  cancel_source_season varchar,                   -- 在哪一季的官方檔看到解約
  moved_at             timestamptz DEFAULT now()  -- 搬進這張表的時間
);

ALTER TABLE presale_cancellations ALTER COLUMN serial_number SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_presale_cancel_serial  ON presale_cancellations(serial_number);
CREATE INDEX        IF NOT EXISTS idx_presale_cancel_date   ON presale_cancellations(cancel_date);
CREATE INDEX        IF NOT EXISTS idx_presale_cancel_project ON presale_cancellations(project_name);

COMMENT ON TABLE presale_cancellations IS
  '預售解約件（從 transactions 搬來或由官方檔直接寫入）；與 transactions 互斥，同一編號只會在其中一張表';

-- ------------------------------------------------------------
-- 搬移函式：records 是 JSON 陣列，每筆是 parse_row() 的完整欄位＋cancel_date / cancel_note / cancel_source_season
--   - transactions 已有的編號：整筆搬過來（保留回填過的欄位，如 total_floors、建案名修正、棟號）
--   - transactions 沒有的編號：用官方檔解析出的欄位寫入
--   - 最後把 transactions 裡、已在解約表的這批預售編號刪掉
-- 回傳 {"moved": 從成交表搬來, "inserted": 直接寫入, "deleted": 從成交表刪除}
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION move_presale_cancellations(records jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  n_moved    int := 0;
  n_inserted int := 0;
  n_deleted  int := 0;
BEGIN
  -- 1. 成交表已有的：用欄位名稱對應（to_jsonb → jsonb_populate_record），不怕欄位順序不同
  WITH r AS (
    SELECT DISTINCT ON (rec->>'serial_number') rec
    FROM jsonb_array_elements(records) AS rec
    WHERE coalesce(rec->>'serial_number', '') <> ''
  ), ins AS (
    INSERT INTO presale_cancellations
    SELECT (jsonb_populate_record(
              NULL::presale_cancellations,
              to_jsonb(t) || jsonb_build_object(
                'cancel_date',          r.rec->'cancel_date',
                'cancel_note',          r.rec->'cancel_note',
                'cancel_source_season', r.rec->'cancel_source_season',
                'moved_at',             now())
           )).*
    FROM r
    JOIN transactions t ON t.serial_number = r.rec->>'serial_number' AND t.is_presale
    ON CONFLICT (serial_number) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO n_moved FROM ins;

  -- 2. 成交表沒有、解約表也還沒有的：用官方檔欄位寫入
  WITH r AS (
    SELECT DISTINCT ON (rec->>'serial_number') rec
    FROM jsonb_array_elements(records) AS rec
    WHERE coalesce(rec->>'serial_number', '') <> ''
  ), ins AS (
    INSERT INTO presale_cancellations
    SELECT (jsonb_populate_record(
              NULL::presale_cancellations,
              r.rec || jsonb_build_object(
                'id', gen_random_uuid(), 'is_presale', true,
                'created_at', now(), 'moved_at', now())
           )).*
    FROM r
    WHERE NOT EXISTS (SELECT 1 FROM presale_cancellations c WHERE c.serial_number = r.rec->>'serial_number')
    ON CONFLICT (serial_number) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO n_inserted FROM ins;

  -- 3. 成交表裡、已在解約表的這批預售編號一律刪掉（確保互斥）
  WITH del AS (
    DELETE FROM transactions t
    USING presale_cancellations c
    WHERE t.is_presale
      AND t.serial_number = c.serial_number
      AND t.serial_number IN (SELECT rec->>'serial_number' FROM jsonb_array_elements(records) AS rec)
    RETURNING 1
  )
  SELECT count(*) INTO n_deleted FROM del;

  RETURN jsonb_build_object('moved', n_moved, 'inserted', n_inserted, 'deleted', n_deleted);
END;
$$;

-- ------------------------------------------------------------
-- 防呆觸發器：解約表已有的預售編號，不會再被寫回 transactions（靜默略過，不讓整批寫入失敗）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION skip_cancelled_presale()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.is_presale AND EXISTS (
       SELECT 1 FROM presale_cancellations c WHERE c.serial_number = NEW.serial_number) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_skip_cancelled_presale ON transactions;
CREATE TRIGGER trg_skip_cancelled_presale
  BEFORE INSERT ON transactions
  FOR EACH ROW EXECUTE FUNCTION skip_cancelled_presale();

-- ------------------------------------------------------------
-- 權限：跟其他核心表一樣，開 RLS、收回 anon / authenticated（網站與排程用 service role，不受影響）
-- AI 問答（chat_reader）暫不開放
-- ------------------------------------------------------------
ALTER TABLE presale_cancellations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON presale_cancellations FROM anon, authenticated;

REVOKE ALL ON FUNCTION move_presale_cancellations(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION move_presale_cancellations(jsonb) TO service_role;
REVOKE ALL ON FUNCTION skip_cancelled_presale() FROM PUBLIC, anon, authenticated;
