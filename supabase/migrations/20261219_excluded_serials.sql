-- ============================================================
-- 排除編號黑名單：excluded_serials
-- ⚠️ 請用 supabase CLI 手動執行（確認後再跑），不要用 db push：
--    supabase db query --linked --project-ref <ref> -f supabase/migrations/20261219_excluded_serials.sql
-- 本檔可重複執行
--
-- 為什麼要黑名單：
--   開放資料會同時保留「撤銷重報」前後兩次申報（編號不同、其他欄位幾乎相同），預售成交數會重複計算。
--   清掉多的那筆之後，scripts/fetch_history.py 重抓該季檔時，因為「編號不存在」又會寫回來。
--   列進這張表的編號，transactions 與 presale_cancellations 都不會再收（BEFORE INSERT 觸發器靜默略過）。
--
-- 寫入一律走 exclude_transaction_serials()：同一個交易內「列入黑名單（含刪除前整列快照）→ 從 transactions 刪掉」。
-- 清理腳本：scripts/dedupe_presale_refilings.py
-- ============================================================

CREATE TABLE IF NOT EXISTS excluded_serials (
  serial_number varchar PRIMARY KEY,           -- 開放資料「編號」
  reason        text NOT NULL,                 -- presale_refiling = 預售撤銷重報的舊申報
  kept_serial   varchar,                       -- 同一戶保留下來的那筆編號
  note          text,                          -- 備註（如備份檔路徑）
  row_data      jsonb,                         -- 刪除前的整列快照（還原用）
  excluded_at   timestamptz DEFAULT now()
);

COMMENT ON TABLE excluded_serials IS
  '排除的開放資料編號：transactions / presale_cancellations 的 BEFORE INSERT 觸發器會略過這些編號';

-- ------------------------------------------------------------
-- 防呆觸發器：黑名單編號不會再被寫進 transactions / presale_cancellations（靜默略過，不讓整批寫入失敗）
-- presale_cancellations 也掛：避免舊申報日後被官方標解約時，被 move_presale_cancellations() 直接寫進解約表
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION skip_excluded_serial()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM excluded_serials x WHERE x.serial_number = NEW.serial_number) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_skip_excluded_serial ON transactions;
CREATE TRIGGER trg_skip_excluded_serial
  BEFORE INSERT ON transactions
  FOR EACH ROW EXECUTE FUNCTION skip_excluded_serial();

DROP TRIGGER IF EXISTS trg_skip_excluded_serial ON presale_cancellations;
CREATE TRIGGER trg_skip_excluded_serial
  BEFORE INSERT ON presale_cancellations
  FOR EACH ROW EXECUTE FUNCTION skip_excluded_serial();

-- ------------------------------------------------------------
-- 列入黑名單並刪除：records 是 JSON 陣列，每筆 {serial_number, kept_serial, reason, note}
--   防呆：kept_serial 必須還在 transactions、且不能等於自己，才會動那一筆（不會把一戶的兩筆都刪掉）
-- 回傳 {"excluded": 列入黑名單, "deleted": 從 transactions 刪除}
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION exclude_transaction_serials(records jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  n_excluded int := 0;
  n_deleted  int := 0;
BEGIN
  WITH r AS (
    SELECT DISTINCT ON (rec->>'serial_number')
           rec->>'serial_number' AS sn,
           rec->>'kept_serial'   AS kept,
           coalesce(nullif(rec->>'reason', ''), 'presale_refiling') AS reason,
           rec->>'note'          AS note
    FROM jsonb_array_elements(records) AS rec
    WHERE coalesce(rec->>'serial_number', '') <> ''
      AND coalesce(rec->>'kept_serial', '') <> ''
      AND rec->>'serial_number' <> rec->>'kept_serial'
  ), ok AS (
    SELECT r.sn, r.kept, r.reason, r.note, to_jsonb(t) AS row_data
    FROM r
    JOIN transactions t ON t.serial_number = r.sn
    WHERE EXISTS (SELECT 1 FROM transactions k WHERE k.serial_number = r.kept)
  ), ins AS (
    INSERT INTO excluded_serials (serial_number, reason, kept_serial, note, row_data)
    SELECT sn, reason, kept, note, row_data FROM ok
    ON CONFLICT (serial_number) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO n_excluded FROM ins;

  WITH del AS (
    DELETE FROM transactions t
    USING excluded_serials x
    WHERE t.serial_number = x.serial_number
      AND t.serial_number IN (SELECT rec->>'serial_number' FROM jsonb_array_elements(records) AS rec)
    RETURNING 1
  )
  SELECT count(*) INTO n_deleted FROM del;

  RETURN jsonb_build_object('excluded', n_excluded, 'deleted', n_deleted);
END;
$$;

-- ------------------------------------------------------------
-- 先列入 2026-12-19 已手動處理的曉幸運 A棟2號3樓舊申報（當時已從 transactions 刪除，季檔仍有這個編號）
-- 整列備份在 data/lvr_live_cancellations/duplicates_xiaoxingyun_20261219.csv
-- ------------------------------------------------------------
INSERT INTO excluded_serials (serial_number, reason, kept_serial, note)
VALUES ('RPOOMLSJQHHGFHD68CB', 'presale_refiling', 'RPOOMLSKJIHGFHD18CB',
        '曉幸運 A棟2號3樓舊申報（B1DH11108080010）；重報那筆已搬到 presale_cancellations；備份 data/lvr_live_cancellations/duplicates_xiaoxingyun_20261219.csv')
ON CONFLICT (serial_number) DO NOTHING;

-- ------------------------------------------------------------
-- 權限：跟其他核心表一樣，開 RLS、收回 anon / authenticated（網站與排程用 service role，不受影響）
-- ------------------------------------------------------------
ALTER TABLE excluded_serials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON excluded_serials FROM anon, authenticated;

REVOKE ALL ON FUNCTION exclude_transaction_serials(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION exclude_transaction_serials(jsonb) TO service_role;
REVOKE ALL ON FUNCTION skip_excluded_serial() FROM PUBLIC, anon, authenticated;
